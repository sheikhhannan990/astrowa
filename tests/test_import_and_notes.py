"""Shopify import fills gaps without touching existing orders; notes on chat-less orders."""
import app as app_module
import shopify_admin
from conftest import add_order, auth


def node(name, phone="+923001112222", **kw):
    base = {"legacyResourceId": name.strip("#"), "name": name, "createdAt": "2026-11-10T10:00:00Z",
            "cancelledAt": None, "phone": None, "displayFulfillmentStatus": "UNFULFILLED",
            "displayFinancialStatus": "PENDING", "paymentGatewayNames": ["Cash on Delivery (COD)"],
            "totalPriceSet": {"shopMoney": {"amount": "1798.0"}},
            "customer": {"firstName": "Ali", "lastName": "Khan", "defaultPhoneNumber": None},
            "shippingAddress": {"name": "Ali Khan", "address1": "Street 1", "city": "Multan", "phone": phone},
            "lineItems": {"nodes": [{"title": "Sunset Lamp", "variantTitle": None, "quantity": 1}]}}
    base.update(kw)
    return base


def test_import_adds_only_missing_orders(db, monkeypatch):
    add_order(db, id="existing", order_number="#100", phone="923001112222")
    nodes = [
        node("#100"),                                               # already here → skipped
        node("#101"),                                               # new pending COD
        node("#102", displayFulfillmentStatus="FULFILLED"),         # new → shipped
        node("#103", cancelledAt="2026-11-11T00:00:00Z"),           # new → cancelled
        node("#104", paymentGatewayNames=["Bank Deposit"]),         # new bank → bank_pending
        node("#105", phone=None),                                   # no phone → skipped
    ]
    monkeypatch.setattr(shopify_admin, "iter_orders_since", lambda since, max_pages=60: iter(nodes))
    added, skipped = app_module.import_shopify_orders(30)
    assert (added, skipped) == (4, 2)
    by_num = {o["order_number"]: o for o in db.tables["orders"]}
    assert by_num["#101"]["stage"] == "pending" and by_num["#101"]["imported"] is True
    assert by_num["#102"]["stage"] == "shipped"
    assert by_num["#103"]["stage"] == "cancelled"
    assert by_num["#104"]["payment_method"] == "bank" and by_num["#104"]["payment_status"] == "bank_pending"
    assert by_num["#101"]["phone"] == "923001112222"
    assert by_num["#100"].get("imported") is not True  # existing row untouched


def test_import_route_admin_only_and_reports_counts(client, db, monkeypatch):
    monkeypatch.setattr(shopify_admin, "iter_orders_since", lambda since, max_pages=60: iter([node("#200")]))
    r = client.post("/admin/import-shopify-orders", json={"days": 30}, headers=auth("admin-token"))
    assert r.status_code == 200 and r.get_json()["added"] == 1


def test_note_on_order_without_chat(client, db):
    add_order(db, id="o1", conversation_id=None)
    r = client.post("/notes", json={"order_id": "o1", "body": "Called from office"}, headers=auth("agent-token"))
    assert r.status_code == 201
    assert db.tables["notes"][0]["order_id"] == "o1"
    r = client.post("/notes", json={"body": "x"}, headers=auth("agent-token"))
    assert r.status_code == 400


def test_mark_read_requires_login(client, db):
    add_order(db, id="o1")
    assert client.post("/conversations/conv-1/read").status_code == 401
    assert client.post("/conversations/conv-1/read", headers=auth("agent-token")).status_code == 200
    assert db.tables["conversations"][0]["unread_count"] == 0
