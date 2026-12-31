"""An unsent recording on Postgres, the database production runs: two requests
on one row take turns. SQLite has no row locks, so only Postgres shows it.

Invented names and words only.
"""

import datetime
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from btcopilot import transcription, turnlog, turns, unsent
from btcopilot.extensions import db
from btcopilot.metered import Metered
from btcopilot.models import ModelCall, RecordingState, Statement, UnsentRecording
from btcopilot.models.modelcall import Purpose
from btcopilot.tests.integration.test_turnlock import flask_app  # noqa: F401
from btcopilot.tests.test_recordings import family, service  # noqa: F401
from btcopilot.tests.test_recordingsession import other_client

pytestmark = pytest.mark.integration

# Under the lock timeout of the test's database.
MEET_S = 2


@pytest.fixture
def row(family) -> UnsentRecording:
    found = UnsentRecording.query.one()
    found.voices = {
        "A": {"clinician": True},
        "B": {"person_id": 1},
        "C": {"person_id": 2},
    }
    db.session.commit()
    unsent.audio(found).write_bytes(b"sound")
    return found


@pytest.fixture
def devices(flask_app, test_user):
    flask_app.config["WTF_CSRF_METHODS"] = []
    return [other_client(flask_app, test_user) for _ in range(2)]


@pytest.fixture
def sends(discussion, row, devices, monkeypatch):
    """The recording sent from each device as a message of its own. The
    session's own guard is off, so the row's lock is all that holds."""
    monkeypatch.setattr(turnlog, "start", lambda *_: True)
    monkeypatch.setattr(turns, "enqueue", lambda *_, **__: None)
    discussion.chat_user_speaker_id, discussion.chat_ai_speaker_id = (
        speaker.id for speaker in discussion.speakers
    )
    url = f"/app/sessions/{discussion.id}/statements"
    body = {"statement": "", "recording": str(row.id)}
    db.session.commit()
    return [
        lambda device=device: device.post(
            url, data=dict(body), content_type="multipart/form-data"
        ).status_code
        for device in devices
    ]


def meeting(monkeypatch, owner, name: str) -> None:
    """Two calls of `name` wait for each other, so without a lock both are
    past every check; one alone goes on after a wait."""
    call = getattr(owner, name)
    both = threading.Barrier(2)

    def met(*args, **kwargs):
        try:
            both.wait(MEET_S)
        except threading.BrokenBarrierError:
            pass
        return call(*args, **kwargs)

    monkeypatch.setattr(owner, name, met)


def together(calls) -> list:
    db.session.commit()
    with ThreadPoolExecutor(len(calls)) as pool:
        return [f.result() for f in [pool.submit(call) for call in calls]]


def test_two_stops_together_start_one_transcript(row, devices, service, monkeypatch):
    # R-1055
    row.state = RecordingState.Recording
    row.transcript_id = None
    url = f"/app/recordings/{row.id}"
    meeting(monkeypatch, unsent, "claim")
    answers = together(
        [
            lambda device=device: device.patch(url, json={"state": "stopped"})
            for device in devices
        ]
    )
    assert [a.status_code for a in answers] == [200, 200]
    assert len(service.asked()) == 1
    db.session.expire_all()
    assert (row.state, row.transcript_id) == (RecordingState.Transcribing, "t1")


def test_two_sends_together_store_one_message(sends, service, monkeypatch):
    # R-1055, R-1058
    meeting(monkeypatch, transcription.Transcript, "keep")
    assert sorted(together(sends)) == [202, 404]
    assert Statement.query.filter_by(attachment_name="First meeting").count() == 1
    assert UnsentRecording.query.count() == 0


def test_two_reads_of_a_finished_transcript_together_charge_it_once(
    row, devices, service, monkeypatch
):
    # R-1022
    row.state = RecordingState.Transcribing
    url = f"/app/recordings/{row.id}"
    meeting(monkeypatch, service, "get")
    monkeypatch.setattr(transcription.requests, "get", service.get)
    meeting(monkeypatch, Metered, "transcribed")
    answers = together([lambda device=device: device.get(url) for device in devices])
    assert [a.get_json()["state"] for a in answers] == ["transcribed"] * 2
    assert ModelCall.query.filter_by(purpose=Purpose.Transcribe).count() == 1


def test_a_send_as_the_recording_expires_goes_through(
    flask_app, row, sends, service, monkeypatch
):
    # R-1055, R-1059
    row.expires_at = datetime.datetime.utcnow() - datetime.timedelta(seconds=1)
    sending = threading.Event()
    keep = transcription.Transcript.keep

    def slow(self, *args):
        keep(self, *args)
        sending.set()
        threading.Event().wait(MEET_S)

    monkeypatch.setattr(transcription.Transcript, "keep", slow)

    def expiry() -> int:
        assert sending.wait(MEET_S)
        with flask_app.app_context():
            return unsent.expire()

    assert together([sends[0], expiry]) == [202, 0]
    assert Statement.query.filter_by(attachment_name="First meeting").count() == 1
    assert UnsentRecording.query.count() == 0
