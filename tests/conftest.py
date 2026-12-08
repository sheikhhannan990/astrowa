import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

os.environ.setdefault("SUPABASE_URL", "https://test.supabase.co")
os.environ.setdefault("SUPABASE_SERVICE_ROLE_KEY", "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.x")

import app as app_module  # noqa: E402
import security  # noqa: E402
import shopify_admin  # noqa: E402
from fake_supabase import make_fake  # noqa: E402

ADMIN_ID = "11111111-1111-1111-1111-111111111111"
AGENT_ID = "22222222-2222-2222-2222-222222222222"
TOKENS = {
    "admin-token": {"id": "auth-admin", "email": "arham@example.com", "email_confirmed": True},
    "agent-token": {"id": "auth-agent", "email": "astrolampsorders@gmail.com", "email_confirmed": True},
    "stranger-token": {"id": "auth-stranger", "email": "someone@else.com", "email_confirmed": True},
}


class FakeShopify:
    """Records Shopify calls; set .fail to make the next calls raise."""

    def __init__(self):
        self.calls = []
        self.fail = None
        self.configured_flag = True
        self.lookup = {}

    def _maybe_fail(self):
        if self.fail:
            raise shopify_admin.ShopifyError(self.fail)

    def configured(self):
        return self.configured_flag

    def add_tags(self, sid, tags):
        self._maybe_fail()
        self.calls.append(("add_tags", str(sid), list(tags)))

    def remove_tags(self, sid, tags):
        self._maybe_fail()
        self.calls.append(("remove_tags", str(sid), list(tags)))

    def mark_as_paid(self, sid):
        self._maybe_fail()
        self.calls.append(("mark_as_paid", str(sid)))
        return {}

    def update_shipping_address(self, sid, changes):
        self._maybe_fail()
        self.calls.append(("update_shipping_address", str(sid), dict(changes)))
        return {}

    def find_order_id_by_name(self, name):
        self._maybe_fail()
        self.calls.append(("find_order_id_by_name", name))
        return self.lookup.get(name)


@pytest.fixture
def db(monkeypatch):
    fake = make_fake()
    monkeypatch.setattr(app_module, "supabase", fake)
    app_module._STAFF_CACHE.clear()
    fake.tables["staff"] = [
        {"user_id": ADMIN_ID, "name": "Arham", "role": "admin", "active": True,
         "auth_user_id": "auth-admin", "email": "arham@example.com"},
        {"user_id": AGENT_ID, "name": "Handler", "role": "agent", "active": True,
         "auth_user_id": "auth-agent", "email": "astrolampsorders@gmail.com"},
    ]
    return fake


@pytest.fixture
def shop(monkeypatch):
    fake = FakeShopify()
    for name in ("configured", "add_tags", "remove_tags", "mark_as_paid",
                 "update_shipping_address", "find_order_id_by_name"):
        monkeypatch.setattr(shopify_admin, name, getattr(fake, name))
    return fake


@pytest.fixture
def client(db, shop, monkeypatch):
    monkeypatch.setattr(security, "verify_access_token", lambda token, *a, **k: TOKENS.get(token))
    monkeypatch.setattr(app_module, "AUTH_REQUIRED", True)
    # Never call WhatsApp from tests.
    sent = []

    def fake_deliver(staff, conversation_id, phone, message, **kw):
        sent.append((phone, message))
        return True, "wamid.test", 200
    monkeypatch.setattr(app_module, "deliver_text", fake_deliver)
    app_module.app.config["TESTING"] = True
    c = app_module.app.test_client()
    c.sent = sent
    return c


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def add_order(db, **fields):
    row = {
        "id": fields.pop("id", None) or f"order-{len(db.tables.get('orders', [])) + 1}",
        "shopify_order_id": "900001",
        "order_number": "#22001",
        "phone": "923001234567",
        "customer_name": "Test Customer",
        "conversation_id": "conv-1",
        "total": 1798,
        "items_text": "Sunset Lamp x 1",
        "payment_method": "cod",
        "payment_status": "none",
        "shipping_address": {"address1": "House 1, Street 2", "city": "Lahore"},
        "city": "Lahore",
        "stage": "pending",
        "flags": [],
        "call_attempts": 0,
        "ready": False,
        "cancel_review_needed": False,
        "order_created_at": "2026-12-08T10:00:00+00:00",
    }
    row.update(fields)
    db.tables.setdefault("orders", []).append(row)
    db.tables.setdefault("conversations", [])
    if not any(c["id"] == row["conversation_id"] for c in db.tables["conversations"]):
        db.tables["conversations"].append({"id": row["conversation_id"], "phone": row["phone"],
                                           "customer_name": row["customer_name"], "unread_count": 2})
    return row


def get_order(db, order_id):
    return next(o for o in db.tables["orders"] if o["id"] == order_id)
