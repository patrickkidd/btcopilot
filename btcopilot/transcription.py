"""Transcribing a recording at AssemblyAI, from this server. The browser never
holds the account key (R-0348): the audio comes here and goes on, the
transcript is read back through here, and once a message carries it the
transcript is written out as the message's attachment text, the way a text
file's is (R-1011, R-1016), and deleted at AssemblyAI."""

import datetime
import enum
import json
import os
import re
import time

import redis
import requests
from flask import current_app
from werkzeug.exceptions import Conflict, Gone

from btcopilot.attachments import Written
from btcopilot.extensions import db
from btcopilot.metered import Metered
from btcopilot.models import (
    Diagram,
    Discussion,
    DiscussionKind,
    Observation,
    ObservationKind,
    Speaker,
    SpeakerType,
    Statement,
    StatementKind,
)
from btcopilot.models.modelcall import ModelCall, Purpose
from btcopilot.pricing import heard
from btcopilot.turnlog import TurnLogBackend

SERVICE = "https://api.assemblyai.com/v2"
# Named in every request, so AssemblyAI changing its default changes neither
# the words nor the price: its default since December 2026.
MODEL = "assemblyai-stt-3-7"
# AssemblyAI keeps answering "completed" for a transcript deleted there, with
# this in place of the words.
DELETED = "Deleted by user."
# Its answer, a 400, for a transcript id it does not know.
UNKNOWN = "transcript id not found"
# Names another address, such as a stand-in for AssemblyAI on a sandbox.
ADDRESS = "ASSEMBLYAI_URL"
MAX_BYTES = 500 * 1024 * 1024
TOO_BIG = "That recording is over 500 MB; the app takes recordings up to 500 MB."
UNFINISHED = "That recording is not transcribed yet."
GONE = "AssemblyAI no longer has that recording's transcript."
STARTING = "That recording is still being sent to AssemblyAI."
UPLOAD_ID = re.compile(r"[0-9a-f]{32}")
# How long an upload's id answers with the transcript it started, and how long
# it is held while that transcript is being started.
KEPT_TTL = 24 * 3600
STARTING_TTL = 300
# How long one read of a transcript waits on AssemblyAI; the page asks again.
WAIT_S = 30
CLINICIAN = "The clinician"


class NotConfigured(ValueError):
    """No transcription key on this server, said where the reader can see it."""


class Outcome(enum.StrEnum):
    """How a recording's import ended, in its import record."""

    Imported = "imported"
    Untranscribed = "not transcribed"
    Undeleted = "not deleted at AssemblyAI"


class Status(enum.StrEnum):
    Queued = "queued"
    Processing = "processing"
    Completed = "completed"
    Error = "error"


def _key() -> str:
    key = os.getenv("ASSEMBLYAI_API_KEY")
    if not key:
        raise NotConfigured("Transcription is not configured on this server")
    return key


def _service() -> str:
    return os.getenv(ADDRESS, SERVICE)


def _headers() -> dict:
    return {"authorization": _key()}


class RedisUploads:
    """Which transcript each upload started, in the queue's own Redis, as a
    held attachment is (btcopilot/attachments.py): no words, only ids."""

    def __init__(self, client: redis.Redis):
        self.redis = client

    def claim(self, key: str) -> bool:
        """True for the first to send this upload, who starts its transcript."""
        return bool(self.redis.set(key, "", nx=True, ex=STARTING_TTL))

    def keep(self, key: str, transcript_id: str) -> None:
        self.redis.set(key, transcript_id, ex=KEPT_TTL)

    def kept(self, key: str) -> str:
        """The transcript the upload started, "" while it is being started."""
        return (self.redis.get(key) or b"").decode()

    def drop(self, key: str) -> None:
        self.redis.delete(key)


class MemoryUploads:
    """The same in one process, for the tests and a stack with no worker."""

    def __init__(self):
        self.uploads: dict[str, tuple[str, float]] = {}

    def claim(self, key: str) -> bool:
        if self.uploads.get(key, ("", 0))[1] <= time.time():
            self.drop(key)
        mine = ("", time.time() + STARTING_TTL)
        return self.uploads.setdefault(key, mine) is mine

    def keep(self, key: str, transcript_id: str) -> None:
        self.uploads[key] = (transcript_id, time.time() + KEPT_TTL)

    def kept(self, key: str) -> str:
        return self.uploads.get(key, ("", 0))[0]

    def drop(self, key: str) -> None:
        self.uploads.pop(key, None)


_uploads = None


def uploads():
    global _uploads
    if _uploads is None:
        if current_app.config["TURN_LOG"] == TurnLogBackend.Memory:
            _uploads = MemoryUploads()
        else:
            _uploads = RedisUploads(
                redis.Redis.from_url(current_app.config["CELERY_BROKER_URL"])
            )
    return _uploads


def started(audio, user_id: int, upload_id: str | None) -> str:
    """The transcript an upload starts. The page makes the upload's id and
    sends it again with the same audio when no answer came, so that one is
    answered with the transcript it already started and nothing is paid for
    twice (R-1022). An upload with no id always starts one."""
    if upload_id is None:
        return start(audio)
    if not UPLOAD_ID.fullmatch(upload_id):
        raise ValueError(f"An upload id is 32 hex characters, not {upload_id!r}")
    key = f"upload:{user_id}:{upload_id}"
    if not uploads().claim(key):
        kept = uploads().kept(key)
        if not kept:
            raise Conflict(STARTING)
        return kept
    transcript_id = None
    try:
        transcript_id = start(audio)
    finally:
        if transcript_id:
            uploads().keep(key, transcript_id)
        else:
            uploads().drop(key)
    return transcript_id


def start(audio) -> str:
    """Upload a file-like audio stream and ask for a transcript with the
    speakers told apart; returns the transcript id to poll."""
    headers = _headers()
    put = requests.post(f"{_service()}/upload", headers=headers, data=audio)
    put.raise_for_status()
    asked = requests.post(
        f"{_service()}/transcript",
        headers=headers,
        json={
            "audio_url": put.json()["upload_url"],
            "speech_models": [MODEL],
            "speaker_labels": True,
            # this model writes "um" and "uh" down unless told not to
            "disfluencies": False,
        },
    )
    asked.raise_for_status()
    return asked.json()["id"]


def fetched(transcript_id: str, user_id: int, diagram_id: int) -> dict:
    """AssemblyAI's transcript as it stands. A completed one is charged to
    `user_id` once, however often it is read back, at the price of the model
    asked for; one that names another model is handed over all the same, and
    an import record says so (R-1022). One AssemblyAI no longer has is Gone."""
    answer = requests.get(
        f"{_service()}/transcript/{transcript_id}", headers=_headers(), timeout=WAIT_S
    )
    if answer.status_code == 400 and UNKNOWN in answer.json()["error"]:
        raise Gone(GONE)
    answer.raise_for_status()
    data = answer.json()
    if data["status"] != Status.Completed:
        return data
    if data.get("text") == DELETED and not data.get("utterances"):
        raise Gone(GONE)
    if not ModelCall.query.filter_by(
        turn_id=transcript_id, purpose=Purpose.Transcribe
    ).first():
        model = data.get("speech_model_used")
        Metered(user_id, diagram_id, transcript_id, Purpose.Transcribe).transcribed(
            model or MODEL, data["audio_duration"], MODEL
        )
        if model != MODEL:
            recorded(
                diagram_id,
                transcript_id,
                {
                    "transcript": transcript_id,
                    "reason": f"transcribed by {model}, asked for {MODEL}",
                },
            )
    return data


def status(transcript_id: str, user_id: int, diagram_id: int) -> dict:
    """{status, utterances, audio_seconds, price, error}: the last three of a
    completed transcript only. AssemblyAI's error goes to the observations
    table once, and the failed transcript is deleted there."""
    data = fetched(transcript_id, user_id, diagram_id)
    done = data["status"] == Status.Completed
    if (
        data["status"] == Status.Error
        and not Observation.query.filter_by(
            turn_id=transcript_id, kind=ObservationKind.Import
        ).first()
    ):
        recorded(
            diagram_id,
            transcript_id,
            {
                "outcome": Outcome.Untranscribed,
                "transcript": transcript_id,
                "error": data.get("error"),
            },
        )
        removed(transcript_id, diagram_id, transcript_id)
    return {
        "status": data["status"],
        "utterances": (data.get("utterances") or []) if done else None,
        "audio_seconds": data["audio_duration"] if done else None,
        "price": float(heard(MODEL, data["audio_duration"])) if done else None,
        "error": data.get("error"),
    }


def delete(transcript_id: str) -> None:
    answer = requests.delete(f"{_service()}/transcript/{transcript_id}", headers=_headers())
    answer.raise_for_status()


def removed(transcript_id: str, diagram_id: int, turn_id: str) -> None:
    """AssemblyAI's copy deleted; a delete that fails is written down, never
    the person's error."""
    try:
        delete(transcript_id)
    except requests.RequestException as error:
        recorded(
            diagram_id,
            turn_id,
            {
                "outcome": Outcome.Undeleted,
                "transcript": transcript_id,
                "error": str(error),
            },
        )


def recorded(
    diagram_id: int,
    turn_id: str,
    report: dict,
    kind: ObservationKind = ObservationKind.Import,
) -> None:
    """One import record: a recording's outcome is the import's, never a
    coach turn's. A model call that failed on the way has its own kind."""
    db.session.add(
        Observation(
            diagram_id=diagram_id,
            turn_id=turn_id,
            kind=kind,
            detail=report,
        )
    )
    db.session.commit()


def full_name(person: dict) -> str:
    return " ".join(filter(None, (person.get("name"), person.get("last_name"))))


def clinician(said: dict) -> bool:
    return (
        said.get("clinician") is True
        and set(said) <= {"clinician", "name"}
        and isinstance(said.get("name", ""), str)
    )


def voice(label, said: dict, found: dict[int, dict]) -> dict:
    """{name, person_id} of one speaker from what the person said it is: a
    person in the diagram, or a clinician under the name given or "The
    clinician" without one (R-1008, R-1028, R-1029)."""
    if set(said) == {"person_id"}:
        person = found.get(said["person_id"])
        if person is None:
            raise ValueError(f"No person {said['person_id']} in the diagram")
        name = full_name(person)
        if not name.strip():
            raise ValueError(f"Person {person['id']} in the diagram has no name")
        return {"name": name, "person_id": person["id"]}
    if clinician(said):
        return {"name": said.get("name", "").strip() or CLINICIAN, "person_id": None}
    raise ValueError(f"Who speaker {label} is was not said")


def names(voices: dict, people: list[dict]) -> dict[str, dict]:
    """Each speaker label to {name, person_id}, from what the person said
    each one is."""
    found = {p["id"]: p for p in people}
    return {label: voice(label, said, found) for label, said in voices.items()}


def side(said: dict) -> SpeakerType:
    return SpeakerType.Expert if clinician(said) else SpeakerType.Subject


def respoken(discussion: Discussion, voices: list[dict], people: list[dict]) -> None:
    """A recording's speakers said again after it was sent: each one's name,
    person and side as the send sets them, and the message's transcript
    written again from the session's own lines; the coach is not run again and
    the diagram is not touched (R-1030)."""
    found = {p["id"]: p for p in people}
    own = {s.id: s for s in discussion.speakers}
    for said in voices:
        said = dict(said)
        speaker = own.get(said.pop("id", None))
        if speaker is None:
            raise ValueError("No such speaker in this recording")
        one = voice(speaker.id, said, found)
        speaker.name, speaker.person_id, speaker.type = (
            one["name"],
            one["person_id"],
            side(said),
        )
    discussion.sent_in.attachment_text = written(
        [(s.speaker_id, s.text) for s in discussion.statements],
        {s.id: s.name for s in discussion.speakers},
        discussion.title,
        discussion.discussion_date,
    )


def turns(utterances: list[dict]) -> list[tuple[str, str]]:
    """Each turn of talk as (speaker label, words): one speaker's consecutive
    utterances are one turn. The text the coach reads and the recording's own
    session are both built from these (R-1017)."""
    out: list[tuple[str, list[str]]] = []
    for utterance in utterances:
        if out and out[-1][0] == utterance["speaker"]:
            out[-1][1].append(utterance["text"])
        else:
            out.append((utterance["speaker"], [utterance["text"]]))
    return [(label, " ".join(said)) for label, said in out]


def written(talk: list[tuple], named: dict, title: str, date: datetime.date) -> str:
    """The recording as the text the coach reads: a heading, then each turn of
    talk under its speaker's name."""
    unnamed = {label for label, _ in talk} - set(named)
    if unnamed:
        raise ValueError(f"Who speaker {', '.join(sorted(unnamed))} is was not said")
    speakers = ", ".join(dict.fromkeys(named[label] for label, _ in talk))
    head = (
        f"Recording: {title}\n"
        f"Recorded on {date.day} {date:%B %Y}.\n"
        f"Speakers: {speakers}."
    )
    return "\n\n".join([head, *(f"{named[label]}\n{said}" for label, said in talk)])


class Transcript(Written):
    """A recording's transcript as the message's attachment, which also keeps
    the recording's turns of talk as a session of their own once the message
    is stored (R-1017)."""

    def __init__(self, recording: "Recording", text: str):
        super().__init__(recording.title, text)
        self.recording = recording

    def keep(self, discussion: Discussion, said: Statement) -> None:
        db.session.add(self.recording.session(discussion, said))


class Recording:
    """A recording a message carries, from the message's form: the transcript
    id, who each speaker is, and the title and date it is kept under."""

    def __init__(self, form):
        self.id = form["transcription"]
        self.voices = json.loads(form["voices"])
        self.title = form.get("title", "").strip()
        if not self.title:
            raise ValueError("A recording needs a title")
        if not form.get("date"):
            raise ValueError("A recording needs a date")
        self.date = datetime.date.fromisoformat(form["date"])

    def read(self, diagram: Diagram, user_id: int) -> Written:
        """The finished transcript as the message's attachment; one not
        finished is refused before anything is stored."""
        data = fetched(self.id, user_id, diagram.id)
        if data["status"] != Status.Completed:
            raise Conflict(UNFINISHED)
        self.seconds = data["audio_duration"]
        self.named = names(self.voices, diagram.get_diagram_data().people)
        self.talk = turns(data.get("utterances") or [])
        return Transcript(
            self,
            written(
                self.talk,
                {label: one["name"] for label, one in self.named.items()},
                self.title,
                self.date,
            ),
        )

    def session(self, discussion: Discussion, said: Statement) -> Discussion:
        """The recording's own session on the same diagram for the same user,
        sent in `said`: one speaker per voice, each clinician an expert and
        everyone else a subject, and one line per turn of talk, in order. It
        has no chat speakers: it is no conversation with the coach (R-1017,
        R-1008, R-1009)."""
        speakers = {
            label: Speaker(
                name=one["name"],
                person_id=one["person_id"],
                type=side(self.voices[label]),
            )
            for label, one in self.named.items()
        }
        return Discussion(
            user_id=discussion.user_id,
            diagram_id=discussion.diagram_id,
            kind=DiscussionKind.Recording,
            title=self.title,
            title_set_by_user=True,
            discussion_date=self.date,
            sent_in=said,
            speakers=list(speakers.values()),
            statements=[
                Statement(
                    text=words,
                    speaker=speakers[label],
                    order=at,
                    kind=StatementKind.Turn,
                )
                for at, (label, words) in enumerate(self.talk, start=1)
            ],
        )

    def done(self, diagram_id: int, turn_id: str) -> None:
        """After the statement is stored: one import record, and AssemblyAI's
        copy deleted."""
        recorded(
            diagram_id,
            turn_id,
            {
                "outcome": Outcome.Imported,
                "title": self.title,
                "seconds": self.seconds,
                "speakers": [
                    {"label": label, **one} for label, one in self.named.items()
                ],
            },
        )
        removed(self.id, diagram_id, turn_id)
