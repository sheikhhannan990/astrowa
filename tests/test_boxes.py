"""Pending box workflow: boxes, cancelled after booking, archive return,
replies on booked orders, "cleared from Pending" log and shifts."""
from datetime import datetime, timedelta, timezone

import pytest

import app as app_module
from conftest import AGENT_ID, add_order, auth, get_order

PKT = timezone(timedelta(hours=5))


@pytest.fixture
def clock(monkeypatch):
    class Clock:
        t = datetime(2026, 12, 14, 12, 0, tzinfo=PKT)
    monkeypatch.setattr(app_module, "now_utc", lambda: Clock.t.astimezone(timezone.utc))
    return Clock


def act(client, oid, token="agent-token", **body):
    return client.post(f"/orders/{oid}/action", json=body, headers=auth(token))


def kinds(db, kind):
    return [a for a in db.tables.get("activity", []) if a["kind"] == kind]


# ---------- boxes ----------

@pytest.mark.parametrize("fields,box", [
    ({}, "pending"),
    ({"stage": "confirmed"}, "pending"),
    ({"stage": "confirmed", "ready": True}, "ready"),
    ({"followup_state": "open"}, "followups"),
    ({"payment_method": "bank", "payment_status": "screenshot_received"}, "screenshot"),
    ({"payment_method": "bank", "payment_status": "bank_pending"}, "pending"),
    ({"stage": "cancelled"}, "cancelled"),
    ({"archived_at": "2026-12-14T00:00:00+00:00"}, "archive"),
    ({"stage": "shipped"}, None),
    ({"stage": "shipped", "booked_reply_at": "2026-12-14T00:00:00+00:00"}, "pending"),
])
def test_order_box(fields, box):
    base = {"stage": "pending", "payment_method": "cod", "payment_status": "none", "ready": False}
    assert app_module.order_box(dict(base, **fields)) == box


# ---------- cancelled after booking ----------

def test_cancel_after_booking_goes_to_pull_before_dispatch(client, db, clock):
    add_order(db, id="o1", stage="shipped", tracking_number="CN123", booked_reply_at="2026-12-14T06:00:00+00:00")
    r = act(client, "o1", action="cancel", reason="Changed mind")
    assert r.status_code == 200
    o = get_order(db, "o1")
    assert o["stage"] == "cancelled" and o["pull_status"] == "to_pull" and o["booked_reply_at"] is None
    assert app_module.order_box(o) == "cancelled"
    assert act(client, "o1", action="pulled").status_code == 200
    o = get_order(db, "o1")
    assert o["pull_status"] == "pulled" and o["pulled_by"] == "Handler"
    assert act(client, "o1", action="pulled").status_code == 400


def test_cancel_before_booking_has_nothing_to_pull(client, db, clock):
    add_order(db, id="o1", stage="confirmed")
    act(client, "o1", action="cancel", reason="Changed mind")
    assert get_order(db, "o1").get("pull_status") is None


def test_cannot_cancel_delivered(client, db, clock):
    add_order(db, id="o1", stage="delivered")
    assert act(client, "o1", action="cancel", reason="x").status_code == 400


# ---------- customer replies ----------

def reply(db, body="Hello", mtype="text"):
    conv = db.tables["conversations"][0]
    return app_module.customer_reply_effects(conv, mtype, body)


def test_archived_order_comes_back_when_customer_replies(client, db, clock):
    add_order(db, id="o1", archived_at="2026-12-13T00:00:00+00:00", archived_by="Fresh start")
    assert reply(db, "I still want it") == "back_from_archive"
    o = get_order(db, "o1")
    assert o["archived_at"] is None and o["back_from_archive_at"]
    assert app_module.order_box(o) == "pending"


def test_reaction_does_not_bring_it_back(client, db, clock):
    add_order(db, id="o1", archived_at="2026-12-13T00:00:00+00:00")
    assert reply(db, "👍", "reaction") is None
    assert get_order(db, "o1")["archived_at"]


def test_no_response_cancellation_reopens_on_reply(client, db, clock):
    add_order(db, id="o1", stage="cancelled", cancel_reason=app_module.NO_RESPONSE_REASON, followup_state="no_response")
    assert reply(db) == "back_from_no_response"
    o = get_order(db, "o1")
    assert o["stage"] == "pending" and o["back_from_archive_at"]
    assert app_module.order_box(o) == "pending"


def test_customer_cancellation_stays_cancelled_on_reply(client, db, clock):
    add_order(db, id="o1", stage="cancelled", cancel_reason="Changed mind")
    assert reply(db) is None
    assert get_order(db, "o1")["stage"] == "cancelled"


def test_reply_soon_after_booking_flags_booked_replied(client, db, clock):
    add_order(db, id="o1", stage="shipped", stage_changed_at="2026-12-13T12:00:00+00:00")
    assert reply(db, "Please cancel my order") == "booked_reply"
    assert app_module.order_box(get_order(db, "o1")) == "pending"
    assert act(client, "o1", action="booked_reply_done").status_code == 200
    assert app_module.order_box(get_order(db, "o1")) is None


def test_ack_or_old_booking_is_ignored(client, db, clock):
    add_order(db, id="o1", stage="shipped", stage_changed_at="2026-12-13T12:00:00+00:00")
    assert reply(db, "ok thanks") is None
    get_order(db, "o1")["stage_changed_at"] = "2026-12-10T12:00:00+00:00"
    assert reply(db, "where is my parcel?") is None


def test_customer_confirm_on_archived_order_takes_it_out_of_archive(client, db, clock):
    add_order(db, id="o1", archived_at="2026-12-13T00:00:00+00:00")
    app_module.set_order_stage(get_order(db, "o1"), "confirmed", "Customer", via="button")
    o = get_order(db, "o1")
    assert o["archived_at"] is None and o["back_from_archive_at"] and app_module.order_box(o) == "pending"


def test_archive_and_move_back_by_hand(client, db, clock):
    add_order(db, id="o1")
    assert act(client, "o1", action="archive").status_code == 200
    assert app_module.order_box(get_order(db, "o1")) == "archive"
    assert act(client, "o1", action="unarchive").status_code == 200
    o = get_order(db, "o1")
    assert app_module.order_box(o) == "pending" and o["back_from_archive_at"]


def test_ready_order_cannot_be_archived(client, db, clock):
    add_order(db, id="o1", stage="confirmed", ready=True)
    assert act(client, "o1", action="archive").status_code == 400


# ---------- cleared from Pending ----------

def test_actions_that_leave_pending_are_logged_with_destination(client, db, shop, clock):
    add_order(db, id="o1")
    add_order(db, id="o2", order_number="#22002", stage="confirmed", conversation_id="conv-2", phone="923009999999")
    act(client, "o1", action="call", outcome="no_answer", messaged=True)
    act(client, "o2", action="mark_ready")
    to = sorted(a["meta"]["to"] for a in kinds(db, "cleared"))
    assert to == ["followups", "ready"]


def test_note_does_not_count_as_cleared(client, db, clock):
    add_order(db, id="o1")
    client.post("/notes", json={"order_id": "o1", "body": "x"}, headers=auth("agent-token"))
    act(client, "o1", action="important", value=True)
    assert kinds(db, "cleared") == []


def test_wrong_number_moves_to_followups_flagged(client, db, clock):
    add_order(db, id="o1")
    act(client, "o1", action="call", outcome="wrong_number")
    o = get_order(db, "o1")
    assert o["followup_state"] == "open" and "wrong_number" in o["flags"]


def test_address_log_keeps_old_and_new(client, db, shop, clock):
    add_order(db, id="o1", shipping_address={"address1": "House 1", "city": "Lahore"})
    act(client, "o1", action="edit_address", address1="House 9, Block C", city="Lahore")
    meta = kinds(db, "address")[-1]["meta"]
    assert meta["old"] == "House 1, Lahore" and meta["new"] == "House 9, Block C, Lahore"


# ---------- shifts ----------

def test_start_and_end_shift(client, db, clock):
    r = client.post("/shifts/start", headers=auth("agent-token"))
    assert r.status_code == 201
    again = client.post("/shifts/start", headers=auth("agent-token"))
    assert again.get_json()["already"] is True and len(db.tables["shifts"]) == 1
    r = client.post("/shifts/end", json={"summary": {"pending": 4, "followups_due": 3, "bad": "x"}},
                    headers=auth("agent-token"))
    assert r.status_code == 200
    shift = db.tables["shifts"][0]
    assert shift["ended_at"] and shift["summary"] == {"pending": 4, "followups_due": 3}
    assert client.post("/shifts/end", headers=auth("agent-token")).status_code == 400


def test_forgotten_shift_is_closed_at_last_action(client, db, clock):
    db.tables["shifts"] = [{"id": "s1", "staff_id": AGENT_ID, "staff_name": "Handler",
                            "started_at": "2026-12-13T06:00:00+00:00", "ended_at": None, "ended_auto": False}]
    db.tables["activity"] = [{"id": "a1", "actor_id": AGENT_ID, "kind": "call", "created_at": "2026-12-13T13:30:00+00:00"},
                             {"id": "a2", "actor_id": AGENT_ID, "kind": "call", "created_at": "2026-12-14T06:00:00+00:00"}]
    client.post("/shifts/start", headers=auth("agent-token"))
    old = next(s for s in db.tables["shifts"] if s["id"] == "s1")
    assert old["ended_at"] == "2026-12-13T13:30:00+00:00" and old["ended_auto"] is True
    assert len(db.tables["shifts"]) == 2
