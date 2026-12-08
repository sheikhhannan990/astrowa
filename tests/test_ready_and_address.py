"""READY tag rules and address edits — Shopify first, then our record."""
from conftest import add_order, auth, get_order


def act(client, order_id, token="agent-token", **body):
    return client.post(f"/orders/{order_id}/action", json=body, headers=auth(token))


# ---------- READY ----------

def test_cannot_mark_pending_order_ready(client, db, shop):
    add_order(db, id="o1", stage="pending")
    r = act(client, "o1", action="mark_ready")
    assert r.status_code == 400
    assert "Confirm" in r.get_json()["error"]
    assert shop.calls == [] and get_order(db, "o1")["ready"] is False


def test_mark_ready_tags_shopify_then_saves(client, db, shop):
    add_order(db, id="o1", stage="confirmed")
    r = act(client, "o1", action="mark_ready")
    assert r.status_code == 200, r.get_json()
    assert shop.calls == [("add_tags", "900001", ["READY"])]
    o = get_order(db, "o1")
    assert o["ready"] is True and o["ready_by"] == "Handler"
    assert any(a["kind"] == "ready" for a in db.tables["activity"])


def test_shopify_failure_changes_nothing(client, db, shop):
    add_order(db, id="o1", stage="confirmed")
    shop.fail = "Shopify took too long to answer."
    r = act(client, "o1", action="mark_ready")
    assert r.status_code == 400
    assert "nothing was changed" in r.get_json()["error"]
    assert get_order(db, "o1")["ready"] is False


def test_unpaid_bank_order_cannot_be_ready(client, db, shop):
    add_order(db, id="o1", stage="confirmed", payment_method="bank", payment_status="screenshot_received")
    r = act(client, "o1", action="mark_ready")
    assert r.status_code == 400 and "Bank deposit" in r.get_json()["error"]
    r = act(client, "o1", action="confirm_ready")
    assert r.status_code == 400
    assert shop.calls == []


def test_cancelled_and_shipped_orders_cannot_be_ready(client, db, shop):
    add_order(db, id="c1", stage="cancelled")
    add_order(db, id="s1", stage="shipped", order_number="#22002", phone="923001111111", conversation_id="conv-2")
    assert act(client, "c1", action="mark_ready").status_code == 400
    assert act(client, "s1", action="mark_ready").status_code == 400
    assert shop.calls == []


def test_confirm_ready_in_one_step(client, db, shop):
    add_order(db, id="o1", stage="pending")
    r = act(client, "o1", action="confirm_ready")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["stage"] == "confirmed" and o["ready"] is True


def test_call_confirmed_ready(client, db, shop):
    add_order(db, id="o1", stage="pending")
    r = act(client, "o1", action="call", outcome="confirmed_ready")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["stage"] == "confirmed" and o["ready"] is True and o["call_attempts"] == 1


def test_unready_removes_tag_and_failure_keeps_it(client, db, shop):
    add_order(db, id="o1", stage="confirmed", ready=True)
    shop.fail = "Shopify error 500. Please try again."
    assert act(client, "o1", action="unready").status_code == 400
    assert get_order(db, "o1")["ready"] is True
    shop.fail = None
    assert act(client, "o1", action="unready").status_code == 200
    assert get_order(db, "o1")["ready"] is False
    assert ("remove_tags", "900001", ["READY"]) in shop.calls


def test_missing_shopify_id_is_looked_up_by_order_number(client, db, shop):
    add_order(db, id="o1", stage="confirmed", shopify_order_id=None, order_number="#22052")
    shop.lookup["#22052"] = "777"
    r = act(client, "o1", action="mark_ready")
    assert r.status_code == 200
    assert ("add_tags", "777", ["READY"]) in shop.calls
    assert get_order(db, "o1")["shopify_order_id"] == "777"


def test_order_not_in_shopify_is_not_marked_ready(client, db, shop):
    add_order(db, id="o1", stage="confirmed", shopify_order_id=None, order_number="#99999")
    r = act(client, "o1", action="mark_ready")
    assert r.status_code == 400
    assert get_order(db, "o1")["ready"] is False


def test_no_answer_on_ready_order_removes_ready_and_schedules_call(client, db, shop):
    add_order(db, id="o1", stage="confirmed", ready=True)
    r = act(client, "o1", action="call", outcome="no_answer")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["ready"] is False
    assert ("remove_tags", "900001", ["READY"]) in shop.calls
    open_fu = [f for f in db.tables["followups"] if f["order_id"] == "o1" and f["done_at"] is None]
    assert len(open_fu) == 1 and open_fu[0]["kind"] == "call"


def test_cancel_clears_ready_and_tag(client, db, shop):
    add_order(db, id="o1", stage="confirmed", ready=True)
    r = act(client, "o1", action="cancel", reason="Changed mind")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["stage"] == "cancelled" and o["ready"] is False
    assert o["cancel_review_needed"] is False  # recorded by the handler himself
    assert ("remove_tags", "900001", ["READY"]) in shop.calls


def test_cancel_never_touches_shopify_order_status(client, db, shop):
    add_order(db, id="o1", stage="pending")
    act(client, "o1", action="cancel", reason="Changed mind")
    assert all(c[0] in ("remove_tags",) for c in shop.calls)


def test_unreachable_after_five_attempts(client, db, shop):
    add_order(db, id="o1", stage="pending", call_attempts=4)
    r = act(client, "o1", action="call", outcome="no_answer")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert "unreachable" in o["flags"]
    assert not [f for f in db.tables.get("followups", []) if f["order_id"] == "o1" and f["done_at"] is None]


# ---------- Address ----------

def test_address_edit_goes_to_shopify_and_here(client, db, shop):
    add_order(db, id="o1", stage="confirmed", flags=["address_incomplete", "important"])
    r = act(client, "o1", action="edit_address", address1="House 12, Street 4, DHA Phase 5", city="Lahore")
    assert r.status_code == 200, r.get_json()
    assert shop.calls == [("update_shipping_address", "900001",
                           {"address1": "House 12, Street 4, DHA Phase 5", "city": "Lahore"})]
    o = get_order(db, "o1")
    assert o["shipping_address"]["address1"] == "House 12, Street 4, DHA Phase 5"
    assert o["address_updated_by"] == "Handler"
    assert "address_incomplete" not in o["flags"] and "important" in o["flags"]
    conv = db.tables["conversations"][0]
    assert conv["shipping_address"]["address1"] == "House 12, Street 4, DHA Phase 5"


def test_address_edit_shopify_failure_changes_nothing(client, db, shop):
    add_order(db, id="o1", stage="confirmed")
    shop.fail = "Shopify couldn't save the address: Address1 is invalid"
    r = act(client, "o1", action="edit_address", address1="New address here")
    assert r.status_code == 400
    assert get_order(db, "o1")["shipping_address"]["address1"] == "House 1, Street 2"


def test_address_cannot_be_blank_or_changed_after_shipping(client, db, shop):
    add_order(db, id="o1", stage="confirmed")
    assert act(client, "o1", action="edit_address", address1="   ").status_code == 400
    add_order(db, id="s1", stage="shipped", order_number="#22002", phone="923001111111", conversation_id="conv-2")
    assert act(client, "s1", action="edit_address", address1="Somewhere").status_code == 400
    assert shop.calls == []


def test_address_saved_locally_with_warning_when_shopify_not_connected(client, db, shop):
    shop.configured_flag = False
    add_order(db, id="o1", stage="confirmed")
    r = act(client, "o1", action="edit_address", address1="House 99")
    assert r.status_code == 200
    assert "Shopify isn't connected" in r.get_json()["warning"]
    assert get_order(db, "o1")["shipping_address"]["address1"] == "House 99"


# ---------- Cancellation review ----------

def test_cancel_checked_and_reopen(client, db, shop):
    add_order(db, id="o1", stage="cancelled", cancel_review_needed=True, cancel_reason="Customer cancelled on WhatsApp")
    r = act(client, "o1", action="cancel_checked", reason="Price / budget")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["cancel_review_needed"] is False and o["cancel_reason"] == "Price / budget"
    r = act(client, "o1", action="reopen")
    assert r.status_code == 200
    assert get_order(db, "o1")["stage"] == "pending"
