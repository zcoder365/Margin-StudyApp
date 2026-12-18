"""calendar-first phase 2: one-off events and their effect on free study time."""

from datetime import date, timedelta

from services import events as ev
from services import workload as wl

TODAY = date.today()
AV = dict(wl.DEFAULT_AVAILABILITY)  # 09:00–22:00, 240 min/day


def iso(n):
    return (TODAY + timedelta(days=n)).isoformat()


# -----------------------------------------------------------------------------
# validation (pure)
# -----------------------------------------------------------------------------
def test_validate_timed_and_all_day_events():
    clean, errors = ev.validate_event({"title": " Dentist ", "date": "2026-12-21", "startTime": "9:30", "endTime": "10:15"})
    assert errors == []
    assert clean["title"] == "Dentist" and clean["startTime"] == "09:30" and clean["endTime"] == "10:15"
    assert clean["category"] == "personal" and clean["courseId"] is None

    clean, errors = ev.validate_event({"title": "Reading week", "date": "2026-12-21"})
    assert errors == [] and clean["startTime"] is None and clean["endTime"] is None


def test_validate_rejects_bad_input():
    _, errors = ev.validate_event({"title": "", "date": "21/12/2026"})
    assert "title is required" in errors and "date must be YYYY-MM-DD" in errors
    _, errors = ev.validate_event({"title": "x", "date": "2026-12-21", "startTime": "10:00"})
    assert any("both a start and an end" in e for e in errors)
    _, errors = ev.validate_event({"title": "x", "date": "2026-12-21", "startTime": "11:00", "endTime": "10:00"})
    assert "the event must end after it starts" in errors
    _, errors = ev.validate_event({"title": "x", "date": "2026-12-21", "category": "purple"})
    assert any("category must be one of" in e for e in errors)


def test_partial_update_checks_times_against_existing():
    existing = {"startTime": "10:00", "endTime": "11:00"}
    _, errors = ev.validate_event({"endTime": "09:00"}, partial=True, existing=existing)
    assert "the event must end after it starts" in errors
    clean, errors = ev.validate_event({"endTime": "12:00"}, partial=True, existing=existing)
    assert errors == [] and clean == {"startTime": "10:00", "endTime": "12:00"}
    clean, errors = ev.validate_event({"notes": "bring ID"}, partial=True, existing=existing)
    assert errors == [] and clean == {"notes": "bring ID"}


# -----------------------------------------------------------------------------
# workload integration (pure)
# -----------------------------------------------------------------------------
def test_dated_busy_blocks_only_affect_their_day():
    mon = date(2026, 10, 12)
    blocks = ev.busy_blocks_from_events([
        {"title": "Conference", "date": "2026-10-12", "startTime": "09:00", "endTime": "20:00"},
        {"title": "Holiday", "date": "2026-10-13"},  # all day → not busy
    ])
    assert len(blocks) == 1
    assert wl.free_minutes(mon, AV, blocks) == 120               # 20:00–22:00
    assert wl.free_minutes(mon + timedelta(days=7), AV, blocks) == 240  # same weekday next week: untouched
    assert wl.free_minutes(mon + timedelta(days=1), AV, blocks) == 240  # all-day event doesn't block


def test_events_merge_with_weekly_commitments():
    mon = date(2026, 10, 12)
    weekly = [{"day": 0, "startTime": "09:00", "endTime": "15:00"}]
    dated = ev.busy_blocks_from_events([{"title": "Shift", "date": "2026-10-12", "startTime": "14:00", "endTime": "20:30"}])
    assert wl.free_minutes(mon, AV, weekly + dated) == 90  # overlap merged; 20:30–22:00 free


# -----------------------------------------------------------------------------
# api
# -----------------------------------------------------------------------------
def test_event_crud(client):
    r = client.post("/events", json={"title": "Advisor meeting", "date": iso(2), "startTime": "14:00", "endTime": "15:00",
                                     "category": "appointment"})
    assert r.status_code == 201, r.get_json()
    created = r.get_json()
    assert created["allDay"] is False and created["category"] == "appointment"

    client.post("/events", json={"title": "Concert", "date": iso(9)})
    listed = client.get("/events").get_json()["events"]
    assert [e["title"] for e in listed] == ["Advisor meeting", "Concert"]
    ranged = client.get(f"/events?from={iso(0)}&to={iso(5)}").get_json()["events"]
    assert [e["title"] for e in ranged] == ["Advisor meeting"]

    r = client.patch(f"/events/{created['id']}", json={"endTime": "16:30", "notes": "room 204"})
    assert r.status_code == 200 and r.get_json()["endTime"] == "16:30" and r.get_json()["notes"] == "room 204"
    r = client.patch(f"/events/{created['id']}", json={"startTime": None, "endTime": None})
    assert r.get_json()["allDay"] is True

    assert client.delete(f"/events/{created['id']}").status_code == 200
    assert [e["title"] for e in client.get("/events").get_json()["events"]] == ["Concert"]


def test_event_api_validation(client):
    assert client.post("/events", json={"title": "x", "date": iso(1), "startTime": "12:00", "endTime": "11:00"}).status_code == 400
    assert client.post("/events", json={"title": "x", "date": iso(1), "courseId": "nope"}).status_code == 404
    assert client.get("/events?from=yesterday").status_code == 400
    assert client.patch("/events/missing", json={"title": "y"}).status_code == 404
    assert client.delete("/events/missing").status_code == 404


def test_events_are_private_to_each_user(client, other_client):
    created = client.post("/events", json={"title": "Private", "date": iso(1)}).get_json()
    assert other_client.get("/events").get_json()["events"] == []
    assert other_client.patch(f"/events/{created['id']}", json={"title": "hacked"}).status_code == 404
    assert other_client.delete(f"/events/{created['id']}").status_code == 404


def test_timed_event_reduces_forecast_free_time(client):
    course = client.post("/courses", json={"name": "COMP 330", "color": "#0a0"}).get_json()
    client.post("/projects", json={"courseId": course["id"], "title": "PS6", "dueDate": iso(6)})
    day = iso(3)

    def free_on(d):
        f = client.get(f"/planning/forecast?today={TODAY.isoformat()}").get_json()
        return next(x for x in f["days"] if x["date"] == d)["freeMinutes"]

    assert free_on(day) == 240
    client.post("/events", json={"title": "Field trip", "date": day, "startTime": "09:00", "endTime": "20:00"})
    assert free_on(day) == 120
    client.post("/events", json={"title": "Birthday", "date": day})  # all-day: no change
    assert free_on(day) == 120
