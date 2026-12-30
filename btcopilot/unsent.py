"""A recording kept on the server from its first second until it is sent: its
audio arrives in numbered pieces, appended in order, so a piece sent twice, by
a page that got no answer or by a second device, is written once, and after a
crash the page goes on from the pieces the server holds. The audio is held
only until the send, and an unsent recording expires 30 days after it was
made (R-1022)."""

import datetime
import uuid
from pathlib import Path

from flask import abort, current_app, jsonify, make_response
from werkzeug.exceptions import Conflict, Gone, RequestEntityTooLarge

from btcopilot import auth, transcription
from btcopilot.extensions import db
from btcopilot.models import Diagram, RecordingState, UnsentRecording
from btcopilot.models.unsentrecording import KEPT

TASK = "unsent_expire"
EVERY_S = 24 * 3600
FIELDS = {"state", "seconds", "voices", "title", "recorded_on"}


def folder() -> Path:
    found = Path(current_app.config["RECORDINGS_DIR"])
    found.mkdir(parents=True, exist_ok=True)
    return found


def audio(row: UnsentRecording) -> Path:
    return folder() / row.audio_path


def now() -> datetime.datetime:
    return datetime.datetime.utcnow()


def payload(row: UnsentRecording) -> dict:
    return {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "state": RecordingState(row.state).value,
        "file_name": row.file_name,
        "pieces_held": row.pieces_held,
        "bytes": row.bytes,
        "bytes_left": transcription.MAX_BYTES - row.bytes,
        "seconds": row.seconds,
        "utterances": row.utterances,
        "voices": row.voices,
        "title": row.title,
        "recorded_on": row.recorded_on.isoformat() if row.recorded_on else None,
        "created_at": row.created_at.isoformat(),
        "expires_at": row.expires_at.isoformat(),
    }


def expired(row: UnsentRecording) -> str:
    return f"That recording expired on {row.expires_at.day} {row.expires_at:%B %Y}."


def made(user_id: int, diagram: Diagram, file_name: str | None) -> UnsentRecording:
    row = UnsentRecording(
        user_id=user_id,
        diagram_id=diagram.id,
        state=RecordingState.Recording,
        file_name=file_name,
        audio_path=f"{uuid.uuid4().hex}.audio",
        pieces_held=0,
        bytes=0,
        expires_at=now() + KEPT,
    )
    db.session.add(row)
    db.session.commit()
    return row


def mine(row_id: int, lock: bool = False) -> UnsentRecording:
    """The user's own row, locked for a write so two writers take turns;
    anyone else's is a 404."""
    query = UnsentRecording.query.filter_by(id=row_id)
    row = (query.with_for_update() if lock else query).first()
    if row is None or row.user_id != auth.current_user().id:
        abort(404)
    return row


def writable(row: UnsentRecording) -> None:
    if row.state == RecordingState.Expired:
        raise Gone(expired(row))


def appended(row: UnsentRecording, number: int, data: bytes) -> UnsentRecording:
    """Piece `number` added to the end; one already held changes nothing,
    whoever sent it, and one past the next is refused with the count held."""
    writable(row)
    if row.state != RecordingState.Recording:
        raise Conflict("That recording is stopped; it takes no more sound.")
    if number <= row.pieces_held:
        return row
    if number > row.pieces_held + 1:
        abort(make_response(jsonify(payload(row)), 409))
    if row.bytes + len(data) > transcription.MAX_BYTES:
        raise RequestEntityTooLarge(transcription.TOO_BIG)
    with audio(row).open("ab") as held:
        held.write(data)
    row.pieces_held += 1
    row.bytes += len(data)
    row.updated_at = now()
    db.session.commit()
    return row


def changed(row: UnsentRecording, body: dict) -> UnsentRecording:
    """Stop, the running time, and who the speakers are with the title and
    date, kept for the send and checked there."""
    writable(row)
    unknown = set(body) - FIELDS
    if unknown:
        raise ValueError(f"Unknown recording field(s): {', '.join(sorted(unknown))}")
    for name in ("seconds", "voices", "title"):
        if name in body:
            setattr(row, name, body[name])
    if "recorded_on" in body:
        row.recorded_on = (
            datetime.date.fromisoformat(body["recorded_on"])
            if body["recorded_on"]
            else None
        )
    row.updated_at = now()
    db.session.commit()
    if "state" in body:
        if RecordingState(body["state"]) != RecordingState.Stopped:
            raise ValueError("A recording's state is set only to stopped")
        stopped(row)
    return row


def stopped(row: UnsentRecording) -> None:
    """No more sound; the audio as one file goes to AssemblyAI. Sent again
    once it has its transcript, nothing starts twice (R-1022)."""
    if row.transcript_id:
        return
    if row.pieces_held == 0:
        raise ValueError("A recording with no sound cannot be stopped")
    row.state = RecordingState.Stopped
    db.session.commit()
    with audio(row).open("rb") as held:
        row.transcript_id = transcription.start(held)
    row.state = RecordingState.Transcribing
    db.session.commit()


def read(row: UnsentRecording) -> UnsentRecording:
    """While transcribing, AssemblyAI asked once: done stores the words and
    the length, an error sets failed and is written down once."""
    if row.state != RecordingState.Transcribing:
        return row
    data = transcription.fetched(row.transcript_id, row.user_id, row.diagram_id)
    if data["status"] == transcription.Status.Completed:
        row.utterances = data.get("utterances") or []
        row.seconds = data["audio_duration"]
        row.state = RecordingState.Transcribed
        db.session.commit()
    elif data["status"] == transcription.Status.Error:
        row.state = RecordingState.Failed
        db.session.commit()
        transcription.recorded(
            row.diagram_id,
            row.transcript_id,
            {
                "outcome": transcription.Outcome.Untranscribed,
                "transcript": row.transcript_id,
                "error": data.get("error"),
            },
        )
    return row


def cleared(row: UnsentRecording, turn_id: str) -> None:
    """Its audio off the disk and its transcript off AssemblyAI; a delete that
    fails there is written down, never the person's error."""
    audio(row).unlink(missing_ok=True)
    if row.transcript_id:
        transcription.removed(row.transcript_id, row.diagram_id, turn_id)


def removed(row: UnsentRecording, turn_id: str | None = None) -> None:
    cleared(row, turn_id or row.transcript_id or row.audio_path)
    db.session.delete(row)
    db.session.commit()


def expire() -> int:
    """Every row past its time loses its audio and its words and is marked
    expired; the row stays until the person removes it."""
    due = UnsentRecording.query.filter(
        UnsentRecording.expires_at < now(),
        UnsentRecording.state != RecordingState.Expired,
    ).all()
    for row in due:
        cleared(row, row.transcript_id or row.audio_path)
        row.state = RecordingState.Expired
        row.transcript_id = None
        row.utterances = None
        row.updated_at = now()
        db.session.commit()
    return len(due)


def run():
    """The Celery beat job, once a day."""
    expire()
