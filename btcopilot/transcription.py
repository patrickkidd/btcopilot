"""Transcribing a recording at AssemblyAI, from this server. The browser never
holds the account key (R-0348): the audio comes here and goes on, the
transcript is read back through here, and once a message carries it the
transcript is written out as the message's attachment text, the way a text
file's is (R-1011, R-1016), and deleted at AssemblyAI."""

import datetime
import enum
import io
import os
import re
import subprocess
from pathlib import Path
from time import monotonic

import requests
from werkzeug.exceptions import Conflict, Gone, NotFound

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
    UnsentRecording,
    RecordingState,
)
from btcopilot.models.modelcall import ModelCall, Purpose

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
MAX_BYTES = 500_000_000
TOO_BIG = "That recording is over 500 MB; the app takes recordings up to 500 MB."
UNFINISHED = "That recording is not transcribed yet."
GONE = "AssemblyAI no longer has that recording's transcript."
# How long one read of a transcript waits on AssemblyAI; the page asks again.
WAIT_S = 30
# The most transcripts AssemblyAI lists in one answer.
PAGE = 200
# How long a recording's upload may take in all; with the waits below, one that
# fails has failed before its row may be taken up by another Stop.
UPLOAD_S = 8 * 60
# How long to connect or stall, then how long to wait for the answer.
ANSWER_S = (WAIT_S, 60)
# How long joining a recording's parts may take in all.
JOIN_S = 8 * 60
# The files a recorder makes; a playlist, which could name other files, is none.
RECORDED = "matroska,webm,mov,mp4,m4a,ogg,wav,mp3,aac,flac"
# Every part is decoded to this before they are encoded as one.
PLAIN = ["-f", "s16le", "-ar", "48000", "-ac", "1"]
CLINICIAN = "The clinician"


class NotConfigured(ValueError):
    """No transcription key on this server, said where the reader can see it."""


class Lost(Exception):
    """AssemblyAI no longer has the transcript."""


class Unjoined(Exception):
    """No part of the recording gives any sound."""


class Outcome(enum.StrEnum):
    """How a recording's import ended, in its import record."""

    Imported = "imported"
    Untranscribed = "not transcribed"
    Undeleted = "not deleted at AssemblyAI"
    Unread = "part not read"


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


class Upload(io.FileIO):
    """A recording's file on its way out, which stops when its time is up."""

    def __init__(self, path):
        super().__init__(path)
        self.until = monotonic() + UPLOAD_S

    def check(self) -> None:
        if monotonic() > self.until:
            raise requests.Timeout(f"The upload took over {UPLOAD_S} seconds")

    def read(self, size: int = -1) -> bytes:
        self.check()
        return super().read(size)


def join(paths: list[Path], into: Path) -> list[Path]:
    """A recording's parts, each decoded as far as it can be read, encoded one
    after the other as one Ogg Opus file; returns the parts that gave no
    sound."""
    until = monotonic() + JOIN_S
    ffmpeg = ["ffmpeg", "-nostdin", "-v", "error"]
    opus = ["-c:a", "libopus", "-b:a", "64k", "-f", "ogg", "-y", f"file:{into}"]
    unread = []
    with subprocess.Popen(
        [*ffmpeg, *PLAIN, "-i", "pipe:0", *opus], stdin=subprocess.PIPE
    ) as encoder:
        try:
            for path in paths:
                source = ["-format_whitelist", RECORDED, "-i", f"file:{path}"]
                decoded = subprocess.run(
                    [*ffmpeg, "-progress", "pipe:2", *source]
                    + ["-map", "0:a:0", *PLAIN, "pipe:1"],
                    stdout=encoder.stdin,
                    stderr=subprocess.PIPE,
                    timeout=until - monotonic(),
                )
                # an error is a part cut off; a signal is ffmpeg itself killed
                if decoded.returncode < 0:
                    decoded.check_returncode()
                written = re.findall(rb"^total_size=(\d+)", decoded.stderr, re.M)
                if not written or int(written[-1]) == 0:
                    unread.append(path)
            if len(unread) == len(paths):
                raise Unjoined("No part of the recording gives any sound")
            encoder.stdin.close()
            if encoder.wait(until - monotonic()):
                raise subprocess.CalledProcessError(encoder.returncode, encoder.args)
        finally:
            encoder.kill()
    return unread


def taken_up(asked: Path) -> str | None:
    """The transcript already made for the upload address kept in `asked`, when
    the answer to its request never came; that exact address, or None. One that
    failed there is none."""
    if not asked.exists():
        return None
    address = asked.read_text()
    page = {"limit": PAGE}
    while True:
        answer = requests.get(
            f"{_service()}/transcript", headers=_headers(), timeout=WAIT_S, params=page
        )
        answer.raise_for_status()
        listed = answer.json()["transcripts"]
        if not listed:
            return None
        for made in listed:
            if made["audio_url"] == address and made["status"] != Status.Error:
                return made["id"]
        page["before_id"] = listed[-1]["id"]


def start(path: Path, asked: Path) -> str:
    """Upload the audio file and ask for a transcript with the speakers told
    apart; returns the transcript id to poll. The address of the upload is kept
    in `asked` first, for `taken_up`. Out of time, nothing is asked for."""
    headers = _headers()
    with Upload(path) as audio:
        put = requests.post(
            f"{_service()}/upload", headers=headers, data=audio, timeout=ANSWER_S
        )
        put.raise_for_status()
        audio.check()
    address = put.json()["upload_url"]
    asked.write_text(address)
    answer = requests.post(
        f"{_service()}/transcript",
        headers=headers,
        timeout=ANSWER_S,
        json={
            "audio_url": address,
            "speech_models": [MODEL],
            "speaker_labels": True,
            # this model writes "um" and "uh" down unless told not to
            "disfluencies": False,
        },
    )
    answer.raise_for_status()
    return answer.json()["id"]


def fetched(transcript_id: str) -> dict:
    """AssemblyAI's transcript as it stands; one it no longer has is Lost."""
    answer = requests.get(
        f"{_service()}/transcript/{transcript_id}", headers=_headers(), timeout=WAIT_S
    )
    if answer.status_code == 400 and UNKNOWN in answer.json()["error"]:
        raise Lost(GONE)
    answer.raise_for_status()
    data = answer.json()
    if data.get("text") == DELETED and not data.get("utterances"):
        raise Lost(GONE)
    return data


def charged(data: dict, transcript_id: str, user_id: int, diagram_id: int) -> None:
    """A completed transcript charged to `user_id` once, however often it is
    read back, at the price of the model asked for; one that names another
    model is taken all the same, and an import record says so (R-1022). The
    caller holds the recording's row, so two readers never both charge it."""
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


def delete(transcript_id: str) -> None:
    answer = requests.delete(
        f"{_service()}/transcript/{transcript_id}", headers=_headers(), timeout=WAIT_S
    )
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


def expired(row: UnsentRecording) -> str:
    return f"That recording expired on {row.expires_at.day} {row.expires_at:%B %Y}."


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
    the recording's turns of talk as a session of their own, and deletes the
    unsent row, in the commit that stores the message (R-1017, R-1058)."""

    def __init__(self, recording: "Recording", text: str):
        super().__init__(recording.title, text)
        self.recording = recording

    def keep(self, discussion: Discussion, said: Statement) -> None:
        db.session.add(self.recording.session(discussion, said))
        db.session.delete(self.recording.row)


class Recording:
    """A recording a message carries, from the message's form: the id of its
    unsent row, which holds the transcript, who each speaker is, and the
    title and date it is kept under (R-1022)."""

    def __init__(self, form):
        self.id = int(form["recording"])

    def hold(self) -> None:
        """Its row locked until the message is stored, so two sends of one
        recording take turns."""
        self.row = UnsentRecording.locked(self.id)

    def read(self, diagram: Diagram, user_id: int) -> Written:
        """The finished transcript as the message's attachment; one not
        finished, expired or not this user's on this diagram is refused
        before anything is stored."""
        row = self.row
        if row is None or row.user_id != user_id or row.diagram_id != diagram.id:
            raise NotFound("No such recording")
        if row.state == RecordingState.Expired:
            raise Gone(expired(row))
        if row.state != RecordingState.Transcribed:
            raise Conflict(UNFINISHED)
        self.voices = row.voices or {}
        self.title = (row.title or "").strip()
        if not self.title:
            raise ValueError("A recording needs a title")
        if not row.recorded_on:
            raise ValueError("A recording needs a date")
        self.date = row.recorded_on
        self.seconds = row.seconds
        self.named = names(self.voices, diagram.get_diagram_data().people)
        self.talk = turns(row.utterances or [])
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
        """After the statement is stored: one import record."""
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
