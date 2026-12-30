"""A recording kept on the server from its first second until it is sent: its
audio arrives in numbered pieces, appended in order, so a piece sent twice, by
a page that got no answer or by a second device, is written once, and after a
crash the page goes on from the pieces the server holds. The audio is held
only until the send, and an unsent recording expires 30 days after it was
made (R-1022)."""

import datetime
import os
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO

from celery.schedules import crontab
from flask import abort, current_app, jsonify, make_response
from werkzeug.exceptions import Conflict, Gone, RequestEntityTooLarge

from btcopilot import auth, transcription
from btcopilot.discussions import utc_iso
from btcopilot.extensions import db
from btcopilot.models import Diagram, Observation, RecordingState, UnsentRecording
from btcopilot.models.unsentrecording import KEPT
from btcopilot.pricing import heard

TASK = "unsent_expire"
# A fixed time, UTC: an interval starts again with every deploy.
DAILY = crontab(hour=10, minute=0)
# How long a sending to AssemblyAI may take before its server is held dead.
SENDING = datetime.timedelta(minutes=10)
# How long a row may wait for its first sound.
EMPTY = datetime.timedelta(days=1)
FIELDS = {"state", "seconds", "voices", "title", "recorded_on"}


def folder() -> Path:
    found = Path(current_app.config["RECORDINGS_DIR"])
    found.mkdir(parents=True, exist_ok=True)
    return found


def audio(row: UnsentRecording) -> Path:
    return folder() / row.audio_path


def stem(audio_path: str) -> str:
    """What every file of one recording is named after."""
    return audio_path.split(".")[0]


@dataclass
class Part:
    """One unbroken run of a recorder, a sound file of its own."""

    number: int
    path: Path
    pieces_held: int
    bytes: int


def parts(row: UnsentRecording) -> list[Part]:
    """The recording's parts, oldest first. A later part's file is named with
    its number and the pieces held before it, and an earlier part is cut to
    what was counted when the next one starts, so the files and the row's
    totals say what each part holds."""
    if row.state == RecordingState.Expired:
        return []
    begun = [(1, 0, audio(row))]
    for path in folder().glob(f"{stem(row.audio_path)}.*.*.audio"):
        _, number, before, _ = path.name.split(".")
        # one begun since this row was read is not in its totals yet
        if int(before) <= row.pieces_held:
            begun.append((int(number), int(before), path))
    begun.sort()
    found = []
    for (number, before, path), (_, after, _) in zip(begun, begun[1:]):
        pieces = after - before
        size = path.stat().st_size if pieces else 0
        found.append(Part(number, path, pieces, size))
    number, before, path = begun[-1]
    rest = row.bytes - sum(part.bytes for part in found)
    return [*found, Part(number, path, row.pieces_held - before, rest)]


def now() -> datetime.datetime:
    return datetime.datetime.utcnow()


def payload(row: UnsentRecording) -> dict:
    return {
        "id": row.id,
        "diagram_id": row.diagram_id,
        "state": RecordingState(row.state).value,
        "file_name": row.file_name,
        "parts": [
            {"part": part.number, "pieces_held": part.pieces_held, "bytes": part.bytes}
            for part in parts(row)
        ],
        "pieces_held": row.pieces_held,
        "bytes": row.bytes,
        "bytes_left": transcription.MAX_BYTES - row.bytes,
        "seconds": row.seconds,
        "price": (
            float(heard(transcription.MODEL, row.seconds))
            if row.state == RecordingState.Transcribed
            else None
        ),
        "utterances": row.utterances,
        "voices": row.voices,
        "title": row.title,
        "recorded_on": row.recorded_on.isoformat() if row.recorded_on else None,
        "created_at": utc_iso(row.created_at),
        "updated_at": utc_iso(row.updated_at or row.created_at),
        "expires_at": utc_iso(row.expires_at),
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
    """The user's own row; anyone else's is a 404."""
    row = (
        UnsentRecording.locked(row_id)
        if lock
        else UnsentRecording.query.filter_by(id=row_id).first()
    )
    if row is None or row.user_id != auth.current_user().id:
        abort(404)
    return row


def writable(row: UnsentRecording) -> None:
    if row.state == RecordingState.Expired:
        raise Gone(expired(row))


def recording(row: UnsentRecording) -> None:
    writable(row)
    if row.state != RecordingState.Recording:
        raise Conflict("That recording is stopped; it takes no more sound.")


def counted(part: Part) -> BinaryIO:
    """The part's file, open at the end of what was counted: a crash before the
    commit leaves a piece written and not counted."""
    held = part.path.open("ab")
    if held.tell() < part.bytes:
        raise RuntimeError(f"{part} has only {held.tell()} bytes on disk")
    held.truncate(part.bytes)
    return held


def parted(row: UnsentRecording) -> UnsentRecording:
    """A new part begun, for a recorder that starts again."""
    recording(row)
    newest = parts(row)[-1]
    counted(newest).close()
    name = f"{stem(row.audio_path)}.{newest.number + 1}.{row.pieces_held}.audio"
    (folder() / name).touch(exist_ok=False)
    row.updated_at = now()
    db.session.commit()
    return row


def appended(
    row: UnsentRecording, number: int, piece: int, data: bytes
) -> UnsentRecording:
    """A piece added to the end of part `number`; one already held changes
    nothing, whoever sent it, and one past the next, or for a part that is not
    the newest, is refused with the row."""
    recording(row)
    held = parts(row)
    part = next((part for part in held if part.number == number), None)
    if part and piece <= part.pieces_held:
        return row
    if part is not held[-1] or piece > part.pieces_held + 1:
        abort(make_response(jsonify(payload(row)), 409))
    if row.bytes + len(data) > transcription.MAX_BYTES:
        raise RequestEntityTooLarge(transcription.TOO_BIG)
    with counted(part) as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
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
    stop = "state" in body
    if stop and RecordingState(body["state"]) != RecordingState.Stopped:
        raise ValueError("A recording's state is set only to stopped")
    for name in ("seconds", "voices", "title"):
        if name in body:
            setattr(row, name, body[name])
    if "recorded_on" in body:
        row.recorded_on = (
            datetime.date.fromisoformat(body["recorded_on"])
            if body["recorded_on"]
            else None
        )
    # a stopped row's is the time its sending began
    if row.state != RecordingState.Stopped:
        row.updated_at = now()
    row_id = row.id
    if stop:
        stopped(row)
    db.session.commit()
    return mine(row_id)


def stopped(row: UnsentRecording) -> None:
    """No more sound; the audio as one file goes to AssemblyAI. Sent again
    while that is under way or done, nothing starts twice (R-1022); a sending
    left by a server that died is taken up, and a failed one starts again."""
    if row.state in (RecordingState.Transcribing, RecordingState.Transcribed):
        return
    if row.state == RecordingState.Stopped and now() - row.updated_at < SENDING:
        return
    if row.bytes == 0:
        raise ValueError("A recording with no sound cannot be stopped")
    old = row.transcript_id
    claim(row)
    db.session.commit()
    if old:
        transcription.removed(old, row.diagram_id, old)
    begin(row)


def claim(row: UnsentRecording) -> None:
    """Marks the row as this request's to send; committed before the upload,
    which holds no lock, so a second request sees it taken."""
    row.state = RecordingState.Stopped
    row.transcript_id = None
    row.utterances = None
    row.voices = None
    row.updated_at = now()


def claimed(row_id: int, at: datetime.datetime) -> UnsentRecording | None:
    """The row, locked, if the claim made on it then still stands; not once it
    was removed, expired or taken up by another request."""
    row = UnsentRecording.locked(row_id)
    if row and row.state == RecordingState.Stopped and row.updated_at == at:
        return row
    return None


def begin(row: UnsentRecording) -> None:
    """The claimed row's audio sent to AssemblyAI, its parts joined first when
    more than one holds sound; a transcript already asked for, whose answer was
    lost, is taken up instead, never paid for twice. A row no longer claimed is
    left as it is, and the transcript made here is deleted there."""
    row_id, diagram_id, claimed_at = row.id, row.diagram_id, row.updated_at
    name = stem(row.audio_path)
    joined = folder() / f"{name}.joined.ogg"
    asked = folder() / f"{name}.asked"
    transcript_id = None
    try:
        heard = [part for part in parts(row) if part.bytes]
        transcript_id = transcription.taken_up(asked)
        if transcript_id:
            return
        sound, unread = heard[0].path, []
        if len(heard) > 1:
            unread = transcription.join([part.path for part in heard], joined)
            sound = joined
        row = claimed(row_id, claimed_at)
        if row is None:
            return
        # the sending has its own ten minutes
        row.updated_at = claimed_at = now()
        db.session.commit()
        for part in heard:
            if part.path in unread:
                transcription.recorded(
                    diagram_id,
                    name,
                    {
                        "outcome": transcription.Outcome.Unread,
                        "recording": row_id,
                        "part": part.number,
                    },
                )
        transcript_id = transcription.start(sound, asked)
    finally:
        joined.unlink(missing_ok=True)
        row = claimed(row_id, claimed_at)
        if row:
            row.transcript_id = transcript_id
            row.state = (
                RecordingState.Transcribing if transcript_id else RecordingState.Failed
            )
            row.updated_at = now()
        db.session.commit()
        if transcript_id:
            asked.unlink(missing_ok=True)
        if transcript_id and not row:
            transcription.removed(transcript_id, diagram_id, transcript_id)


def read(row: UnsentRecording) -> UnsentRecording:
    """While transcribing, AssemblyAI asked once: done stores the words and
    the length, an error sets failed and is written down once, and a
    transcript it no longer has is started once more."""
    if row.state != RecordingState.Transcribing:
        return row
    row_id, transcript_id = row.id, row.transcript_id
    lost = False
    try:
        data = transcription.fetched(transcript_id)
    except transcription.Lost as error:
        lost = True
        data = {"status": transcription.Status.Error, "error": str(error)}
    row = mine(row_id, lock=True)
    if row.state != RecordingState.Transcribing or row.transcript_id != transcript_id:
        return row
    if data["status"] == transcription.Status.Completed:
        row.utterances = data.get("utterances") or []
        row.seconds = data["audio_duration"]
        row.state = RecordingState.Transcribed
        row.updated_at = now()
        transcription.charged(data, transcript_id, row.user_id, row.diagram_id)
        db.session.commit()
    elif data["status"] == transcription.Status.Error:
        # a transcript lost is written under the audio's name, which tells a
        # second loss from the first
        under = row.audio_path if lost else transcript_id
        again = lost and not Observation.query.filter_by(turn_id=under).first()
        if again:
            claim(row)
        else:
            row.state = RecordingState.Failed
            row.updated_at = now()
        transcription.recorded(
            row.diagram_id,
            under,
            {
                "outcome": transcription.Outcome.Untranscribed,
                "transcript": transcript_id,
                "error": data.get("error"),
            },
        )
        if again:
            begin(row)
            return mine(row_id)
    return row


def erased(row: UnsentRecording) -> None:
    for path in folder().glob(f"{stem(row.audio_path)}.*"):
        path.unlink(missing_ok=True)


def cleared(row: UnsentRecording, turn_id: str) -> None:
    """Its audio off the disk and its transcript off AssemblyAI; a delete that
    fails there is written down, never the person's error."""
    erased(row)
    if row.transcript_id:
        transcription.removed(row.transcript_id, row.diagram_id, turn_id)


def removed(row: UnsentRecording) -> None:
    cleared(row, row.transcript_id or row.audio_path)
    db.session.delete(row)
    db.session.commit()


def expire() -> int:
    """Every row past its time loses its audio, its words and its speakers
    and is marked expired; the row stays until the person removes it. Each is
    held while it goes, so one being sent is left to its send."""
    due = UnsentRecording.query.filter(
        UnsentRecording.expires_at < now(),
        UnsentRecording.state != RecordingState.Expired,
    )
    gone = 0
    for row_id in [row.id for row in due]:
        row = UnsentRecording.locked(row_id)
        if row is not None and row.state != RecordingState.Expired:
            transcript_id = row.transcript_id
            row.state = RecordingState.Expired
            row.transcript_id = None
            row.utterances = None
            row.voices = None
            row.updated_at = now()
            erased(row)
            if transcript_id:
                transcription.removed(transcript_id, row.diagram_id, transcript_id)
            gone += 1
        db.session.commit()
    return gone


def emptied() -> None:
    """Rows that never got any sound, left when the answer that made them was
    lost, deleted; each is held while it goes, so one getting its first sound
    is kept."""
    due = UnsentRecording.query.filter(
        UnsentRecording.bytes == 0, UnsentRecording.created_at < now() - EMPTY
    )
    for row_id in [row.id for row in due]:
        row = UnsentRecording.locked(row_id)
        if row is not None and row.bytes == 0:
            removed(row)
        db.session.commit()


def swept() -> None:
    """Sound no row names, left by a server that died during a send, deleted
    (R-1058). The folder is read before the rows, so a recording made
    meanwhile keeps its sound."""
    files = [path for path in folder().iterdir() if path.is_file()]
    named = {stem(path) for (path,) in db.session.query(UnsentRecording.audio_path)}
    for path in files:
        if stem(path.name) not in named:
            path.unlink(missing_ok=True)


def run():
    """The Celery beat job, once a day and when beat starts."""
    emptied()
    expire()
    swept()
