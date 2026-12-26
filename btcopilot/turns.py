"""A coach turn runs in the worker, not in the request.

Five tool rounds and a naming call take longer than a request may sit open, so
the route stores the user's words, hands the turn to the worker and answers at
once. Everything the turn does goes into the turn's log as it happens, and the
page follows that log. A page that reloads reads the log from the start.
"""

import logging
import re
import uuid

import btcopilot
from btcopilot import attachments, extensions, transcription
from btcopilot.extensions import db
from btcopilot import chips, coverage, observer, record, shadow, turnlog, turnstore
from btcopilot.admin import setting
from btcopilot.admin.setting import SettingKey
from btcopilot.coachmodel import Refusal, model_for
from btcopilot.coachturn import CoachTurn, Stopped, record_of
from btcopilot.discussions import session_payload
from btcopilot.models import (
    Author,
    Change,
    Discussion,
    Observation,
    ObservationKind,
    Purpose,
    Statement,
    StatementKind,
)
from btcopilot.models.preferences import PrefKey
from btcopilot.turnlog import TurnEventKind

_log = logging.getLogger(__name__)

TASK = "coach_turn"

BUSY = "the coach is still answering the last message"
BROKE = "The coach did not finish that turn."
INTERRUPTED = "The coach was interrupted before it finished that turn."
# Why a turn whose worker is gone was ended, kept for the tuning queue: found
# by a worker as it started, or by a page or a thread read once the hold ran out.
RESTARTED = "worker restarted"
LAPSED = "hold ran out"
# What a turn's log carries that its kept events never do: the record's edits
# are in the change log and the words are not kept.
UNKEPT = (
    TurnEventKind.RecordPatch.value,
    TurnEventKind.Text.value,
    TurnEventKind.TextReset.value,
)
# what a turn id looks like, made by the server or by the page that sends
TURN_ID = re.compile(r"[0-9a-f]{32}")
REFUSED = (
    "I can't take that one up here. Say it another way, or tell me what "
    "happened next."
)


class Unfinished(Exception):
    """Only the last message of a session, left unanswered by a turn that
    failed, can be picked up again."""


class Busy(Exception):
    """A second message while the coach is still on the last one. Two turns on
    one session would write over each other's record."""


class Taken(ValueError):
    """A turn id another session already holds."""


class Idle(Exception):
    """A stop for a turn that is not running."""


def start(
    discussion: Discussion,
    statement: str,
    zone: str | None = None,
    attached: attachments.File | attachments.Written | None = None,
    turn_id: str | None = None,
) -> dict:
    """Store what the user said, reserve the turn, and hand it over, with the
    person's time zone so the coach's day is theirs. A text file's words are
    stored with the message; a PDF or a photo is left in Redis for the worker,
    which reads it before the coach's turn, so the statement goes in with its
    file's name and no text yet (R-0828, R-0829). A recording's turns of talk go
    in with it, as a session of the recording's own (R-1017). A busy session
    holds nothing.

    The page names the turn when the person sends and names it again on a try
    again, so words already stored are handed back as they stand, never stored
    a second time, and a turn that failed or was lost goes on where it stopped
    (R-0182, R-0477). A page that names none gets one made here."""
    turn_id = turn_id or uuid.uuid4().hex
    if not TURN_ID.fullmatch(turn_id):
        raise ValueError(f"A turn id is 32 hex characters, not {turn_id!r}")
    stored = sent(discussion, turn_id)
    if stored is not None:
        return again(discussion, stored)
    text = chips.validate(statement, record_of(discussion), discussion.diagram_id)
    if not turnlog.start(discussion.id, turn_id):
        raise Busy(BUSY)
    if attached and not attached.ready:
        try:
            attachments.hold(turn_id, attached.data)
        except Exception:
            turnlog.clear(discussion.id)
            raise
    said = Statement(
        discussion_id=discussion.id,
        text=text,
        speaker=discussion.chat_user_speaker,
        order=discussion.next_order(),
        kind=StatementKind.Turn,
        turn_id=turn_id,
        attachment_name=attached.name if attached else None,
        attachment_text=attached.text if attached and attached.ready else None,
    )
    db.session.add(said)
    if isinstance(attached, transcription.Transcript):
        attached.keep(discussion, said)
    db.session.commit()
    enqueue(turn_id, discussion.id, said.id, zone=zone)
    return started(said)


def started(said: Statement) -> dict:
    return {
        "turn_id": said.turn_id,
        "discussion_id": said.discussion_id,
        "statement_id": said.id,
        "attachment_name": said.attachment_name,
        "attachment_text": said.attachment_text,
        "recording_session_id": said.recording.id if said.recording else None,
    }


def sent(discussion: Discussion, turn_id: str) -> Statement | None:
    """The person's words already stored under this turn, or None. A turn of
    another session's is refused, whoever holds it."""
    held = Statement.query.filter_by(turn_id=turn_id).all()
    owner = turnlog.owner(turn_id)
    if owner not in (None, discussion.id) or any(
        s.discussion_id != discussion.id for s in held
    ):
        raise Taken(f"turn {turn_id} belongs to another session")
    return next(
        (s for s in held if s.speaker_id == discussion.chat_user_speaker_id), None
    )


def again(discussion: Discussion, said: Statement) -> dict:
    """A send of words already stored: the turn as it stands, picked up again
    when it failed or its worker is gone."""
    interrupted(said.turn_id, LAPSED)
    if turnstore.failed(turnstore.kept({said.turn_id}).get(said.turn_id, [])):
        resume(discussion, said.turn_id)
    return started(said)


def resume(discussion: Discussion, turn_id: str) -> dict:
    """Pick a failed turn up where it stopped. Nothing new is stored: the same
    words, the same turn, and the tool calls it already made stay made."""
    said = Statement.query.filter_by(
        discussion_id=discussion.id,
        turn_id=turn_id,
        speaker_id=discussion.chat_user_speaker_id,
    ).one_or_none()
    last = max(discussion.statements, key=lambda s: (s.order or 0, s.id))
    if said is None or said.id != last.id:
        raise Unfinished(f"turn {turn_id} is not the last message of this session")
    if not turnstore.failed(turnstore.kept({turn_id}).get(turn_id, [])):
        raise Unfinished(f"turn {turn_id} did not fail")
    if not turnlog.start(discussion.id, turn_id):
        raise Busy(BUSY)
    turnlog.forget(turn_id)
    enqueue(turn_id, discussion.id, said.id, resume=True)
    return {"turn_id": turn_id, "discussion_id": discussion.id, "statement_id": said.id}


def stop(discussion: Discussion, turn_id: str) -> dict:
    """Ask the running turn to end at its next model or tool call; the turn
    itself takes its edits back and says so in its last event (R-0636)."""
    if turnlog.running(discussion.id) != turn_id:
        raise Idle(f"turn {turn_id} is not running")
    turnlog.halt(turn_id)
    return {"turn_id": turn_id}


def lost(turn_id: str) -> int | None:
    """The session of a turn whose worker is gone: it started, it never ended,
    and its session is no longer held for it. None for any other turn,
    including one still queued, which has written nothing yet."""
    session_id = turnlog.owner(turn_id)
    if session_id is None or turnlog.running(session_id) == turn_id:
        return None
    events = [event for _, event in turnlog.read_from(turn_id, 0)]
    if not events or any(turnlog.ended(event) for event in events):
        return None
    return session_id


def interrupted(turn_id: str, reason: str) -> dict | None:
    """Ends a lost turn the way a failed one ends, so the thread offers to try
    it again: its edits stay, tied to the words that asked for them, its tool
    calls are kept, and its log ends in failed for a page still following it.
    The session is held while this is written, so two readers finding the
    turn at once write it once. The failed event, written or not; None when
    the turn is not lost or another reader has just ended it."""
    session_id = lost(turn_id)
    if session_id is None:
        return None
    failed = {"type": TurnEventKind.Failed.value, "message": INTERRUPTED}
    # words sent since hold the session, and only the last can be tried again
    if not turnlog.start(session_id, turn_id):
        return failed
    try:
        logged = [event for _, event in turnlog.read_from(turn_id, 0)]
        if any(turnlog.ended(event) for event in logged):
            return None
        discussion = db.session.get(Discussion, session_id)
        words = Statement.query.filter_by(
            discussion_id=session_id,
            turn_id=turn_id,
            speaker_id=discussion.chat_user_speaker_id,
        ).all()
        # a turn with no words of the person's, or two, has nothing to end on;
        # it is left as it is, so one odd turn never breaks a read or a sweep
        if len(words) != 1:
            _log.warning(
                f"coach_turn {turn_id} left lost: {len(words)} statements hold its words"
            )
            return None
        said = words[0]
        Change.query.filter_by(
            diagram_id=discussion.diagram_id, turn_id=turn_id
        ).update({"statement_id": said.id})
        db.session.add(
            Observation(
                diagram_id=discussion.diagram_id,
                turn_id=turn_id,
                kind=ObservationKind.TurnFailed,
                detail={"error": reason, "reason": reason},
            )
        )
        # a resumed turn's log opens with the calls it already kept
        tried = turnstore.kept({turn_id})
        kept = [] if tried else [e for e in logged if e["type"] not in UNKEPT]
        turnstore.save(turn_id, session_id, kept + [failed])
        db.session.commit()
        _log.warning(f"coach_turn {turn_id} ended as interrupted: {reason}")
        turnlog.append(turn_id, failed)
    finally:
        turnlog.clear(session_id)
    return failed


def sweep() -> None:
    """A worker starting ends every turn a worker before it left unfinished."""
    for turn_id in turnlog.owned():
        interrupted(turn_id, RESTARTED)


def enqueue(
    turn_id: str,
    discussion_id: int,
    statement_id: int,
    resume: bool = False,
    zone: str | None = None,
) -> None:
    extensions.celery.send_task(
        TASK,
        args=[turn_id, discussion_id, statement_id],
        kwargs={"resume": resume, "zone": zone},
    )


def written(turn_id: str, discussion_id: int, event: dict) -> None:
    """Everything the turn does, written down and told at once. Each one also
    pushes out the session's hold, so a turn still working keeps it and a turn
    whose worker died lets go of it within minutes."""
    turnlog.append(turn_id, event)
    turnlog.keep(discussion_id)


def run(
    turn_id: str,
    discussion_id: int,
    statement_id: int,
    resume: bool = False,
    zone: str | None = None,
) -> dict:
    """The task itself. It ends in one of two events, always: the reply, or a
    sentence saying it did not finish. A resumed turn carries no zone, so its
    day is in the zone kept on the person's row. A message whose file is not
    yet read has it read first, here on the worker; the coach never starts
    without the text (R-0829). The session stays held for as long as the
    worker runs it, so a turn whose worker died is the one whose hold ran
    out. A turn that waited in the queue past its hold takes it again first."""
    turnlog.take(discussion_id, turn_id)
    with turnlog.kept_alive(discussion_id):
        return _turn(turn_id, discussion_id, statement_id, resume, zone)


def _turn(
    turn_id: str,
    discussion_id: int,
    statement_id: int,
    resume: bool,
    zone: str | None,
) -> dict:
    _log.info(f"coach_turn {turn_id} discussion={discussion_id}")
    discussion = db.session.get(Discussion, discussion_id)
    said = db.session.get(Statement, statement_id)
    if said.attachment_name is not None and said.attachment_text is None:
        failed = _read(turn_id, discussion, said)
        if failed is not None:
            return failed
    # a resumed turn's record already holds its first attempt's edits, so it
    # has no clean copy to run a shadow on
    on = not resume and shadow.expiry(discussion.user, said.created_at, statement_id)
    shadows = discussion.user.pref(PrefKey.ShadowModels) if on else ()
    before = discussion.diagram.data
    covered = coverage.counts(record_of(discussion))
    turn = CoachTurn(
        discussion,
        said.spoken,
        purpose=Purpose.Coach,
        model=model_for(setting.read(SettingKey.CoachModel, discussion.user_id)),
        statement_id=statement_id,
        turn_id=turn_id,
        sink=lambda event: written(turn_id, discussion_id, event),
        resume=resume,
        zone=zone,
    )
    try:
        if turnlog.halted(turn_id):
            raise Stopped(f"turn {turn_id} was stopped while its file was read")
        reply = turn.run()
    except Stopped:
        db.session.rollback()
        return _stopped(turn, statement_id)
    # A refusal is not a fault to retry: the same words would be declined
    # again. The page gets the coach's sentence and the category stays here.
    except Refusal as refused:
        db.session.rollback()
        _ended(
            turn,
            ObservationKind.TurnDeclined,
            {"category": refused.category, "reason": str(refused.category)},
        )
        _unanswered(turn, statement_id, {"type": TurnEventKind.Refused.value})
        _log.warning(f"coach_turn {turn_id} refused: {refused.category}")
        event = {"type": TurnEventKind.Refused.value, "message": REFUSED}
        turnlog.append(turn_id, event)
        turnlog.clear(discussion_id)
        return event
    # The one router in this file: whatever went wrong, the page is told the
    # turn ended, and the error goes on to be logged and retried as usual.
    except Exception as error:
        db.session.rollback()
        # the message can quote the record, so only the error's kind groups it
        _ended(
            turn,
            ObservationKind.TurnFailed,
            {
                "error": f"{type(error).__name__}: {error}",
                "reason": type(error).__name__,
            },
        )
        failed = {"type": TurnEventKind.Failed.value, "message": BROKE}
        _unanswered(turn, statement_id, failed)
        turnlog.append(turn_id, failed)
        turnlog.clear(discussion_id)
        raise
    _keep(
        turn,
        turnstore.done(
            reply["statement_id"],
            {"before": covered, "after": coverage.counts(turn.data)},
            btcopilot.__version__,
        ),
    )
    reply["kind"] = StatementKind.Turn.value
    reply["discussion_id"] = discussion_id
    reply["session"] = _freed(discussion)
    turnlog.append(turn_id, dict(reply, type=TurnEventKind.Done.value))
    turnlog.clear(discussion_id)
    for model in shadows:
        shadow.start(turn, statement_id, model, before)
    return reply


def _held(turn_id: str, discussion_id: int) -> None:
    """Before each part of a file: a stopped turn reads no further part."""
    if turnlog.halted(turn_id):
        raise Stopped(f"turn {turn_id} was stopped while its file was read")
    turnlog.keep(discussion_id)


def _read(turn_id: str, discussion: Discussion, said: Statement) -> dict | None:
    """The file left for this turn, read into the statement's text with the
    same calls, ledger rows and charge as the request once made, holding the
    session through every part. A read that fails ends the turn here, before
    the coach: nothing is kept as text, the thread is told why in the same
    words a refused read always had, and the session takes the next message.
    The file stays held for the hour, so trying the turn again reads it again.
    None when the text is in or the person stopped the turn, which the coach
    then ends as stopped; else the event that ended the turn. A read the
    model declined, cut off, or could not find is its own ending; anything
    else goes on to be logged like a turn that broke."""
    try:
        said.attachment_text = attachments.read_held(
            turn_id,
            said.attachment_name,
            discussion.user_id,
            discussion.diagram_id,
            keep=lambda: _held(turn_id, discussion.id),
        )
    except Stopped:
        # the parts already read are charged; the coach ends it as stopped
        return None
    except Exception as error:
        # no rollback: the parts already read are charged whatever came after
        _log.warning(f"coach_turn {turn_id} could not read its file: {error}")
        db.session.add(
            Observation(
                diagram_id=discussion.diagram_id,
                turn_id=turn_id,
                kind=ObservationKind.TurnFailed,
                detail={
                    "error": f"{type(error).__name__}: {error}",
                    "reason": type(error).__name__,
                },
            )
        )
        own = attachments.why(error)
        failed = {
            "type": TurnEventKind.Failed.value,
            "message": own or attachments.REFUSED,
        }
        turnstore.save(turn_id, discussion.id, [failed])
        db.session.commit()
        turnlog.append(turn_id, failed)
        turnlog.clear(discussion.id)
        if own is None:
            raise
        return failed
    db.session.commit()
    attachments.drop(turn_id)
    return None


def _stopped(turn: CoachTurn, statement_id: int) -> dict:
    """A turn the person stopped: no reply is kept and its edits are taken back
    as one, so the record is as it was before the words were sent; edits that
    were changed since stay, and the last event says why (R-0636)."""
    discussion = turn.discussion
    ending = dict(
        turnstore.done(statement_id, release=btcopilot.__version__), stopped=True
    )
    kept = []
    if Change.query.filter_by(diagram_id=turn.diagram.id, turn_id=turn.turn_id).first():
        try:
            record.undo(
                turn.diagram.id,
                turn.turn_id,
                author=Author.Coach,
                user_id=discussion.user_id,
                session_id=discussion.id,
            )
        except (record.Conflict, record.Invalid) as conflict:
            _log.warning(f"coach_turn {turn.turn_id} stopped, edits kept: {conflict}")
            ending["conflict"] = str(conflict)
            kept = turn.kept
    db.session.refresh(turn.diagram)
    ending["version"] = turn.diagram.version
    Change.query.filter(
        Change.diagram_id == turn.diagram.id,
        Change.turn_id.in_([turn.turn_id, f"undo:{turn.turn_id}"]),
    ).update({"statement_id": statement_id})
    turnstore.save(turn.turn_id, discussion.id, kept + [ending])
    db.session.commit()
    event = dict(
        ending,
        statement=None,
        views=[],
        events=[],
        turn_id=turn.turn_id,
        kind=StatementKind.Turn.value,
        discussion_id=discussion.id,
        session=_freed(discussion),
    )
    turnlog.append(turn.turn_id, event)
    turnlog.clear(discussion.id)
    return event


def _freed(discussion: Discussion) -> dict:
    """The session as a turn's last event shows it. That event is logged before
    the hold is let go, so no reader finds the hold gone with no ending logged
    and takes a finished turn for a lost one; the session it carries is free."""
    return dict(session_payload(discussion), turn=None)


def _unanswered(turn: CoachTurn, statement_id: int, ending: dict) -> None:
    """A turn that ended without a reply keeps what it did: its edits are
    already in the record, so they are tied to the words that asked for them,
    and its tool calls are kept for the thread and for picking it up."""
    Change.query.filter_by(diagram_id=turn.diagram.id, turn_id=turn.turn_id).update(
        {"statement_id": statement_id}
    )
    _keep(turn, ending)


def _ended(turn: CoachTurn, kind: ObservationKind, detail: dict) -> None:
    """How a turn that gave no reply ended, kept for the tuning queue; written
    before the turn's events and kept with them."""
    db.session.add(
        Observation(
            diagram_id=turn.diagram.id, turn_id=turn.turn_id, kind=kind, detail=detail
        )
    )


def _keep(turn: CoachTurn, ending: dict) -> None:
    turnstore.save(turn.turn_id, turn.discussion.id, turn.kept + [ending])
    observer.observe(turn.diagram.id, turn.turn_id, turn.data)
    db.session.commit()
