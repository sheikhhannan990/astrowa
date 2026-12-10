"""Every call result is written into the order's notes."""
from conftest import add_order, auth


def call(client, oid, **body):
    return client.post(f"/orders/{oid}/action", json={"action": "call", **body}, headers=auth("agent-token"))


def notes(db, oid):
    return [n["body"] for n in db.tables["notes"] if n.get("order_id") == oid]


def test_didnt_pick_up_adds_note_with_next_try(client, db, shop):
    add_order(db, id="o1")
    assert call(client, "o1", outcome="no_answer").status_code == 200
    (body,) = notes(db, "o1")
    assert body.startswith("📵 No answer (Day 1, 1st call)") and "added to follow-ups" in body
    assert db.tables["notes"][0]["author_name"]


def test_second_miss_adds_second_note(client, db, shop):
    add_order(db, id="o1")
    call(client, "o1", outcome="no_answer")
    call(client, "o1", outcome="busy")
    assert len(notes(db, "o1")) == 2 and "Day 1, 2nd call" in notes(db, "o1")[1]


def test_typed_note_goes_under_the_call_line_once(client, db, shop):
    add_order(db, id="o1")
    call(client, "o1", outcome="no_answer", note="Phone switched off")
    (body,) = notes(db, "o1")
    assert body.splitlines()[1] == "Phone switched off"
    assert len(db.tables["notes"]) == 1


def test_confirmed_and_wrong_number_also_noted(client, db, shop):
    add_order(db, id="o1")
    add_order(db, id="o2", order_number="#1002", conversation_id=None)
    call(client, "o1", outcome="confirmed")
    call(client, "o2", outcome="wrong_number")
    assert "Confirmed on call" in notes(db, "o1")[0]
    assert "Wrong number" in notes(db, "o2")[0]
