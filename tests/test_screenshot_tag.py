"""Chat dropdown "Screenshot received" for bank orders."""
from conftest import add_order, auth, get_order


def bank(db, **kw):
    kw.setdefault("payment_method", "bank")
    kw.setdefault("payment_status", "bank_pending")
    row = add_order(db, **kw)
    db.tables["conversations"][0]["last_template"] = "bank_pending"
    return row


def set_tag(client, tag, token="agent-token"):
    return client.post("/conversations/conv-1/set-status", json={"last_template": tag}, headers=auth(token))


def conv(db):
    return db.tables["conversations"][0]


def test_agent_can_mark_screenshot_received_from_dropdown(client, db):
    bank(db, id="b1")
    r = set_tag(client, "screenshot_received")
    assert r.status_code == 200, r.get_json()
    assert conv(db)["last_template"] == "screenshot_received"
    o = get_order(db, "b1")
    assert o["payment_status"] == "screenshot_received" and o["stage"] == "pending"
    assert any("waiting for admin" in a["summary"] for a in db.tables["activity"])


def test_dropdown_screenshot_refused_for_cod_and_paid(client, db):
    add_order(db, id="c1")
    assert set_tag(client, "screenshot_received").status_code == 400
    assert conv(db).get("last_template") != "screenshot_received"
    get_order(db, "c1").update(payment_method="bank", payment_status="paid")
    assert set_tag(client, "screenshot_received").status_code == 400


def test_order_button_and_upload_also_tag_the_chat(client, db, shop):
    bank(db, id="b1")
    r = client.post("/orders/b1/action", json={"action": "screenshot_in_chat"}, headers=auth("agent-token"))
    assert r.status_code == 200
    assert conv(db)["last_template"] == "screenshot_received"


def test_not_received_puts_chat_back_to_bank_pending(client, db, shop):
    bank(db, id="b1")
    set_tag(client, "screenshot_received")
    r = client.post("/orders/b1/action", json={"action": "payment_not_received"}, headers=auth("admin-token"))
    assert r.status_code == 200
    assert conv(db)["last_template"] == "bank_pending"
    assert get_order(db, "b1")["payment_status"] == "not_received"


def test_admin_paid_after_screenshot_tags_chat_paid(client, db, shop):
    bank(db, id="b1")
    set_tag(client, "screenshot_received")
    r = client.post("/orders/b1/action", json={"action": "mark_paid"}, headers=auth("admin-token"))
    assert r.status_code == 200, r.get_json()
    assert conv(db)["last_template"] == "paid"
    assert get_order(db, "b1")["payment_status"] == "paid"


def test_screenshot_does_not_overwrite_cancelled_chat_tag(client, db):
    bank(db, id="b1")
    conv(db)["last_template"] = "fulfilled"
    client.post("/orders/b1/action", json={"action": "screenshot_in_chat"}, headers=auth("agent-token"))
    assert conv(db)["last_template"] == "fulfilled"
