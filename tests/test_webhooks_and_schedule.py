"""Webhook signatures, customer replies, shipping, new orders, call timing."""
import base64
import hashlib
import hmac
import json
from datetime import datetime

import pytest

import app as app_module
import security
from conftest import add_order, get_order

PKT = app_module.PKT


def shopify_sig(secret, body):
    return base64.b64encode(hmac.new(secret.encode(), body, hashlib.sha256).digest()).decode()


def meta_sig(secret, body):
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


# ---------- signature helpers ----------

def test_shopify_signature_check():
    body = b'{"id": 1}'
    assert security.shopify_signature_ok(body, shopify_sig("s1", body), ["s1"])
    assert security.shopify_signature_ok(body, shopify_sig("s2", body), ["s1", "s2"])
    assert not security.shopify_signature_ok(body, shopify_sig("bad", body), ["s1"])
    assert not security.shopify_signature_ok(body + b" ", shopify_sig("s1", body), ["s1"])
    assert not security.shopify_signature_ok(body, "", ["s1"])


def test_meta_signature_check():
    body = b'{"entry": []}'
    assert security.meta_signature_ok(body, meta_sig("app", body), ["app"])
    assert not security.meta_signature_ok(body, meta_sig("nope", body), ["app"])
    assert not security.meta_signature_ok(body, "md5=abc", ["app"])


@pytest.mark.parametrize("mode,good,expected", [
    ("enforce", True, True), ("enforce", False, False),
    ("log", False, True), ("off", False, True),
])
def test_check_webhook_modes(monkeypatch, mode, good, expected):
    monkeypatch.setenv("WEBHOOK_VERIFY_MODE", mode)
    monkeypatch.setenv("SHOPIFY_WEBHOOK_SECRET", "s1")
    body = b"{}"
    header = shopify_sig("s1" if good else "x", body)
    assert security.check_webhook("shopify", body, header) is expected


def test_missing_secret_never_blocks(monkeypatch):
    monkeypatch.setenv("WEBHOOK_VERIFY_MODE", "enforce")
    monkeypatch.delenv("META_APP_SECRET", raising=False)
    assert security.check_webhook("meta", b"{}", "") is True


def test_enforced_bad_signature_rejects_order_webhook(client, db, monkeypatch):
    monkeypatch.setenv("WEBHOOK_VERIFY_MODE", "enforce")
    monkeypatch.setenv("SHOPIFY_WEBHOOK_SECRET", "real-secret")
    body = json.dumps({"id": 5, "name": "#1"}).encode()
    r = client.post("/shopify/order-created", data=body, content_type="application/json",
                    headers={"X-Shopify-Hmac-Sha256": shopify_sig("wrong", body)})
    assert r.status_code == 401
    assert not db.tables.get("orders")


def test_enforced_bad_signature_rejects_whatsapp_webhook(client, db, monkeypatch):
    monkeypatch.setenv("WEBHOOK_VERIFY_MODE", "enforce")
    monkeypatch.setenv("META_APP_SECRET", "app-secret")
    body = json.dumps({"entry": []}).encode()
    r = client.post("/whatsapp/webhook", data=body, content_type="application/json",
                    headers={"X-Hub-Signature-256": meta_sig("wrong", body)})
    assert r.status_code == 401
    r = client.post("/whatsapp/webhook", data=body, content_type="application/json",
                    headers={"X-Hub-Signature-256": meta_sig("app-secret", body)})
    assert r.status_code == 200


# ---------- customer cancels on WhatsApp ----------

def test_customer_cancel_button_on_ready_order(client, db, shop, monkeypatch):
    monkeypatch.setenv("WEBHOOK_VERIFY_MODE", "off")
    add_order(db, id="o1", stage="confirmed", ready=True)
    db.tables["customers"] = [{"id": "cust-1", "phone": "923001234567", "name": "Test"}]
    db.tables["conversations"][0].update({"customer_id": "cust-1", "status": "open", "created_at": "2026-12-01",
                                          "last_template": "confirmed"})
    payload = {"entry": [{"changes": [{"value": {"messages": [{
        "from": "923001234567", "id": "wamid.1", "type": "button", "button": {"text": "Cancel Order"}}]}}]}]}
    r = client.post("/whatsapp/webhook", json=payload)
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["stage"] == "cancelled" and o["ready"] is False
    assert o["cancel_review_needed"] is True
    assert ("remove_tags", "900001", ["READY"]) in shop.calls


# ---------- shipped ----------

def test_fulfillment_marks_shipped_and_clears_ready(client, db, shop, monkeypatch):
    monkeypatch.setenv("WEBHOOK_VERIFY_MODE", "off")
    monkeypatch.setattr(app_module, "send_whatsapp_fulfillment", lambda data: None)
    add_order(db, id="o1", stage="confirmed", ready=True)
    payload = {"id": 900001, "name": "#22001", "phone": "+923001234567",
               "fulfillments": [{"id": 1, "tracking_number": "TRK123", "tracking_company": "PostEx"}],
               "line_items": [{"title": "Sunset Lamp", "quantity": 1}]}
    r = client.post("/shopify/order-fulfilled", json=payload)
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["stage"] == "shipped" and o["ready"] is False and o["tracking_number"] == "TRK123"


# ---------- new orders ----------

def test_new_orders_get_no_address_warnings_and_bank_status(db):
    extracted = {"order_number": "#5001", "customer_name": "A", "total_price": "1798.00",
                 "products_text": "Lamp x 1", "shipping_address": {"address1": "abc", "city": ""}}
    o = app_module.record_order(extracted, "923001234567", "123", "bank", "conv-1")
    assert o["payment_status"] == "bank_pending"
    assert not set(o["flags"]) & {"address_incomplete", "no_city", "village_address"}
    o2 = app_module.record_order(dict(extracted, order_number="#5002"), "923009999999", "124", "cod", "conv-2")
    assert o2["payment_status"] == "none"


# ---------- call retry timing (inside the 11am–7pm shift) ----------

def pkt(h, m=0, day=8):
    return datetime(2026, 12, day, h, m, tzinfo=PKT)


@pytest.mark.parametrize("now,attempts,expected", [
    (pkt(11, 30), 1, pkt(17, 0)),       # morning miss → evening round
    (pkt(16, 30), 1, pkt(17, 30)),      # at least an hour later
    (pkt(18, 30), 1, pkt(11, 0, 9)),    # too late today → tomorrow morning
    (pkt(17, 15), 2, pkt(11, 0, 9)),    # evening miss → next morning
    (pkt(10, 0), 2, pkt(11, 0)),        # before shift → this morning
    (pkt(11, 10), 3, pkt(17, 0)),       # third try → evening again
])
def test_call_retry_time(now, attempts, expected):
    assert app_module.call_retry_time(now, attempts) == expected


def test_retry_is_always_inside_shift():
    for h in range(0, 24):
        for attempts in range(1, 5):
            due = app_module.call_retry_time(pkt(h), attempts).astimezone(PKT)
            assert 11 <= due.hour < 19, (h, attempts, due)
