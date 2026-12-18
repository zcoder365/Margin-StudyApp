"""
events api: one-off calendar events (meetings, appointments, social plans).

firestore (under users/{uid}):
  events/{id}   title, date (YYYY-MM-DD), startTime/endTime (HH:MM, both null = all day),
                category, courseId (optional), notes, createdAt, updatedAt

timed events reduce free study time on their date — see routes/planning.load_inputs.
recurring commitments stay in schedule/weekly (the existing /api/schedule endpoints).
"""

from datetime import date

from flask import Blueprint, request, jsonify, g
from firebase_admin import firestore

from core import user_doc, require_auth, bad_request, stream_dicts, to_jsonable
from services import events as ev

bp = Blueprint("events", __name__)

MAX_EVENTS_RETURNED = 2000


def _events(uid):
    return user_doc(uid).collection("events")


def _check_course(uid, course_id):
    if course_id and not user_doc(uid).collection("courses").document(course_id).get().exists:
        return "course not found"
    return None


def _out(data, event_id):
    data = {k: v for k, v in data.items() if k in ev.FIELDS}
    data["id"] = event_id
    data["allDay"] = not data.get("startTime")
    return to_jsonable(data)


@bp.route("/api/events", methods=["GET"])
@require_auth
def list_events():
    """events, optionally limited to an inclusive date range (?from=YYYY-MM-DD&to=YYYY-MM-DD)."""
    bounds = {}
    for key in ("from", "to"):
        raw = request.args.get(key)
        if raw:
            try:
                bounds[key] = date.fromisoformat(raw).isoformat()
            except ValueError:
                return bad_request(f"{key} must be YYYY-MM-DD")
    rows = stream_dicts(_events(g.user_id))
    rows = [r for r in rows
            if (not bounds.get("from") or r.get("date", "") >= bounds["from"])
            and (not bounds.get("to") or r.get("date", "") <= bounds["to"])]
    rows.sort(key=lambda r: (r.get("date", ""), r.get("startTime") or ""))
    return jsonify({"events": [_out(r, r["id"]) for r in rows[:MAX_EVENTS_RETURNED]]})


@bp.route("/api/events", methods=["POST"])
@require_auth
def create_event():
    clean, errors = ev.validate_event(request.get_json(silent=True))
    if errors:
        return bad_request("; ".join(errors))
    err = _check_course(g.user_id, clean.get("courseId"))
    if err:
        return bad_request(err, 404)
    ref = _events(g.user_id).document()
    ref.set({**clean, "createdAt": firestore.SERVER_TIMESTAMP, "updatedAt": firestore.SERVER_TIMESTAMP})
    return jsonify(_out(clean, ref.id)), 201


@bp.route("/api/events/<event_id>", methods=["PATCH"])
@require_auth
def update_event(event_id):
    ref = _events(g.user_id).document(event_id)
    snap = ref.get()
    if not snap.exists:
        return bad_request("event not found", 404)
    current = snap.to_dict() or {}
    clean, errors = ev.validate_event(request.get_json(silent=True), partial=True, existing=current)
    if errors:
        return bad_request("; ".join(errors))
    if not clean:
        return bad_request("no valid fields to update")
    if "courseId" in clean:
        err = _check_course(g.user_id, clean["courseId"])
        if err:
            return bad_request(err, 404)
    ref.update({**clean, "updatedAt": firestore.SERVER_TIMESTAMP})
    return jsonify(_out({**current, **clean}, event_id))


@bp.route("/api/events/<event_id>", methods=["DELETE"])
@require_auth
def delete_event(event_id):
    ref = _events(g.user_id).document(event_id)
    if not ref.get().exists:
        return bad_request("event not found", 404)
    ref.delete()
    return jsonify({"deleted": event_id})
