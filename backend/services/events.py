"""
one-off calendar events — pure validation and conversion, no firestore.

an event is something happening on a specific date (a meeting, appointment,
exam sitting, social plan). it differs from the weekly schedule, which holds
recurring commitments ("every monday 09:00–11:00").

  timed event    startTime + endTime set → occupies that time, so the workload
                 forecast treats it as busy (less free study time that day)
  all-day event  no times → shown on the calendar, but doesn't reduce free
                 time (use availability blackouts for days you can't study)
"""

from datetime import date

from services.workload import parse_hhmm

CATEGORIES = ("class", "work", "personal", "social", "appointment", "other")
DEFAULT_CATEGORY = "personal"
TITLE_MAX = 120
NOTES_MAX = 500
FIELDS = ("title", "date", "startTime", "endTime", "category", "courseId", "notes")


def validate_event(body, partial=False, existing=None):
    """
    validate an event payload; returns (clean, errors).

    with partial=True only the fields present are checked, but the time pair is
    validated against `existing` so a PATCH can't leave an end before its start.
    """
    body = body if isinstance(body, dict) else {}
    clean, errors = {}, []

    if "title" in body or not partial:
        title = body.get("title")
        title = title.strip() if isinstance(title, str) else ""
        if not title:
            errors.append("title is required")
        elif len(title) > TITLE_MAX:
            errors.append(f"title must be at most {TITLE_MAX} characters")
        else:
            clean["title"] = title

    if "date" in body or not partial:
        try:
            clean["date"] = date.fromisoformat(str(body.get("date"))).isoformat()
        except ValueError:
            errors.append("date must be YYYY-MM-DD")

    if "startTime" in body or "endTime" in body or not partial:
        merged = {**(existing or {}), **{k: body[k] for k in ("startTime", "endTime") if k in body}}
        start, end = merged.get("startTime") or None, merged.get("endTime") or None
        if (start is None) != (end is None):
            errors.append("give both a start and an end time, or neither for an all-day event")
        elif start is not None:
            s, e = parse_hhmm(start), parse_hhmm(end)
            if s is None or e is None:
                errors.append("times must be HH:MM")
            elif e <= s:
                errors.append("the event must end after it starts")
            else:
                clean["startTime"], clean["endTime"] = f"{s // 60:02d}:{s % 60:02d}", f"{e // 60:02d}:{e % 60:02d}"
        else:
            clean["startTime"], clean["endTime"] = None, None

    if "category" in body or not partial:
        cat = body.get("category") or DEFAULT_CATEGORY
        if cat not in CATEGORIES:
            errors.append(f"category must be one of: {', '.join(CATEGORIES)}")
        else:
            clean["category"] = cat

    if "courseId" in body or not partial:
        cid = body.get("courseId") or None
        if cid is not None and not isinstance(cid, str):
            errors.append("courseId must be a string")
        else:
            clean["courseId"] = cid

    if "notes" in body or not partial:
        notes = body.get("notes") or ""
        if not isinstance(notes, str):
            errors.append("notes must be text")
        elif len(notes) > NOTES_MAX:
            errors.append(f"notes must be at most {NOTES_MAX} characters")
        else:
            clean["notes"] = notes.strip()

    return clean, errors


def busy_blocks_from_events(events):
    """timed events as dated busy blocks for services.workload (all-day events are skipped)."""
    out = []
    for ev in events or []:
        if ev.get("date") and ev.get("startTime") and ev.get("endTime"):
            out.append({"date": ev["date"], "startTime": ev["startTime"], "endTime": ev["endTime"],
                        "label": ev.get("title", "")})
    return out
