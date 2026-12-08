"""Bank-deposit flow: handler collects proof, only an admin marks it paid."""
import io

from conftest import add_order, auth, get_order


def act(client, order_id, token="agent-token", **body):
    return client.post(f"/orders/{order_id}/action", json=body, headers=auth(token))


def bank_order(db, **kw):
    kw.setdefault("payment_method", "bank")
    kw.setdefault("payment_status", "bank_pending")
    return add_order(db, **kw)


def test_admin_mark_paid_marks_shopify_paid_and_ready(client, db, shop):
    bank_order(db, id="b1", payment_status="screenshot_received")
    r = act(client, "b1", token="admin-token", action="mark_paid")
    assert r.status_code == 200, r.get_json()
    assert shop.calls == [("mark_as_paid", "900001"), ("add_tags", "900001", ["READY"])]
    o = get_order(db, "b1")
    assert o["payment_status"] == "paid" and o["stage"] == "confirmed" and o["ready"] is True
    assert o["payment_verified_by"] == "Arham"
    assert client.sent == []  # no WhatsApp message unless asked


def test_mark_paid_shopify_failure_changes_nothing(client, db, shop):
    bank_order(db, id="b1", payment_status="screenshot_received")
    shop.fail = "Shopify couldn't mark it paid: order has no outstanding balance"
    r = act(client, "b1", token="admin-token", action="mark_paid")
    assert r.status_code == 400
    o = get_order(db, "b1")
    assert o["payment_status"] == "screenshot_received" and o["stage"] == "pending" and o["ready"] is False


def test_mark_paid_refuses_cod_and_cancelled(client, db, shop):
    add_order(db, id="c1")
    assert act(client, "c1", token="admin-token", action="mark_paid").status_code == 400
    bank_order(db, id="b2", stage="cancelled", order_number="#22002", phone="923001111111", conversation_id="conv-2")
    assert act(client, "b2", token="admin-token", action="mark_paid").status_code == 400
    assert shop.calls == []


def test_mark_paid_without_shopify_connected_warns_and_is_not_ready(client, db, shop):
    shop.configured_flag = False
    bank_order(db, id="b1", payment_status="screenshot_received")
    r = act(client, "b1", token="admin-token", action="mark_paid")
    assert r.status_code == 200
    assert "Shopify isn't connected" in r.get_json()["warning"]
    o = get_order(db, "b1")
    assert o["payment_status"] == "paid" and o["ready"] is False


def test_admin_paid_from_inbox_status_menu_uses_same_path(client, db, shop):
    bank_order(db, id="b1", payment_status="screenshot_received")
    r = client.post("/conversations/conv-1/set-status", json={"last_template": "paid"}, headers=auth("admin-token"))
    assert r.status_code == 200
    assert ("mark_as_paid", "900001") in shop.calls
    assert get_order(db, "b1")["payment_status"] == "paid"


def test_screenshot_upload_moves_to_screenshot_received(client, db, shop):
    bank_order(db, id="b1")
    r = client.post("/orders/b1/payment-screenshot", headers=auth("agent-token"),
                    data={"file": (io.BytesIO(b"\x89PNG fake"), "proof.png", "image/png")},
                    content_type="multipart/form-data")
    assert r.status_code == 201, r.get_json()
    assert get_order(db, "b1")["payment_status"] == "screenshot_received"
    shot = db.tables["payment_screenshots"][0]
    assert shot["uploaded_by_name"] == "Handler" and shot["storage_path"].startswith("b1/")
    assert shot["storage_path"] in db.storage["payment-proofs"]


def test_screenshot_upload_rejects_bad_input(client, db, shop):
    bank_order(db, id="b1")
    add_order(db, id="c1", order_number="#22002", phone="923001111111", conversation_id="conv-2")
    up = lambda oid, data, name, mime: client.post(  # noqa: E731
        f"/orders/{oid}/payment-screenshot", headers=auth("agent-token"),
        data={"file": (io.BytesIO(data), name, mime)}, content_type="multipart/form-data")
    assert up("c1", b"x", "a.png", "image/png").status_code == 400          # COD order
    assert up("b1", b"x", "a.exe", "application/x-msdownload").status_code == 400  # wrong type
    assert up("b1", b"x" * (10 * 1024 * 1024 + 1), "a.png", "image/png").status_code == 400  # too big
    r = client.post("/orders/b1/payment-screenshot", headers=auth("agent-token"), data={},
                    content_type="multipart/form-data")
    assert r.status_code == 400
    assert get_order(db, "b1")["payment_status"] == "bank_pending"


def test_screenshot_storage_failure_reports_error(client, db, shop):
    bank_order(db, id="b1")
    db.fail_storage = True
    r = client.post("/orders/b1/payment-screenshot", headers=auth("agent-token"),
                    data={"file": (io.BytesIO(b"png"), "p.png", "image/png")}, content_type="multipart/form-data")
    assert r.status_code == 500
    assert get_order(db, "b1")["payment_status"] == "bank_pending"


def test_screenshot_in_chat(client, db, shop):
    bank_order(db, id="b1")
    assert act(client, "b1", action="screenshot_in_chat").status_code == 200
    assert get_order(db, "b1")["payment_status"] == "screenshot_received"


def test_switch_to_cod_then_confirm_and_ready(client, db, shop):
    bank_order(db, id="b1")
    assert act(client, "b1", action="switch_cod").status_code == 200
    o = get_order(db, "b1")
    assert o["payment_method"] == "cod" and o["payment_status"] == "none"
    assert act(client, "b1", action="confirm_ready").status_code == 200
    assert get_order(db, "b1")["ready"] is True


def test_cannot_switch_paid_order_to_cod(client, db, shop):
    bank_order(db, id="b1", payment_status="paid", stage="confirmed")
    assert act(client, "b1", action="switch_cod").status_code == 400


def test_payment_not_received_goes_back_to_handler(client, db, shop):
    bank_order(db, id="b1", payment_status="screenshot_received")
    r = act(client, "b1", token="admin-token", action="payment_not_received", note="No credit in bank")
    assert r.status_code == 200
    assert get_order(db, "b1")["payment_status"] == "not_received"
    fu = [f for f in db.tables["followups"] if f["order_id"] == "b1" and f["done_at"] is None]
    assert len(fu) == 1


def test_bank_confirm_on_call_does_not_confirm_order(client, db, shop):
    bank_order(db, id="b1")
    r = act(client, "b1", action="call", outcome="confirmed")
    assert r.status_code == 200
    o = get_order(db, "b1")
    assert o["stage"] == "pending" and o["ready"] is False
    assert act(client, "b1", action="confirm").status_code == 400
