"""Sessions are Discussions, and each is one sitting of the family's thread.
The page reads the thread across them from /statements and posts to /chat,
which puts the words in the sitting they belong to."""

from flask import abort, jsonify, request
from sqlalchemy import func, tuple_

import btcopilot
from btcopilot import auth
from btcopilot.routes import (
    asked_diagram,
    bp,
    chatter,
    current_session,
    owned_session,
    require_write_access,
    writable_diagram,
)
from btcopilot.extensions import db
from btcopilot.licence import require_professional
from btcopilot.models import (
    Diagram,
    Discussion,
    DiscussionKind,
    ShadowTurn,
    SpeakerType,
    Statement,
    StatementKind,
)
from btcopilot.discussions import (
    chats,
    create_discussion,
    listed,
    real_sessions,
    session_payload,
    sync_chat_speakers,
    utc_iso,
)
from btcopilot import (
    attachments,
    chips,
    clock,
    speakers,
    toolnames,
    unsent,
    transcription,
    turns,
    turnstore,
)
from btcopilot.toolbox import excerpt, said_in, said_with
from btcopilot.turnlog import TurnEventKind

THREAD_PAGE = 50
# About two lines of a session's row, so the words a search found stay in sight.
MATCH_CUT = 90
# A form carrying a file at its size limit, with room for the words beside it.
FORM_BYTES = attachments.MAX_BYTES + 1024 * 1024


def statements_payload(statements: list[Statement], user) -> list[dict]:
    """Each message with the tool calls of its turn: a coach reply carries the
    calls that led to it, and the words of a turn that never answered carry the
    calls it made before it failed, marked unfinished with why it stopped. A
    coach reply also says how many shadow replies its turn has, and the words
    of a turn the person stopped say so (R-0636). A message that carried a
    recording names the recording's session (R-1017)."""
    turn_ids = {s.turn_id for s in statements if s.turn_id}
    kept = turnstore.kept(turn_ids)
    # a turn whose worker died kept nothing; ended here, it can be tried again
    ended = [turns.interrupted(t, turns.LAPSED) for t in turn_ids - kept.keys()]
    if any(ended):
        kept = turnstore.kept(turn_ids)
    shadowed = dict(
        db.session.query(ShadowTurn.turn_id, func.count())
        .filter(ShadowTurn.turn_id.in_(turn_ids))
        .group_by(ShadowTurn.turn_id)
    )
    recorded = dict(
        db.session.query(Discussion.sent_in_statement_id, Discussion.id).filter(
            Discussion.sent_in_statement_id.in_([s.id for s in statements])
        )
    )
    out = []
    for s in statements:
        coach = s.speaker_id == s.discussion.chat_ai_speaker_id
        events = kept.get(s.turn_id, []) if s.turn_id else []
        unfinished = not coach and turnstore.failed(events)
        stopped = next(
            (
                e
                for e in events
                if not coach
                and e["type"] == TurnEventKind.Done.value
                and e.get("stopped")
            ),
            None,
        )
        out.append(
            {
                "stopped": stopped is not None,
                "conflict": stopped.get("conflict") if stopped else None,
                "id": s.id,
                "session_id": s.discussion_id,
                "role": "coach" if coach else "user",
                "text": s.text,
                "attachment_name": s.attachment_name,
                "attachment_text": s.attachment_text,
                "kind": (s.kind or StatementKind.Turn).value,
                "cluster_id": s.cluster_id,
                "case": s.told_case,
                "digest": s.digest,
                "turn_id": s.turn_id,
                "recording_session_id": recorded.get(s.id),
                "feedback": shadowed.get(s.turn_id, 0) if coach else 0,
                "tools": (
                    [
                        {
                            "name": e["name"],
                            "args": e["args"],
                            "names": toolnames.drawn(e),
                            "refusal": e.get("refusal"),
                        }
                        for e in events
                        if e["type"] == TurnEventKind.ToolCall.value
                        and toolnames.shown(e, user)
                    ]
                    if coach or unfinished
                    else []
                ),
                "unfinished": unfinished,
                "failure": (
                    next(
                        e["message"]
                        for e in reversed(events)
                        if e["type"] == TurnEventKind.Failed.value
                    )
                    if unfinished
                    else None
                ),
            }
        )
    return out


def thread(user, dia: Diagram | None, before: int | None = None) -> list[dict]:
    """The words of every sitting on one family, as one thread:
    sittings in the order they started, THREAD_PAGE statements at a time back
    from the statement `before`. A sitting's first words carry the sitting —
    its id, when it started, and when the one before it started — which is
    where the page draws the line between one sitting and the next."""
    at = func.min(Statement.created_at)
    start = (
        db.session.query(
            Statement.discussion_id,
            at.label("at"),
            func.min(Statement.id).label("first"),
            func.lag(at, type_=Statement.created_at.type)
            .over(order_by=(at, Statement.discussion_id))
            .label("previous"),
        )
        .filter(
            Statement.discussion_id.in_(
                chats(chatter(user, dia), dia.id if dia else None).with_entities(
                    Discussion.id
                )
            )
        )
        .group_by(Statement.discussion_id)
        .subquery()
    )
    key = (start.c.at, Statement.discussion_id, Statement.id)
    found = Statement.query.join(start, start.c.discussion_id == Statement.discussion_id)
    if before is not None:
        edge = found.filter(Statement.id == before).with_entities(*key).one_or_none()
        if edge is None:
            abort(404)
        found = found.filter(tuple_(*key) < tuple_(*edge))
    rows = (
        found.add_columns(start.c.at, start.c.first, start.c.previous)
        .order_by(*(k.desc() for k in key))
        .limit(THREAD_PAGE)
        .all()[::-1]
    )
    out = statements_payload([s for s, *_ in rows], user)
    for said, (s, at, first, previous) in zip(out, rows):
        said["sitting"] = (
            {
                "id": s.discussion_id,
                "started": utc_iso(at),
                "previous_started": utc_iso(previous) if previous else None,
            }
            if s.id == first
            else None
        )
    return out


def _start(
    discussion: Discussion,
    statement: str,
    zone: str | None,
    attached: attachments.File | transcription.Recording | None,
    turn_id: str | None,
):
    """The words are stored and the turn is handed to the worker, which answers
    at its own pace. The page follows it on /turns/<id>/events; nothing waits
    here, because a turn takes longer than a request may. A recording is
    written out as text first, and from there is a text file (R-1011). A try
    again of a recording already stored is not read again: AssemblyAI's copy
    went when it was stored, and the stored words are handed back (R-0182)."""
    require_write_access(discussion.diagram)
    heard = attached if isinstance(attached, transcription.Recording) else None
    sync_chat_speakers(discussion)
    if zone and discussion.user.timezone != zone:
        discussion.user.timezone = zone
    db.session.commit()
    if heard:
        heard.hold()
        if turn_id and turns.sent(discussion, turn_id):
            heard = attached = None
        else:
            attached = heard.read(discussion.diagram, auth.current_user().id)
    try:
        started = turns.start(discussion, statement, zone, attached, turn_id)
    except (turns.Busy, turns.Unfinished) as refused:
        abort(409, description=str(refused))
    if heard:
        heard.done(discussion.diagram_id, started["turn_id"])
        unsent.cleared(heard.row, started["turn_id"])
    return jsonify(started), 202


def _statement_text() -> tuple[
    str, str | None, attachments.File | transcription.Recording | None, str | None
]:
    """The words, the browser's IANA time zone sent beside them, so the
    coach's day is the person's; a zone the server does not know is left out
    and the day is UTC's [Oracle: R-0760]. As a multipart form the words may
    carry one file, checked here before anything is stored or spent
    [Oracle: R-0830], or one recording, by its transcript (R-1016). The turn
    id is the one the page made for these words, the same on every try again
    of them [Oracle: R-0182]."""
    kind = request.headers.get("Content-Type", "")
    if kind == "application/json":
        body, attached = request.json, None
    elif kind.startswith("multipart/form-data"):
        if request.content_length and request.content_length > FORM_BYTES:
            abort(413, description=attachments.TOO_BIG)
        body = request.form
        file = request.files.get("file")
        if file:
            attached = attachments.File(file.filename, file.read())
        elif "recording" in body:
            attached = transcription.Recording(body)
        else:
            attached = None
    else:
        abort(
            415,
            description="Only 'Content-Type: application/json' or "
            "'multipart/form-data' is supported",
        )
    return (
        body["statement"],
        clock.zone(body.get("time_zone")),
        attached,
        body.get("turn_id"),
    )


@bp.route("/chat", methods=["POST"])
def chat():
    return _start(current_session(auth.current_user(), create=True), *_statement_text())


@bp.route("/statements")
def statement_index():
    """The thread, a page at a time: `?before=<statement id>` reads the page
    of words just older than that one."""
    return jsonify(
        thread(
            auth.current_user(), asked_diagram(), request.args.get("before", type=int)
        )
    )


@bp.route("/sessions")
def session_index():
    """`?diagram_id=` names the diagram whose sessions are listed, which the
    page always does. An admin viewing another person's diagram reads that
    person's sessions on it. A diagram the user cannot open is a 404, never a
    403. `?all=true` is
    Patrick's: every session on every family, whoever had it, each with its
    family's name, which is what the meeting page puts one on the agenda from.
    `?words=` keeps the sessions where something said carries every word, the
    coach's own search, each with the newest line that does as `match`, in the
    words a reader sees."""
    user = auth.current_user()
    every = request.args.get("all") == "true"
    if every and not user.has_role(btcopilot.ROLE_ADMIN):
        abort(403)
    if every:
        found = real_sessions()
    else:
        dia = asked_diagram()
        found = chats(chatter(user, dia), dia.id if dia else None)
    terms = request.args.get("words", "").split()
    lines = {}
    if terms:
        ids = Discussion.id.in_(found.with_entities(Discussion.id))
        for s in said_with(said_in(ids), terms):
            lines.setdefault(
                s.discussion_id, excerpt(chips.plain(s.text), terms, MATCH_CUT)
            )
        found = found.filter(Discussion.id.in_(list(lines)))
    families = (
        dict(found.with_entities(Discussion.id, Diagram.name))
        if every
        else {}
    )
    return jsonify(
        [
            one
            | ({"family": families[one["id"]]} if every else {})
            | ({"match": lines[one["id"]]} if terms else {})
            for one in listed(found)
        ]
    )


@bp.route("/sessions", methods=["POST"])
def session_create():
    """A new session belongs to the diagram the app is on, not to whichever one
    happens to be free. A note is a session of its own, which only a
    professional starts (R-0281); a recording is no session of its own, it
    goes with a message, as a file does (R-1016)."""
    body = request.get_json(silent=True) or {}
    unknown = set(body) - {"kind"}
    if unknown:
        raise ValueError(f"Unknown session field(s): {', '.join(sorted(unknown))}")
    kind = DiscussionKind(body.get("kind", DiscussionKind.Chat))
    if kind is DiscussionKind.Recording:
        raise ValueError("A recording is created from its transcript")
    if kind is DiscussionKind.Note:
        require_professional()
    made = create_discussion({}, writable_diagram())
    made.kind = kind
    db.session.commit()
    return jsonify(session_payload(made)), 201


def recording_session(session_id: int) -> Discussion | None:
    """A recording's session, read by whoever may read the message it was
    sent in (R-1017); None for any other session."""
    found = db.session.get(Discussion, session_id)
    if found is None or found.sent_in is None:
        return None
    owned_session(found.sent_in.discussion_id)
    return found


def lines_payload(discussion: Discussion) -> dict:
    payload = session_payload(discussion)
    payload["statements"] = statements_payload(
        discussion.statements, auth.current_user()
    )
    return payload


def recording_payload(discussion: Discussion) -> dict:
    """The recording's session, each line with its speaker, and the people
    the page must ask a name for (R-1017, R-1030, R-1035)."""
    payload = lines_payload(discussion)
    payload["unnamed_person_ids"] = speakers.unnamed(
        discussion.diagram.get_diagram_data()
    )
    for line, s in zip(payload["statements"], discussion.statements):
        line["speaker_id"] = s.speaker_id
        line["speaker_person_id"] = s.speaker.person_id
        line["speaker_name"] = s.speaker.name
        line["speaker_type"] = SpeakerType(s.speaker.type).value
    return payload


@bp.route("/sessions/<int:session_id>")
def session_get(session_id: int):
    recording = recording_session(session_id)
    if recording:
        return jsonify(recording_payload(recording))
    return jsonify(lines_payload(owned_session(session_id)))


@bp.route("/sessions/<int:session_id>", methods=["PATCH"])
def session_update(session_id: int):
    """A chat session takes a new title; a recording's session takes who its
    speakers are, and keeps its title (R-1017, R-1030)."""
    body = request.get_json()
    recording = recording_session(session_id)
    if recording:
        if "title" in body:
            abort(404)
        unknown = set(body) - {"speakers"}
        if unknown:
            raise ValueError(f"Unknown session field(s): {', '.join(sorted(unknown))}")
        diagram = require_write_access(recording.diagram)
        transcription.respoken(
            recording, body["speakers"], diagram.get_diagram_data().people
        )
        db.session.commit()
        return jsonify(recording_payload(recording))
    discussion = owned_session(session_id)
    require_write_access(discussion.diagram)
    unknown = set(body) - {"title"}
    if unknown:
        raise ValueError(f"Unknown session field(s): {', '.join(sorted(unknown))}")
    title = body["title"].strip()
    if not title:
        raise ValueError("A session title cannot be empty")
    discussion.title = title
    discussion.title_set_by_user = True
    db.session.commit()
    return jsonify(session_payload(discussion))


@bp.route("/sessions/<int:session_id>", methods=["DELETE"])
def session_delete(session_id: int):
    """A session goes; the record it coded stays. What the coach wrote into the
    diagram is the record's, not the conversation's."""
    discussion = owned_session(session_id)
    require_write_access(discussion.diagram)
    discussion.chat_user_speaker_id = None
    discussion.chat_ai_speaker_id = None
    db.session.flush()
    db.session.delete(discussion)
    db.session.commit()
    return "", 204


@bp.route("/sessions/<int:session_id>/statements", methods=["POST"])
def add_statement(session_id: int):
    return _start(owned_session(session_id), *_statement_text())
