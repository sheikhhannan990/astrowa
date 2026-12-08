"""Sign-in and role checks — the handler must never reach admin actions."""
import app as app_module
from conftest import add_order, auth


def test_no_token_is_rejected_when_auth_required(client):
    r = client.get("/config")
    assert r.status_code == 401
    assert r.get_json()["auth"] == 401


def test_invalid_token_is_rejected(client):
    r = client.get("/config", headers=auth("expired-or-fake"))
    assert r.status_code == 401


def test_login_that_is_not_a_team_member_is_rejected(client):
    r = client.get("/me", headers=auth("stranger-token"))
    assert r.status_code == 403


def test_signed_in_agent_gets_his_profile_without_secrets(client):
    r = client.get("/me", headers=auth("agent-token"))
    assert r.status_code == 200
    me = r.get_json()["staff"]
    assert me["role"] == "agent" and me["name"] == "Handler"
    assert "auth_user_id" not in me


def test_deactivated_member_is_locked_out(client, db):
    for s in db.tables["staff"]:
        if s["name"] == "Handler":
            s["active"] = False
    r = client.get("/me", headers=auth("agent-token"))
    assert r.status_code == 403


def test_first_login_links_by_confirmed_email(client, db):
    db.tables["staff"].append({"user_id": "33333333-3333-3333-3333-333333333333", "name": "Cofounder",
                               "role": "admin", "active": True, "auth_user_id": None,
                               "email": "cofounder@example.com"})
    from conftest import TOKENS
    TOKENS["cof-token"] = {"id": "auth-cof", "email": "cofounder@example.com", "email_confirmed": True}
    r = client.get("/me", headers=auth("cof-token"))
    assert r.status_code == 200
    assert r.get_json()["staff"]["role"] == "admin"
    row = next(s for s in db.tables["staff"] if s["name"] == "Cofounder")
    assert row["auth_user_id"] == "auth-cof"


def test_unconfirmed_email_is_not_linked(client, db):
    db.tables["staff"].append({"user_id": "44444444-4444-4444-4444-444444444444", "name": "X",
                               "role": "admin", "active": True, "auth_user_id": None, "email": "x@example.com"})
    from conftest import TOKENS
    TOKENS["x-token"] = {"id": "auth-x", "email": "x@example.com", "email_confirmed": False}
    r = client.get("/me", headers=auth("x-token"))
    assert r.status_code == 403


def test_agent_cannot_manage_team(client):
    assert client.get("/team", headers=auth("agent-token")).status_code == 403
    assert client.post("/team", json={"name": "Me", "role": "admin"}, headers=auth("agent-token")).status_code == 403
    assert client.get("/team", headers=auth("admin-token")).status_code == 200


def test_agent_cannot_delete_chats(client):
    assert client.delete("/conversations/conv-1", headers=auth("agent-token")).status_code == 403
    r = client.post("/conversations/bulk-delete", json={"ids": ["conv-1"]}, headers=auth("agent-token"))
    assert r.status_code == 403


def test_agent_cannot_mark_paid_by_any_route(client, db):
    add_order(db, id="b1", payment_method="bank", payment_status="screenshot_received")
    r = client.post("/orders/b1/action", json={"action": "mark_paid"}, headers=auth("agent-token"))
    assert r.status_code == 403
    r = client.post("/conversations/conv-1/set-status", json={"last_template": "paid"}, headers=auth("agent-token"))
    assert r.status_code == 403
    r = client.post("/orders/b1/action", json={"action": "payment_not_received"}, headers=auth("agent-token"))
    assert r.status_code == 403
    assert db.tables["orders"][0]["payment_status"] == "screenshot_received"


def test_admin_only_import_route(client):
    assert client.post("/admin/import-shopify-orders", json={}, headers=auth("agent-token")).status_code == 403


def test_legacy_mode_still_works_without_token(client, monkeypatch):
    """Before AUTH_REQUIRED is switched on, the old inbox (no token) keeps working."""
    monkeypatch.setattr(app_module, "AUTH_REQUIRED", False)
    assert client.get("/config").status_code == 200
    # …but an unknown device is an agent, so admin routes stay closed.
    assert client.get("/team").status_code == 403


def test_webhooks_do_not_need_a_login(client, monkeypatch):
    monkeypatch.setenv("WEBHOOK_VERIFY_MODE", "off")
    r = client.post("/whatsapp/webhook", json={"entry": []})
    assert r.status_code == 200
