"""The diagrams a user can open: the ones they own and the ones they have been
granted. One resource per table, so the account page, the settings stack and the
family switcher all read the same list rather than each growing an endpoint of
its own."""

import datetime
import json
import logging
import uuid

import redis
from flask import Response, abort, jsonify, request, stream_with_context

import btcopilot
from btcopilot import (
    attachments,
    auth,
    diagramjson,
    fdafter,
    profile,
    record,
    turnlog,
)
from btcopilot.routes import Access, access, bp, last_activity, opens, utc_iso
from btcopilot.routes.turns import HEARTBEAT_TICKS
from btcopilot.turnlog import TurnEventKind
from btcopilot.extensions import db
from btcopilot.models import Discussion
from btcopilot.models import Author, Diagram, User
from btcopilot.models.diagram import owner_row
from btcopilot.models.etc import AccessRight
from btcopilot.profile import FIRST_PERSON_ID
from btcopilot.review.models import Coding
from btcopilot.routes.users import require_admin

_log = logging.getLogger(__name__)

GRANTED = (btcopilot.ACCESS_READ_ONLY, btcopilot.ACCESS_READ_WRITE)
PERSONAL = "Your personal diagram cannot be deleted."
NOT_IN = "That person is not in this diagram."
# A form carrying a desktop file at its size limit, with room for its name.
FORM_BYTES = attachments.MAX_BYTES + 1024 * 1024


def readable(user) -> list[Diagram]:
    """Owned first, then granted, each once; never a scratch copy or one its
    owner deleted."""
    found = [d for d in user.diagrams if not d.scratch and d.deleted_at is None]
    seen = {d.id for d in found}
    granted = (
        Diagram.query.join(AccessRight, AccessRight.diagram_id == Diagram.id)
        .filter(
            AccessRight.user_id == user.id,
            AccessRight.right.in_(GRANTED),
            Diagram.deleted_at.is_(None),
        )
        # a scratch copy carries its owner's row and is never listed to anyone
        .filter(Diagram.scratch.is_(False))
        .all()
    )
    found += [d for d in granted if d.id not in seen]
    return found


def writable(user) -> list[Diagram]:
    """The diagrams the user may put the app on: owned, or granted read-write.
    A diagram shared read-only is readable but never lands here — the switcher
    and the writing routes both key off this same check."""
    return [d for d in readable(user) if d.check_write_access(user)]


def diagram_payload(diagram: Diagram, user, viewer=None) -> dict:
    """A diagram as the switcher and the settings list need it: what it is
    called, how much has been said on it, and when that last happened. With
    `viewer`, an admin looking at the user's list: whose diagram it is and
    what the viewer may do on it are said to the viewer."""
    viewer = viewer or user
    discussions = Discussion.query.filter_by(
        diagram_id=diagram.id, user_id=user.id
    ).filter(Discussion.coached).all()
    latest = max((last_activity(d) for d in discussions), default=None)
    saved = diagram.saved_at()
    when = max(filter(None, (latest, saved)), default=None)
    return {
        "id": diagram.id,
        "name": diagram.name,
        "session_count": len(discussions),
        "last_activity": utc_iso(when) if when else None,
        "free": diagram.id == user.free_diagram_id,
        "current": diagram.id == viewer.diagram_in_use(),
        "owned": diagram.user_id == viewer.id,
        "access": access(diagram, viewer),
        "owner": diagram.user.full_name().strip() or diagram.user.username,
        # the owner's first name, for the case report's header, never an email
        "owner_name": diagram.user.first_name or None,
        "owner_username": diagram.user.username,
        "person_id": profile.person_of(user, diagram),
        # whether the person the diagram is about is on it, so the page says
        # "you" to them or names them (FD-387)
        "addressed": profile.addressed(diagram, diagram.get_diagram_data()),
    }


def diagrams_payload(user, viewer=None) -> list[dict]:
    """Most recently active first, so the switcher opens on what you were
    last in. Only the diagrams the user may write to — this is the switcher's
    list, and a diagram shared read-only is never a place the app can be put.
    A coder's coding copy, and the ground truth diagram the coding meeting
    writes into, are internal and never listed (R-0951) [Oracle: R-0986]."""
    found = writable(user)
    ids = [d.id for d in found]
    coded = {
        id
        for (id,) in db.session.query(Coding.diagram_id).filter(
            Coding.diagram_id.in_(ids)
        )
    } | {
        id
        for (id,) in db.session.query(Diagram.ground_truth_diagram_id).filter(
            Diagram.ground_truth_diagram_id.in_(ids)
        )
    }
    payload = [diagram_payload(d, user, viewer) for d in found if d.id not in coded]
    return sorted(
        payload,
        key=lambda d: (d["last_activity"] or "", d["id"]),
        reverse=True,
    )


@bp.route("/diagrams")
def diagram_index():
    """`?user_id=` lists another person's diagrams, which only an admin may
    read; `current` still says which one the caller is on."""
    user = auth.current_user()
    asked = request.args.get("user_id", type=int)
    if asked is None or asked == user.id:
        return jsonify(diagrams_payload(user))
    require_admin()
    return jsonify(diagrams_payload(db.get_or_404(User, asked), user))


def _name(body: dict) -> str:
    name = (body.get("name") or "").strip()
    if not name:
        raise ValueError("A diagram needs a name")
    return name


@bp.route("/diagrams", methods=["POST"])
def diagram_create():
    """A new diagram, which anyone may make (FD-387): an empty one the app is
    put on straight away, so the title row names it before anything is said
    into it. `own_family` answers "Is this your own family?": yes, and the
    maker is the person the chat app makes first; no, and they are a human
    coach on it, the person it belongs to no one on it yet."""
    user = auth.current_user()
    if request.mimetype == "multipart/form-data":
        return _imported(user)
    body = request.get_json()
    name = _name(body)
    own = body.get("own_family")
    if not isinstance(own, bool):
        raise ValueError("Say whether this is your own family")
    made = Diagram(
        user_id=user.id,
        name=name,
        data=diagramjson.dumps({}),
        access_rights=[owner_row(user.id, FIRST_PERSON_ID if own else None)],
    )
    db.session.add(made)
    db.session.flush()
    user.current_diagram_id = made.id
    db.session.commit()
    return jsonify(diagram_payload(made, user)), 201


@bp.route("/diagrams/<int:diagram_id>", methods=["PATCH"])
def diagram_update(diagram_id: int):
    """The owner renames their diagram."""
    user = auth.current_user()
    found = db.get_or_404(Diagram, diagram_id)
    if found.user_id != user.id:
        abort(404)
    found.name = _name(request.get_json())
    db.session.commit()
    return jsonify(diagram_payload(found, user))


def _imported(user):
    """A new case from a Family Diagram desktop file, made here as the file
    stands, each object on its own, and opened; the answer carries what came
    across and each object skipped, the import's report, and the worker then
    mails its record [Oracle: R-0899, R-0902, R-0947]."""
    if request.content_length and request.content_length > FORM_BYTES:
        abort(413, description=attachments.TOO_BIG)
    name = _name(request.form)
    data = request.files["file"].read()
    if len(data) > attachments.MAX_BYTES:
        abort(413, description=attachments.TOO_BIG)
    fd = fdafter.scene(data)
    made, out, note = fdafter.made(user, name, fd)
    fdafter.mail(user, made, fd, out)
    imported = out.report() | {
        "note": note,
        "primary": out.primaries,
        "coding_cost": fdafter.coding_cost(user.id, made),
    }
    return jsonify(diagram_payload(made, user) | {"imported": imported}), 201


@bp.route("/diagrams/<int:diagram_id>", methods=["DELETE"])
def diagram_delete(diagram_id: int):
    """The owner deletes a diagram: it is hidden and nothing is removed, and
    anyone the app was on it goes back to their personal diagram. The personal
    diagram stays [Oracle: R-0904, R-0908]."""
    user = auth.current_user()
    found = db.session.get(Diagram, diagram_id)
    if found is None or found.user_id != user.id or found.deleted_at is not None:
        abort(404)
    if found.id == user.free_diagram_id:
        raise ValueError(PERSONAL)
    found.deleted_at = datetime.datetime.utcnow()
    User.query.filter_by(current_diagram_id=found.id).update(
        {"current_diagram_id": None}
    )
    db.session.commit()
    return "", 204


@bp.route("/diagrams/<int:diagram_id>/events")
def diagram_events(diagram_id: int):
    """Every write to the diagram as it lands, from any writer in any process,
    so the page never has to refresh [Oracle: R-0933]. The page says where it
    got to with Last-Event-ID and is given everything since, or told to read
    the diagram again when the log no longer holds that place."""
    found = db.session.get(Diagram, diagram_id)
    if found is None or not opens(found, auth.current_user()):
        abort(404)
    log = turnlog.diagram_log(diagram_id)
    last = request.headers.get("Last-Event-ID") or ""

    def stream():
        # A broken Redis link ends the response; the page reconnects with its
        # Last-Event-ID and is given what it missed.
        try:
            yield from told()
        except (redis.ConnectionError, redis.TimeoutError):
            _log.warning("diagram %s stream lost Redis", diagram_id, exc_info=True)

    def told():
        # Listening starts before the replay so a write landing between the
        # two is not lost; anything already replayed is skipped by sequence.
        following = turnlog.subscribe(log)
        if not turnlog.length(log):
            # an empty or lapsed log is started, so the place given below is
            # one a reconnect can replay from, never a reload again
            turnlog.publish(diagram_id, {"type": TurnEventKind.Ready.value})
        epoch, count = turnlog.epoch(log), turnlog.length(log)
        sent = count
        was, _, seq = last.partition("-")
        if last and was == epoch and seq.isdigit() and int(seq) <= count:
            sent = int(seq)
            for at, event in turnlog.read_from(log, sent):
                sent = at
                yield _frame(f"{epoch}-{at}", event)
        elif last:
            yield _frame(f"{epoch}-{count}", {"type": TurnEventKind.Reload.value})
        else:
            yield _frame(f"{epoch}-{count}", {"type": TurnEventKind.Ready.value})
        quiet = 0
        for carried in following:
            if carried is None:
                quiet += 1
                if quiet >= HEARTBEAT_TICKS:
                    quiet = 0
                    yield ": still here\n\n"
                continue
            quiet = 0
            at, event = carried
            if at <= sent:
                # the log lapsed and began again; its first writes are new
                if turnlog.epoch(log) == epoch:
                    continue
                epoch = turnlog.epoch(log)
            sent = at
            yield _frame(f"{epoch}-{at}", event)

    response = Response(stream_with_context(stream()), mimetype="text/event-stream")
    response.headers["Cache-Control"] = "no-cache"
    response.headers["X-Accel-Buffering"] = "no"
    return response


def _frame(event_id: str, event: dict) -> str:
    return f"id: {event_id}\ndata: {json.dumps(event)}\n\n"


@bp.route("/diagrams/<int:diagram_id>/access", methods=["PATCH"])
def diagram_access_update(diagram_id: int):
    """Who the signed-in user is on a diagram, on their own access row: a
    person in it, or no one. A person named is also marked the one the
    diagram is about. Only someone who can edit the diagram may; the owner's
    row is made when it has none."""
    user = auth.current_user()
    found = db.session.get(Diagram, diagram_id)
    if found is None or found.deleted_at is not None:
        abort(404)
    if not found.check_write_access(user):
        abort(404)
    row = found.access_right(user)
    person_id = request.get_json()["person_id"]
    if person_id is not None and not any(
        p.get("id") == person_id for p in found.get_diagram_data().people
    ):
        raise ValueError(NOT_IN)
    turn_id = uuid.uuid4().hex
    if person_id is not None:
        # the person they are is the one the diagram is about
        record.apply(
            found.id,
            record.made_primary(found.get_diagram_data(), person_id),
            author=Author.User,
            turn_id=turn_id,
            user_id=user.id,
        )
    if row is None:
        found.access_rights.append(owner_row(user.id, person_id))
    else:
        row.person_id = person_id
    db.session.commit()
    # who is on the case decides how its periods are written [Oracle: R-0935]
    fdafter.regroup(found.id, turn_id, user.id)
    return jsonify(diagram_payload(found, user))


@bp.route("/diagrams/<int:diagram_id>/select", methods=["POST"])
def diagram_select(diagram_id: int):
    """Put the app on one of the user's writable diagrams, or, for an admin,
    on anyone's to look at: no access right is written for that, and every
    write on it is refused. This never writes free_diagram_id: which diagram
    is free of charge is a billing fact, not a record of where the reader is."""
    user = auth.current_user()
    found = db.get_or_404(Diagram, diagram_id)
    if found not in writable(user) and access(found, user) is not Access.AdminView:
        abort(404)
    user.current_diagram_id = diagram_id
    db.session.commit()
    return jsonify(diagram_payload(found, user))
