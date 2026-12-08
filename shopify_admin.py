"""Small Shopify Admin GraphQL client for the order workflow.

Used to keep Shopify in step with what the team does in the inbox:
  * READY tag  — the handler marks an order ready to book; PostEx books from
                 the Shopify "Ready to book" view (tag READY + unfulfilled).
  * address    — edits made in the inbox are written to the Shopify order,
                 so the PostEx label always has the corrected address.
  * paid       — an admin's verified bank payment marks the order paid, so
                 PostEx books it with COD Rs 0.

Needs SHOPIFY_STORE_DOMAIN (e.g. astro-lamps.myshopify.com) and
SHOPIFY_ADMIN_TOKEN (custom app, scopes read_orders + write_orders).
"""
import logging
import os

import requests

log = logging.getLogger("astrowa")

READY_TAG = "READY"


class ShopifyError(Exception):
    """A Shopify call failed. The message is safe to show to the team."""


def _domain():
    d = (os.getenv("SHOPIFY_STORE_DOMAIN") or "").strip().lower()
    d = d.removeprefix("https://").removeprefix("http://").rstrip("/")
    return d


def _token():
    return (os.getenv("SHOPIFY_ADMIN_TOKEN") or "").strip()


def _version():
    return (os.getenv("SHOPIFY_API_VERSION") or "2025-10").strip()


def configured():
    return bool(_domain() and _token())


def order_gid(order_id):
    s = str(order_id or "").strip()
    if not s:
        return None
    return s if s.startswith("gid://") else f"gid://shopify/Order/{s}"


def graphql(query, variables=None, timeout=15):
    if not configured():
        raise ShopifyError("Shopify isn't connected yet (SHOPIFY_STORE_DOMAIN / SHOPIFY_ADMIN_TOKEN missing).")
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
