"""Webhook signature checks and sign-in token checks.

Webhooks
--------
Shopify signs each webhook body with HMAC-SHA256 (base64) in the
X-Shopify-Hmac-Sha256 header; Meta signs WhatsApp webhooks with
HMAC-SHA256 (hex, "sha256=…") in X-Hub-Signature-256.

WEBHOOK_VERIFY_MODE controls what happens:
  log      (default) check and log the result, but never reject — use this
           first to confirm the secret is right without risking lost orders
  enforce  reject webhooks whose signature is missing or wrong (401)
  off      don't check at all
A check is skipped (allowed) when its secret isn't configured.

Sign-in
-------
The frontend signs in with Supabase Auth and sends the access token as
"Authorization: Bearer <token>". verify_access_token() asks Supabase who the
token belongs to (cached briefly so every click isn't a network round trip).
"""
import base64
import hashlib
import hmac
import logging
import os
import threading
import time

import requests

log = logging.getLogger("astrowa")


def _secrets(env_name):
    raw = os.getenv(env_name) or ""
    return [s.strip() for s in raw.split(",") if s.strip()]


def webhook_mode():
    mode = (os.getenv("WEBHOOK_VERIFY_MODE") or "log").strip().lower()
    return mode if mode in ("log", "enforce", "off") else "log"


def shopify_signature_ok(raw_body, header_value, secrets=None):
    """True if the header matches any configured secret."""
    secrets = secrets if secrets is not None else _secrets("SHOPIFY_WEBHOOK_SECRET")
    if not header_value:
        return False
    for secret in secrets:
        digest = hmac.new(secret.encode("utf-8"), raw_body or b"", hashlib.sha256).digest()
        expected = base64.b64encode(digest).decode("ascii")
        if hmac.compare_digest(expected, header_value.strip()):
            return True
    return False


def meta_signature_ok(raw_body, header_value, secrets=None):
    secrets = secrets if secrets is not None else _secrets("META_APP_SECRET")
    if not header_value or not header_value.startswith("sha256="):
        return False
    given = header_value.split("=", 1)[1].strip()
    for secret in secrets:
        expected = hmac.new(secret.encode("utf-8"), raw_body or b"", hashlib.sha256).hexdigest()
        if hmac.compare_digest(expected, given):
            return True
    return False


def check_webhook(kind, raw_body, header_value):
    """Returns True if the webhook may be processed.

    kind: 'shopify' or 'meta'."""
    mode = webhook_mode()
    if mode == "off":
        return True
    env_name = "SHOPIFY_WEBHOOK_SECRET" if kind == "shopify" else "META_APP_SECRET"
    secrets = _secrets(env_name)
    if not secrets:
        log.warning(f"[webhook-auth] {kind}: {env_name} not set — signature not checked")
        return True
    ok = (shopify_signature_ok if kind == "shopify" else meta_signature_ok)(raw_body, header_value, secrets)
    if ok:
        log.info(f"[webhook-auth] {kind}: signature OK")
        return True
    if mode == "enforce":
        log.warning(f"[webhook-auth] {kind}: signature INVALID — rejected")
        return False
    log.warning(f"[webhook-auth] {kind}: signature INVALID (log mode, still processed)")
    return True


# ---------- Sign-in tokens ----------

_TOKEN_CACHE = {}          # sha256(token) -> (expires_at, user dict or None)
_TOKEN_CACHE_SECONDS = 60
_TOKEN_LOCK = threading.Lock()


def verify_access_token(token, supabase_url=None, api_key=None):
    """Return {'id', 'email', 'email_confirmed'} for a valid Supabase access
    token, or None. Network errors return None (treated as signed out)."""
    if not token or len(token) > 4096:
        return None
    key = hashlib.sha256(token.encode("utf-8")).hexdigest()
    now = time.time()
    with _TOKEN_LOCK:
        hit = _TOKEN_CACHE.get(key)
        if hit and hit[0] > now:
            return hit[1]
    supabase_url = (supabase_url or os.getenv("SUPABASE_URL") or "").rstrip("/")
    api_key = api_key or os.getenv("SUPABASE_ANON_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY") or ""
    user = None
    try:
        resp = requests.get(
            f"{supabase_url}/auth/v1/user",
            headers={"apikey": api_key, "Authorization": f"Bearer {token}"},
            timeout=10,
        )
        if resp.status_code == 200:
            body = resp.json() or {}
            if body.get("id"):
                user = {
                    "id": body["id"],
                    "email": (body.get("email") or "").strip().lower() or None,
                    "email_confirmed": bool(body.get("email_confirmed_at") or body.get("confirmed_at")),
                }
    except Exception as e:
        log.warning(f"token check failed: {type(e).__name__}: {e}")
        return None  # don't cache network failures
    with _TOKEN_LOCK:
        if len(_TOKEN_CACHE) > 500:
            _TOKEN_CACHE.clear()
        # Cache failures only briefly so a just-refreshed token isn't locked out.
        _TOKEN_CACHE[key] = (now + (_TOKEN_CACHE_SECONDS if user else 5), user)
    return user


def clear_token_cache():
    with _TOKEN_LOCK:
        _TOKEN_CACHE.clear()
