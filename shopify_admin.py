"""Small Shopify Admin GraphQL client for the order workflow.

Used to keep Shopify in step with what the team does in the inbox:
  * READY tag  — the handler marks an order ready to book; PostEx books from
                 the Shopify "Ready to book" view (tag READY + unfulfilled).
  * address    — edits made in the inbox are written to the Shopify order,
                 so the PostEx label always has the corrected address.
  * paid       — an admin's verified bank payment marks the order paid, so
                 PostEx books it with COD Rs 0.

Needs SHOPIFY_STORE_DOMAIN (e.g. astro-lamps.myshopify.com) plus either
  * SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET — an app made in Shopify's Dev
    Dashboard (scopes read_orders + write_orders, installed on the store). The
    server swaps them for an access token, which Shopify expires after 24h; a
    fresh one is fetched automatically. (The way to do it since Jan 2026.)
  * or SHOPIFY_ADMIN_TOKEN — a permanent token from an older custom app made
    in the store admin before 2026.
"""
import logging
import os
import threading
import time

import requests

log = logging.getLogger("astrowa")

READY_TAG = "READY"


class ShopifyError(Exception):
    """A Shopify call failed. The message is safe to show to the team."""


def _domain():
    d = (os.getenv("SHOPIFY_STORE_DOMAIN") or "").strip().lower()
    d = d.removeprefix("https://").removeprefix("http://").rstrip("/")
    return d


def _static_token():
    return (os.getenv("SHOPIFY_ADMIN_TOKEN") or "").strip()


def _client_credentials():
    cid = (os.getenv("SHOPIFY_CLIENT_ID") or "").strip()
    secret = (os.getenv("SHOPIFY_CLIENT_SECRET") or "").strip()
    return (cid, secret) if cid and secret else None


_TOKEN_LOCK = threading.Lock()
_TOKEN_CACHE = {"token": None, "expires": 0.0}
_REFRESH_EARLY = 300  # renew 5 minutes before Shopify's expiry


def _forget_token():
    with _TOKEN_LOCK:
        _TOKEN_CACHE.update(token=None, expires=0.0)


def _token():
    """Access token for Admin API calls (static, or fetched and cached)."""
    static = _static_token()
    if static:
        return static
    creds = _client_credentials()
    if not creds:
        return ""
    with _TOKEN_LOCK:
        if _TOKEN_CACHE["token"] and _TOKEN_CACHE["expires"] > time.time():
            return _TOKEN_CACHE["token"]
        try:
            resp = requests.post(
                f"https://{_domain()}/admin/oauth/access_token",
                data={"grant_type": "client_credentials", "client_id": creds[0], "client_secret": creds[1]},
                headers={"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
                timeout=15,
            )
        except requests.exceptions.RequestException as e:
            raise ShopifyError(f"Couldn't reach Shopify to sign in ({type(e).__name__}). Please try again.")
        body = {}
        try:
            body = resp.json()
        except ValueError:
            pass
        token = body.get("access_token") if resp.status_code == 200 else None
        if not token:
            err = body.get("error") or body.get("errors") or resp.status_code
            log.warning(f"Shopify token request failed: {err}")
            if err == "shop_not_permitted":
                raise ShopifyError("Shopify refused: the app must be made in the same Shopify account (organization) as the store.")
            raise ShopifyError("Shopify refused the app's Client ID / secret, or the app isn't installed on the store.")
        lifetime = float(body.get("expires_in") or 86399)
        _TOKEN_CACHE.update(token=token, expires=time.time() + max(60.0, lifetime - _REFRESH_EARLY))
        log.info(f"Shopify access token renewed (scopes: {body.get('scope', '?')})")
        return token


def _version():
    return (os.getenv("SHOPIFY_API_VERSION") or "2025-10").strip()


def configured():
    return bool(_domain() and (_static_token() or _client_credentials()))


def order_gid(order_id):
    s = str(order_id or "").strip()
    if not s:
        return None
    return s if s.startswith("gid://") else f"gid://shopify/Order/{s}"


def graphql(query, variables=None, timeout=15, _retry=True):
    if not configured():
        raise ShopifyError("Shopify isn't connected yet (SHOPIFY_STORE_DOMAIN and the app's Client ID/secret are missing).")
    url = f"https://{_domain()}/admin/api/{_version()}/graphql.json"
    try:
        resp = requests.post(
            url,
            json={"query": query, "variables": variables or {}},
            headers={"X-Shopify-Access-Token": _token(), "Content-Type": "application/json"},
            timeout=timeout,
        )
    except requests.exceptions.Timeout:
        raise ShopifyError("Shopify took too long to answer. Please try again.")
    except requests.exceptions.RequestException as e:
        raise ShopifyError(f"Couldn't reach Shopify ({type(e).__name__}). Please try again.")
    if resp.status_code == 401 and _retry and not _static_token():
        _forget_token()  # token expired early or was revoked: get a new one once
        return graphql(query, variables, timeout, _retry=False)
    if resp.status_code == 401 or resp.status_code == 403:
        raise ShopifyError("Shopify refused the request: check the Admin API token and its read/write orders permission.")
    if resp.status_code >= 400:
        raise ShopifyError(f"Shopify error {resp.status_code}. Please try again.")
    try:
        body = resp.json()
    except ValueError:
        raise ShopifyError("Shopify sent an unreadable answer. Please try again.")
    if body.get("errors"):
        msg = body["errors"][0].get("message") if isinstance(body["errors"], list) else str(body["errors"])
        log.warning(f"Shopify GraphQL errors: {body['errors']}")
        raise ShopifyError(f"Shopify: {msg}")
    return body.get("data") or {}


def _user_errors(payload, key="userErrors"):
    errs = (payload or {}).get(key) or []
    return "; ".join(e.get("message", "") for e in errs if e)


# ---------- Lookups ----------

def find_order_id_by_name(order_number):
    """Numeric Shopify order id for an order name like '#22052', or None."""
    name = str(order_number or "").strip()
    if not name:
        return None
    if not name.startswith("#"):
        name = f"#{name}"
    data = graphql(
        "query($q: String!) { orders(first: 1, query: $q) { nodes { id legacyResourceId name } } }",
        {"q": f"name:{name}"},
    )
    for node in (data.get("orders") or {}).get("nodes") or []:
        if node.get("name") == name:
            return str(node.get("legacyResourceId"))
    return None


_ORDER_STATE_QUERY = """
query($id: ID!) {
  order(id: $id) {
    id
    name
    tags
    displayFinancialStatus
    displayFulfillmentStatus
    cancelledAt
    shippingAddress {
      firstName lastName company address1 address2 city zip phone provinceCode countryCodeV2
    }
  }
}
"""


def get_order_state(order_id):
    data = graphql(_ORDER_STATE_QUERY, {"id": order_gid(order_id)})
    order = data.get("order")
    if not order:
        raise ShopifyError("This order wasn't found in Shopify.")
    return order


# ---------- Writes ----------

def add_tags(order_id, tags):
    data = graphql(
        "mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { field message } } }",
        {"id": order_gid(order_id), "tags": list(tags)},
    )
    err = _user_errors(data.get("tagsAdd"))
    if err:
        raise ShopifyError(f"Shopify couldn't add the tag: {err}")


def remove_tags(order_id, tags):
    data = graphql(
        "mutation($id: ID!, $tags: [String!]!) { tagsRemove(id: $id, tags: $tags) { userErrors { field message } } }",
        {"id": order_gid(order_id), "tags": list(tags)},
    )
    err = _user_errors(data.get("tagsRemove"))
    if err:
        raise ShopifyError(f"Shopify couldn't remove the tag: {err}")


def mark_as_paid(order_id):
    """Record the outstanding amount as paid. Does nothing if the order is
    already paid (orderMarkAsPaid refuses a second time)."""
    state = get_order_state(order_id)
    if state.get("cancelledAt"):
        raise ShopifyError("This order is cancelled in Shopify, so it can't be marked paid.")
    if (state.get("displayFinancialStatus") or "").upper() == "PAID":
        return state
    data = graphql(
        "mutation($input: OrderMarkAsPaidInput!) { orderMarkAsPaid(input: $input) {"
        " order { id displayFinancialStatus } userErrors { field message } } }",
        {"input": {"id": order_gid(order_id)}},
    )
    payload = data.get("orderMarkAsPaid") or {}
    err = _user_errors(payload)
    if err:
        raise ShopifyError(f"Shopify couldn't mark it paid: {err}")
    return payload.get("order") or {}


ADDRESS_FIELDS = ("address1", "address2", "city")


def update_shipping_address(order_id, changes):
    """Change address1/address2/city on the Shopify order, keeping every
    other part of the address (name, phone, province, country…) as it is."""
    state = get_order_state(order_id)
    if state.get("cancelledAt"):
        raise ShopifyError("This order is cancelled in Shopify.")
    if (state.get("displayFulfillmentStatus") or "").upper() == "FULFILLED":
        raise ShopifyError("This order is already booked/fulfilled in Shopify, so its address can't be changed here.")
    current = state.get("shippingAddress") or {}
    address = {
        "firstName": current.get("firstName"),
        "lastName": current.get("lastName"),
        "company": current.get("company"),
        "address1": current.get("address1"),
        "address2": current.get("address2"),
        "city": current.get("city"),
        "zip": current.get("zip"),
        "phone": current.get("phone"),
        "provinceCode": current.get("provinceCode"),
        "countryCode": current.get("countryCodeV2") or "PK",
    }
    for key in ADDRESS_FIELDS:
        if key in changes:
            address[key] = (changes.get(key) or "").strip() or None
    address = {k: v for k, v in address.items() if v not in (None, "")}
    data = graphql(
        "mutation($input: OrderInput!) { orderUpdate(input: $input) {"
        " order { id shippingAddress { address1 address2 city } } userErrors { field message } } }",
        {"input": {"id": order_gid(order_id), "shippingAddress": address}},
    )
    payload = data.get("orderUpdate") or {}
    err = _user_errors(payload)
    if err:
        raise ShopifyError(f"Shopify couldn't save the address: {err}")
    return ((payload.get("order") or {}).get("shippingAddress")) or {}


# ---------- Import (fills gaps the webhooks missed) ----------

_ORDERS_PAGE_QUERY = """
query($q: String!, $after: String) {
  orders(first: 100, after: $after, query: $q, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      legacyResourceId name createdAt cancelledAt phone
      displayFulfillmentStatus displayFinancialStatus paymentGatewayNames
      totalPriceSet { shopMoney { amount } }
      customer { firstName lastName defaultPhoneNumber { phoneNumber } }
      shippingAddress { name firstName lastName address1 address2 city province zip country phone company }
      lineItems(first: 30) { nodes { title variantTitle quantity } }
    }
  }
}
"""


def iter_orders_since(created_at_min_iso, max_pages=60):
    after = None
    for _ in range(max_pages):
        data = graphql(_ORDERS_PAGE_QUERY, {"q": f"created_at:>={created_at_min_iso}", "after": after}, timeout=30)
        conn = data.get("orders") or {}
        for node in conn.get("nodes") or []:
            yield node
        info = conn.get("pageInfo") or {}
        if not info.get("hasNextPage"):
            return
        after = info.get("endCursor")
