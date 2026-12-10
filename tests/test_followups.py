"""Follow-up list: Day 1 (2 calls + WhatsApp message) → Day 2 → Day 3 → no response.

No times: each step is done once a day, and an order enters follow-up only
through "Didn't pick up" — never because of a note.
"""
from datetime import datetime, timedelta, timezone

import pytest

import app as app_module
from conftest import add_order, auth, get_order

PKT = timezone(timedelta(hours=5))


class Clock:
    def __init__(self):
        self.t = datetime(2026, 12, 10, 12, 0, tzinfo=PKT)

    def next_day(self, hour=12):
        self.t = (self.t + timedelta(days=1)).replace(hour=hour)


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(app_module, "now_utc", lambda: c.t.astimezone(timezone.utc))
    return c


def act(client, oid, token="agent-token", **body):
    return client.post(f"/orders/{oid}/action", json=body, headers=auth(token))


def miss(client, oid, messaged=False):
    return act(client, oid, action="call", outcome="no_answer", messaged=messaged)


def due(db, oid):
    return app_module.followup_due_today(get_order(db, oid))


def test_note_alone_never_adds_to_followups(client, db, clock):
    add_order(db, id="o1", conversation_id=None)
    r = client.post("/notes", json={"order_id": "o1", "body": "Customer will pick up himself"}, headers=auth("agent-token"))
    assert r.status_code == 201
    assert get_order(db, "o1").get("followup_state") is None


def test_full_three_day_routine_ends_in_no_response(client, db, clock):
    add_order(db, id="o1")
    # Day 1, first call: no answer + WhatsApp message → in follow-ups, 2nd call due today.
    assert miss(client, "o1", messaged=True).status_code == 200
    o = get_order(db, "o1")
    assert (o["followup_state"], o["followup_step"]) == ("open", 1)
    assert [e["kind"] for e in o["followup_log"]] == ["call", "message"]
    assert due(db, "o1")  # 2nd call at the end of the same shift
    # Day 1, end of shift: 2nd call, no answer → Day 2, not due again today.
    miss(client, "o1")
    assert get_order(db, "o1")["followup_step"] == 2 and not due(db, "o1")
    # Day 2
    clock.next_day()
    assert due(db, "o1")
    miss(client, "o1")
    assert get_order(db, "o1")["followup_step"] == 3 and not due(db, "o1")
    # Day 3: last call, no answer → the app suggests cancelling.
    clock.next_day()
    assert due(db, "o1")
    r = miss(client, "o1")
    assert r.get_json()["followup_last"] is True
    r = act(client, "o1", action="cancel_no_response")
    assert r.status_code == 200, r.get_json()
    o = get_order(db, "o1")
    assert o["stage"] == "cancelled" and o["cancel_reason"] == "No response after all follow-ups"
    assert o["followup_state"] == "no_response" and o["followup_closed_by"]
    days = [(e["day"], e["kind"]) for e in o["followup_log"]]
    assert days == [(1, "call"), (1, "message"), (1, "call"), (2, "call"), (3, "call"), (3, "result")]


def test_missed_day_does_not_skip_a_step(client, db, clock):
    add_order(db, id="o1")
    miss(client, "o1", messaged=True)
    miss(client, "o1")             # Day 1 done → Day 2
    clock.next_day(); clock.next_day()   # he didn't call on day 2
    assert get_order(db, "o1")["followup_step"] == 2 and due(db, "o1")


def test_no_response_before_day_three_needs_force(client, db, clock):
    add_order(db, id="o1")
    miss(client, "o1", messaged=True)
    r = act(client, "o1", action="cancel_no_response")
    assert r.status_code == 409 and "only Day 1" in r.get_json()["error"]
    assert get_order(db, "o1")["stage"] == "pending"
    assert act(client, "o1", action="cancel_no_response", force=True).status_code == 200
    assert get_order(db, "o1")["followup_state"] == "no_response"


def test_confirmed_on_call_closes_as_confirmed(client, db, clock):
    add_order(db, id="o1")
    miss(client, "o1", messaged=True)
    clock.next_day()
    r = act(client, "o1", action="call", outcome="confirmed_ready")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["stage"] == "confirmed" and o["ready"] is True and o["followup_state"] == "confirmed"


def test_customer_cancel_closes_as_cancelled(client, db, clock):
    add_order(db, id="o1")
    miss(client, "o1")
    act(client, "o1", action="cancel", reason="Changed mind")
    o = get_order(db, "o1")
    assert o["followup_state"] == "cancelled" and o["cancel_reason"] == "Changed mind"


def test_customer_confirms_by_whatsapp_button_closes_as_confirmed(client, db, clock):
    order = add_order(db, id="o1")
    miss(client, "o1")
    app_module.set_order_stage(get_order(db, "o1"), "confirmed", "Customer", via="button")
    assert get_order(db, "o1")["followup_state"] == "confirmed"


def test_shipped_closes_as_confirmed(client, db, clock):
    add_order(db, id="o1", stage="confirmed")
    miss(client, "o1")
    app_module.set_order_stage(get_order(db, "o1"), "shipped", "Shopify", sync_conversation=False)
    assert get_order(db, "o1")["followup_state"] == "confirmed"


def test_call_back_keeps_step_but_counts_today(client, db, clock):
    add_order(db, id="o1")
    miss(client, "o1", messaged=True)
    miss(client, "o1")
    clock.next_day()
    act(client, "o1", action="call", outcome="call_back")
    o = get_order(db, "o1")
    assert o["followup_step"] == 2 and not due(db, "o1")
    clock.next_day()
    assert due(db, "o1")


def test_bank_customer_screenshot_closes_as_confirmed(client, db, clock):
    add_order(db, id="b1", payment_method="bank", payment_status="bank_pending")
    miss(client, "b1", messaged=True)
    act(client, "b1", action="screenshot_in_chat")
    o = get_order(db, "b1")
    assert o["followup_state"] == "confirmed" and o["payment_status"] == "screenshot_received"


def test_bank_customer_says_will_pay_closes_as_confirmed(client, db, clock):
    add_order(db, id="b1", payment_method="bank", payment_status="bank_pending")
    miss(client, "b1")
    act(client, "b1", action="call", outcome="confirmed")
    o = get_order(db, "b1")
    assert o["followup_state"] == "confirmed" and o["stage"] == "pending"


def test_extra_whatsapp_message_logged(client, db, clock):
    add_order(db, id="o1")
    miss(client, "o1")
    assert act(client, "o1", action="followup_message").status_code == 200
    assert get_order(db, "o1")["followup_log"][-1]["kind"] == "message"
    add_order(db, id="o2", order_number="#1002", conversation_id=None)
    assert act(client, "o2", action="followup_message").status_code == 400


def test_reopened_order_can_start_a_new_followup(client, db, clock):
    add_order(db, id="o1")
    miss(client, "o1")
    act(client, "o1", action="cancel_no_response", force=True)
    act(client, "o1", action="reopen")
    miss(client, "o1")
    o = get_order(db, "o1")
    assert o["followup_state"] == "open" and o["followup_step"] == 1 and len(o["followup_log"]) == 1


def test_no_more_timed_followups_or_unreachable_flag(client, db, clock):
    add_order(db, id="o1", call_attempts=9)
    miss(client, "o1")
    assert "unreachable" not in (get_order(db, "o1")["flags"] or [])
    assert not [f for f in db.tables.get("followups", []) if f["order_id"] == "o1" and f["done_at"] is None]


def test_shipped_order_cannot_enter_followups(client, db, clock):
    add_order(db, id="o1", stage="shipped")
    assert miss(client, "o1").status_code == 400
