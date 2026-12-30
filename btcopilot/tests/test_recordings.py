"""A recording sent in the chat: the audio goes on to AssemblyAI from this
server, any user who may write to the diagram transcribes, the app suggests
who each speaker is from what was said, and the message carries the
transcript written out as text, stored and read exactly as a text file's
(R-1008 to R-1012, R-1016). AssemblyAI and the model are stood in for here.

Invented names and words only.
"""

import datetime
import io
from decimal import Decimal

import anthropic
import httpx
import pytest
import requests
from werkzeug.exceptions import Conflict

import btcopilot
from btcopilot import diagramjson, transcription
from btcopilot.extensions import db
from btcopilot.llmutil import GEMINI_RESPONSE_MODEL, Parsed, Served, Spent, Unreadable
from btcopilot.models import (
    Diagram,
    ModelCall,
    Observation,
    ObservationKind,
    Statement,
    TokenMeter,
)
from btcopilot.models.modelcall import Purpose
from btcopilot.pricing import heard
from btcopilot.schema import Person, PersonKind, asdict
from btcopilot.speakers import Guess, Guesses, Who
from btcopilot.tests.conftest import Model, csrf_token, said
from btcopilot.tests.test_turnhistory import coach

KEY = "secret-key"
UTTERANCES = [
    {"speaker": "A", "text": "What brings you both in today?"},
    {"speaker": "B", "text": "Hugh and I keep fighting about his mother."},
    {"speaker": "B", "text": "It started when she moved in."},
    {"speaker": "C", "text": "That's not how I remember it, Ada."},
    {"speaker": "A", "text": "Tell me more."},
]
DONE = {
    "status": "completed",
    "text": " ".join(u["text"] for u in UTTERANCES),
    "utterances": UTTERANCES,
    "speech_model_used": transcription.MODEL,
    "audio_duration": 1800,
}
UPLOAD = "5b1d9a7c3e2f40618d7a6b5c4e3f2a1b"


class Answer:
    def __init__(self, body, status_code=200):
        self.body = body
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code}")

    def json(self):
        return self.body


class Service:
    """AssemblyAI as this server calls it, each call written down."""

    def __init__(self, body=DONE, deletes=True):
        self.body = body
        self.status_code = 200
        self.deletes = deletes
        self.calls = []

    def post(self, url, headers, data=None, json=None):
        self.calls.append(("post", url, headers["authorization"], data.read() if data else json))
        if url.endswith("/upload"):
            return Answer({"upload_url": "u://1"})
        return Answer({"id": f"t{len(self.asked())}"})

    def asked(self) -> list[dict]:
        """What each transcript was asked for with."""
        return [body for _, url, _, body in self.calls if url.endswith("/transcript")]

    def get(self, url, headers, timeout):
        self.calls.append(("get", url, headers["authorization"], None))
        return Answer(self.body, self.status_code)

    def delete(self, url, headers):
        self.calls.append(("delete", url, headers["authorization"], None))
        if not self.deletes:
            raise requests.ConnectionError("no answer")
        return Answer({})


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setenv("ASSEMBLYAI_API_KEY", KEY)
    monkeypatch.setattr(transcription, "_uploads", None)
    found = Service()
    for verb in ("post", "get", "delete"):
        monkeypatch.setattr(transcription.requests, verb, getattr(found, verb))
    return found


@pytest.fixture
def token(web):
    return csrf_token(web)


@pytest.fixture
def family(test_user):
    diagram = test_user.free_diagram
    data = diagram.get_diagram_data()
    data.people = [
        asdict(Person(id=1, name="Ada", last_name="Hale", gender=PersonKind.Female)),
        asdict(Person(id=2, name="Hugh", last_name="Hale", gender=PersonKind.Male)),
    ]
    data.lastItemId = 2
    diagram.set_diagram_data(data)
    db.session.commit()
    return diagram


def form(voices: str, **more) -> dict:
    return {
        "statement": "",
        "transcription": "t1",
        "voices": voices,
        "title": "First meeting",
        "date": "2026-10-12",
        **more,
    }


VOICES = '{"A": {"clinician": true}, "B": {"person_id": 1}, "C": {"person_id": 2}}'


def send(web, token, body: dict):
    return web.post(
        "/app/chat",
        data=body,
        content_type="multipart/form-data",
        headers={"X-CSRFToken": token},
    )


def words(model: Model) -> str:
    return "".join(
        b["text"] for b in model.histories[0][-1]["content"] if b["type"] == "text"
    )


def test_a_user_without_a_professional_licence_transcribes(web, token, service):
    # R-1010, R-0348
    started = web.post(
        "/app/transcriptions",
        data={"audio": (io.BytesIO(b"RIFF"), "uncle.m4a")},
        headers={"X-CSRFToken": token},
    )
    assert started.status_code == 202
    assert started.get_json() == {"id": "t1"}
    assert ("post", transcription.SERVICE + "/upload", KEY, b"RIFF") in service.calls
    asked = next(c for c in service.calls if c[1].endswith("/transcript"))
    assert asked[3]["speaker_labels"] is True


def upload(web, token, **more):
    return web.post(
        "/app/transcriptions",
        data={"audio": (io.BytesIO(b"RIFF"), "uncle.m4a"), **more},
        headers={"X-CSRFToken": token},
    )


def test_the_request_names_the_model_and_its_price_is_known(web, token, service):
    # R-1022
    upload(web, token)
    assert [asked["speech_models"] for asked in service.asked()] == [["assemblyai-stt-3-7"]]
    assert heard(transcription.MODEL, 3600) == Decimal("0.23")


def test_the_transcript_is_asked_for_without_filler_words(web, token, service):
    # R-1022
    upload(web, token)
    assert [asked["disfluencies"] for asked in service.asked()] == [False]


def test_the_same_upload_sent_again_starts_one_transcript(web, token, service):
    # R-1022
    first = upload(web, token, upload_id=UPLOAD)
    again = upload(web, token, upload_id=UPLOAD)
    assert (first.get_json(), again.get_json()) == ({"id": "t1"}, {"id": "t1"})
    assert len(service.asked()) == 1
    other = upload(web, token, upload_id=UPLOAD[::-1])
    assert other.get_json() == {"id": "t2"}


def test_an_upload_still_being_started_is_not_started_twice(
    web, token, service, monkeypatch, test_user
):
    # R-1022
    start = transcription.start

    def slow(audio):
        with pytest.raises(Conflict):
            transcription.started(audio, test_user.id, UPLOAD)
        return start(audio)

    monkeypatch.setattr(transcription, "start", slow)
    assert upload(web, token, upload_id=UPLOAD).get_json() == {"id": "t1"}
    assert len(service.asked()) == 1


def test_an_upload_assemblyai_did_not_take_is_started_when_sent_again(
    web, token, service, monkeypatch
):
    # R-1022
    start = transcription.start

    def cut(audio):
        raise requests.ConnectionError("no answer")

    monkeypatch.setattr(transcription, "start", cut)
    assert upload(web, token, upload_id=UPLOAD).status_code == 500
    monkeypatch.setattr(transcription, "start", start)
    assert upload(web, token, upload_id=UPLOAD).get_json() == {"id": "t1"}


class FakeRedis:
    """Only what the uploads ask of Redis, each write written down."""

    def __init__(self):
        self.held = {}
        self.calls = []

    def set(self, key, value, ex, nx=False):
        self.calls.append((key, value, ex))
        if nx and key in self.held:
            return None
        self.held[key] = value.encode()
        return True

    def get(self, key):
        return self.held.get(key)

    def delete(self, key):
        self.held.pop(key, None)


def test_what_an_upload_started_is_kept_in_redis_for_a_day(
    web, token, service, monkeypatch, test_user
):
    # R-1022
    fake = FakeRedis()
    monkeypatch.setattr(transcription, "_uploads", transcription.RedisUploads(fake))
    upload(web, token, upload_id=UPLOAD)
    assert upload(web, token, upload_id=UPLOAD).get_json() == {"id": "t1"}
    key = f"upload:{test_user.id}:{UPLOAD}"
    assert fake.calls == [(key, "", 300), (key, "t1", 86400), (key, "", 300)]
    assert len(service.asked()) == 1


def test_a_user_who_may_only_read_the_diagram_does_not_transcribe(
    web, token, service, test_user, test_user_2
):
    # R-1008
    shared = Diagram(user_id=test_user_2.id, name="Shared", data=diagramjson.dumps({}))
    db.session.add(shared)
    db.session.commit()
    shared.grant_access(test_user, btcopilot.ACCESS_READ_ONLY, _commit=True)
    refused = web.post(
        f"/app/transcriptions?diagram_id={shared.id}",
        data={"audio": (io.BytesIO(b"RIFF"), "uncle.m4a")},
        headers={"X-CSRFToken": token},
    )
    assert refused.status_code == 403
    assert service.calls == []


def test_a_recording_over_the_size_limit_is_refused_and_not_sent(
    web, token, service, monkeypatch
):
    # R-1008
    monkeypatch.setattr(transcription, "MAX_BYTES", 10)
    refused = web.post(
        "/app/transcriptions",
        data={"audio": (io.BytesIO(b"R" * 100), "long.m4a")},
        headers={"X-CSRFToken": token},
    )
    assert refused.status_code == 413
    assert transcription.TOO_BIG in refused.get_data(as_text=True)
    assert service.calls == []


def test_a_finished_transcript_carries_its_length_and_price_and_is_charged_once(
    web, test_user, service
):
    # R-0348
    read = web.get("/app/transcriptions/t1").get_json()
    web.get("/app/transcriptions/t1")
    assert (read["status"], read["audio_seconds"], read["price"]) == ("completed", 1800, 0.115)
    assert [u["speaker"] for u in read["utterances"]] == ["A", "B", "B", "C", "A"]
    rows = ModelCall.query.filter_by(purpose=Purpose.Transcribe).all()
    assert [(r.user_id, r.turn_id, r.model, r.cost_usd) for r in rows] == [
        (test_user.id, "t1", "assemblyai-stt-3-7", Decimal("0.115"))
    ]
    assert Observation.query.count() == 0


@pytest.mark.parametrize("model", ["assemblyai-stt-4", None])
def test_a_transcript_from_a_model_not_asked_for_is_handed_over_and_written_down(
    web, test_user, service, model
):
    # R-1022
    service.body = dict(DONE, speech_model_used=model)
    read = web.get("/app/transcriptions/t1").get_json()
    web.get("/app/transcriptions/t1")
    assert (read["status"], read["price"], len(read["utterances"])) == ("completed", 0.115, 5)
    row = Observation.query.one()
    assert (row.kind, row.turn_id, row.diagram_id) == (
        ObservationKind.Import,
        "t1",
        test_user.free_diagram_id,
    )
    assert row.detail == {
        "transcript": "t1",
        "reason": f"transcribed by {model}, asked for assemblyai-stt-3-7",
    }
    assert ModelCall.query.one().cost_usd == Decimal("0.115")


@pytest.mark.parametrize(
    "status_code, body",
    [
        (400, {"error": "Transcript lookup error, transcript id not found"}),
        (
            200,
            {
                "status": "completed",
                "text": "Deleted by user.",
                "utterances": None,
                "speech_model_used": None,
                "audio_duration": 150,
            },
        ),
    ],
)
def test_a_transcript_assemblyai_no_longer_has_is_gone_and_charges_nothing(
    web, token, service, family, status_code, body
):
    # R-1022
    service.status_code, service.body = status_code, body
    read = web.get("/app/transcriptions/t1")
    assert (read.status_code, read.get_data(as_text=True)) == (410, transcription.GONE)
    assert send(web, token, form(VOICES)).status_code == 410
    assert (ModelCall.query.count(), Statement.query.count()) == (0, 0)


@pytest.mark.parametrize("seconds", [0.5, 61.25, 7200])
def test_a_completed_transcript_always_carries_its_length_and_price(
    web, service, seconds
):
    # R-0348
    service.body = dict(DONE, audio_duration=seconds)
    read = web.get("/app/transcriptions/t1").get_json()
    assert read["status"] == "completed"
    assert isinstance(read["audio_seconds"], (int, float)) and read["audio_seconds"] == seconds
    assert isinstance(read["price"], float) and read["price"] > 0


def test_the_diagram_the_page_names_is_the_one_checked_and_charged(
    web, token, service, guessed, test_user
):
    # R-1008, R-0348
    other = Diagram(user_id=test_user.id, name="Second", data=diagramjson.dumps({}))
    db.session.add(other)
    db.session.commit()
    other.grant_access(test_user, btcopilot.ACCESS_READ_WRITE, _commit=True)
    guessed.guesses = []
    assert web.get(f"/app/transcriptions/t1?diagram_id={other.id}").status_code == 200
    web.post(
        f"/app/recordings/voices?diagram_id={other.id}",
        json={"utterances": UTTERANCES},
        headers={"X-CSRFToken": token},
    )
    rows = ModelCall.query.filter_by(purpose=Purpose.Transcribe).order_by(ModelCall.id).all()
    assert [r.diagram_id for r in rows] == [other.id, other.id]
    assert other.id != test_user.free_diagram_id


def test_a_transcript_still_running_has_no_length_or_price(web, service):
    # R-0348
    service.body = {"status": "processing", "audio_duration": None}
    read = web.get("/app/transcriptions/t1").get_json()
    assert (read["utterances"], read["audio_seconds"], read["price"]) == (None, None, None)


def test_assemblyai_refusing_a_read_does_not_say_the_transcript_is_gone(web, service):
    # R-1022
    service.status_code, service.body = 400, {"error": "Your account is on hold"}
    assert web.get("/app/transcriptions/t1").status_code == 500


def test_a_transcription_that_fails_at_assemblyai_is_observed_once(web, service):
    # R-1008
    service.body = {"status": "error", "error": "Audio file has no sound"}
    read = web.get("/app/transcriptions/t1").get_json()
    web.get("/app/transcriptions/t1")
    assert read["error"] == "Audio file has no sound"
    rows = Observation.query.filter_by(turn_id="t1").all()
    assert [(r.kind, r.detail) for r in rows] == [
        (
            ObservationKind.Import,
            {
                "outcome": "not transcribed",
                "transcript": "t1",
                "error": "Audio file has no sound",
            },
        )
    ]


def deletes(service) -> list[str]:
    return [url for verb, url, _, _ in service.calls if verb == "delete"]


def test_a_failed_transcription_is_deleted_at_assemblyai_once(web, service):
    # R-0348
    service.body = {"status": "error", "error": "Audio file has no sound"}
    web.get("/app/transcriptions/t1")
    web.get("/app/transcriptions/t1")
    assert deletes(service) == [transcription.SERVICE + "/transcript/t1"]


def test_a_failed_transcription_whose_delete_fails_is_recorded_and_still_answers(
    web, service
):
    # R-0348
    service.body = {"status": "error", "error": "Audio file has no sound"}
    service.deletes = False
    read = web.get("/app/transcriptions/t1")
    assert read.status_code == 200
    rows = Observation.query.filter_by(turn_id="t1").order_by(Observation.id).all()
    assert [(r.kind, r.detail["outcome"]) for r in rows] == [
        (ObservationKind.Import, "not transcribed"),
        (ObservationKind.Import, "not deleted at AssemblyAI"),
    ]


def test_a_recording_removed_before_it_is_sent_is_deleted_at_assemblyai(
    web, token, service
):
    # R-0348
    gone = web.delete("/app/transcriptions/t1", headers={"X-CSRFToken": token})
    assert (gone.status_code, gone.get_data()) == (204, b"")
    assert deletes(service) == [transcription.SERVICE + "/transcript/t1"]
    assert Observation.query.count() == 0


def test_a_removal_whose_delete_fails_is_recorded_and_still_answers(
    web, token, service, test_user
):
    # R-0348
    service.deletes = False
    gone = web.delete("/app/transcriptions/t1", headers={"X-CSRFToken": token})
    assert gone.status_code == 204
    row = Observation.query.one()
    assert (row.kind, row.turn_id, row.diagram_id) == (
        ObservationKind.Import,
        "t1",
        test_user.free_diagram_id,
    )
    assert row.detail == {
        "outcome": "not deleted at AssemblyAI",
        "transcript": "t1",
        "error": "no answer",
    }


def test_only_a_user_who_may_write_removes_a_recording(
    web, token, service, test_user, test_user_2
):
    # R-1008
    shared = Diagram(user_id=test_user_2.id, name="Shared", data=diagramjson.dumps({}))
    db.session.add(shared)
    db.session.commit()
    shared.grant_access(test_user, btcopilot.ACCESS_READ_ONLY, _commit=True)
    refused = web.delete(
        f"/app/transcriptions/t1?diagram_id={shared.id}", headers={"X-CSRFToken": token}
    )
    assert refused.status_code == 403
    assert deletes(service) == []


def test_the_text_names_a_clinician_and_two_people_and_joins_one_speakers_lines():
    # R-1008, R-1011
    named = transcription.names(
        {"A": {"clinician": True}, "B": {"person_id": 1}, "C": {"person_id": 2}},
        [{"id": 1, "name": "Ada", "last_name": "Hale"}, {"id": 2, "name": "Hugh", "last_name": "Hale"}],
    )
    text = transcription.written(
        transcription.turns(UTTERANCES),
        {label: one["name"] for label, one in named.items()},
        "First meeting",
        datetime.date(2026, 10, 12),
    )
    assert text == (
        "Recording: First meeting\n"
        "Recorded on 12 October 2026.\n"
        "Speakers: The clinician, Ada Hale, Hugh Hale.\n\n"
        "The clinician\nWhat brings you both in today?\n\n"
        "Ada Hale\nHugh and I keep fighting about his mother. It started when she moved in.\n\n"
        "Hugh Hale\nThat's not how I remember it, Ada.\n\n"
        "The clinician\nTell me more."
    )


def test_the_text_of_a_recording_with_no_clinician():
    # R-1009, R-1010
    named = transcription.names(
        {"A": {"person_id": 1}, "B": {"person_id": 2}},
        [
            {"id": 1, "name": "Ada", "last_name": None},
            {"id": 2, "name": "Rory", "last_name": "Hale"},
        ],
    )
    text = transcription.written(
        transcription.turns(
            [{"speaker": "A", "text": "Where were you born?"}, {"speaker": "B", "text": "Galway."}]
        ),
        {label: one["name"] for label, one in named.items()},
        "Rory",
        datetime.date(2026, 3, 1),
    )
    assert text.splitlines()[:3] == [
        "Recording: Rory",
        "Recorded on 1 March 2026.",
        "Speakers: Ada, Rory Hale.",
    ]
    assert "The clinician" not in text
    assert text.endswith("Ada\nWhere were you born?\n\nRory Hale\nGalway.")


def test_a_clinician_keeps_the_name_given_and_is_the_clinician_without_one():
    # R-1029
    named = transcription.names(
        {
            "A": {"clinician": True, "name": " Dr. Lena Ortiz "},
            "B": {"clinician": True},
        },
        [],
    )
    assert named == {
        "A": {"name": "Dr. Lena Ortiz", "person_id": None},
        "B": {"name": "The clinician", "person_id": None},
    }


def test_a_speaker_left_unnamed_or_a_person_not_in_the_diagram_is_refused():
    # R-1008
    with pytest.raises(ValueError):
        transcription.names({"A": {"person_id": 9}}, [{"id": 1, "name": "Ada"}])
    with pytest.raises(ValueError):
        transcription.names({"A": {"name": "  "}}, [])
    with pytest.raises(ValueError):
        transcription.names({"A": {"clinician": True, "name": 3}}, [])


def test_a_name_with_no_person_is_no_longer_a_speaker():
    # R-1028
    with pytest.raises(ValueError):
        transcription.names({"A": {"name": "Uncle Rory"}}, [])
    with pytest.raises(ValueError):
        transcription.written(
            transcription.turns(UTTERANCES), {"A": "Ada"}, "x", datetime.date(2026, 1, 1)
        )


def test_a_recording_is_stored_as_a_text_files_attachment_and_the_coach_reads_it(
    web, token, service, family, monkeypatch
):
    # R-1011, R-1016
    model = coach(monkeypatch, Model(said("Thank you.")))
    sent = send(web, token, form(VOICES))
    assert sent.status_code == 202, sent.get_data(as_text=True)
    body = sent.get_json()
    stored = Statement.query.filter(Statement.attachment_name.isnot(None)).one()
    assert (body["attachment_name"], stored.attachment_name) == ("First meeting", "First meeting")
    assert stored.attachment_text == body["attachment_text"]
    assert stored.attachment_text.startswith("Recording: First meeting\nRecorded on 12 October 2026.")
    assert words(model).endswith(
        "From the file First meeting (enter every person and every dated event in it, "
        "births too, before you reply):\n" + stored.attachment_text
    )


def test_a_recording_not_yet_transcribed_is_refused_and_nothing_is_stored(
    web, token, service, family
):
    # R-1011
    service.body = {"status": "processing", "audio_duration": None}
    refused = send(web, token, form(VOICES))
    assert refused.status_code == 409
    assert transcription.UNFINISHED in refused.get_data(as_text=True)
    assert Statement.query.count() == 0


def test_assemblyais_copy_is_deleted_after_the_statement_is_stored(
    web, token, service, family, monkeypatch
):
    # R-0348
    coach(monkeypatch, Model(said("Thank you.")))
    send(web, token, form(VOICES))
    assert service.calls[-1] == ("delete", transcription.SERVICE + "/transcript/t1", KEY, None)
    assert Statement.query.filter(Statement.attachment_name.isnot(None)).count() == 1


def test_a_try_again_of_a_stored_recording_hands_back_its_words_and_reads_nothing(
    web, token, service, family, monkeypatch
):
    # R-0182, R-1011
    coach(monkeypatch, Model(said("Thank you.")))
    turn = "0f3c9a2e41b84d6a9c5e7f1a2b3c4d5e"
    first = send(web, token, form(VOICES, turn_id=turn))
    calls = len(service.calls)
    again = send(web, token, form(VOICES, turn_id=turn))
    assert (first.status_code, again.status_code) == (202, 202), again.get_data(as_text=True)
    assert again.get_json()["statement_id"] == first.get_json()["statement_id"]
    assert len(service.calls) == calls
    assert Statement.query.filter(Statement.attachment_name.isnot(None)).count() == 1
    assert Observation.query.filter_by(kind=ObservationKind.Import).count() == 1


def test_a_failed_delete_is_observed_and_the_message_still_goes(
    web, token, service, family, monkeypatch
):
    # R-0348
    coach(monkeypatch, Model(said("Thank you.")))
    service.deletes = False
    sent = send(web, token, form(VOICES))
    assert sent.status_code == 202
    rows = Observation.query.filter_by(turn_id=sent.get_json()["turn_id"]).all()
    assert [(r.kind, r.detail["outcome"]) for r in rows] == [
        (ObservationKind.Import, "imported"),
        (ObservationKind.Import, "not deleted at AssemblyAI"),
    ]
    assert (rows[1].detail["transcript"], rows[1].detail["error"]) == ("t1", "no answer")
    assert not Observation.query.filter_by(kind=ObservationKind.TurnFailed).count()


def test_the_import_leaves_one_record_of_who_each_speaker_was_said_to_be(
    web, token, service, family, monkeypatch
):
    # R-1011
    coach(monkeypatch, Model(said("Thank you.")))
    sent = send(web, token, form(VOICES))
    row = Observation.query.filter_by(kind=ObservationKind.Import).one()
    assert (row.turn_id, row.diagram_id) == (sent.get_json()["turn_id"], family.id)
    assert row.detail == {
        "outcome": "imported",
        "title": "First meeting",
        "seconds": 1800,
        "speakers": [
            {"label": "A", "name": "The clinician", "person_id": None},
            {"label": "B", "name": "Ada Hale", "person_id": 1},
            {"label": "C", "name": "Hugh Hale", "person_id": 2},
        ],
    }


@pytest.fixture
def guessed(monkeypatch):
    """The suggestion call, answering with `answer.guesses`; each prompt kept."""

    class Answered:
        guesses: list[Guess] = []
        names: list[str] = []
        prompts: list[str] = []
        models: list[str] = []

    def call(prompt, response_format, schema=None, limit=None, model=None):
        Answered.prompts.append(prompt)
        Answered.models.append(model)
        return Parsed(
            Guesses(speakers=Answered.guesses, names_heard=Answered.names),
            Spent(input=900, output=80),
            Served("claude-opus-5-5"),
        )

    monkeypatch.setattr("btcopilot.metered.gemini_structured_sync", call)
    monkeypatch.setattr("btcopilot.speakers.prompts", Prompts)
    return Answered


class Prompts:
    """The private fragment stood in for: CI runs on the open prompts."""

    @staticmethod
    def files():
        return Prompts

    @staticmethod
    def fragment(name):
        return f"<{name}>"


def voices(web, token) -> list[dict]:
    return web.post(
        "/app/recordings/voices",
        json={"utterances": UTTERANCES},
        headers={"X-CSRFToken": token},
    ).get_json()["voices"]


def resting(who, person_id, name, because, said_by) -> dict:
    return {
        "who": who,
        "person_id": person_id,
        "name": name,
        "because": because,
        "said_by": said_by,
        "stand_in": False,
    }


def stand_in(number: int) -> dict:
    return {
        "who": "new_person",
        "person_id": None,
        "name": f"Person {number}",
        "because": None,
        "said_by": None,
        "stand_in": True,
    }


def test_a_suggestion_needs_its_words_in_the_transcript_from_the_speaker_named(
    web, token, family, guessed, test_user
):
    # R-1008, R-1035
    guessed.guesses = [
        Guess("A", Who.Clinician, None, "What brings you both in today?", "A"),
        Guess("B", Who.Person, 1, "That's not how I remember it, Ada.", "C"),
        Guess("C", Who.Person, 2, "Hugh, you never listen", "B"),
    ]
    answered = voices(web, token)
    assert [(v["label"], v["said"], v["suggestion"]) for v in answered] == [
        ("A", "What brings you both in today?", resting("clinician", None, None, "What brings you both in today?", "A")),
        ("B", "Hugh and I keep fighting about his mother.", resting("person", 1, None, "That's not how I remember it, Ada.", "C")),
        ("C", "That's not how I remember it, Ada.", stand_in(1)),
    ]
    assert "1: Ada Hale" in guessed.prompts[0]
    assert guessed.models == [GEMINI_RESPONSE_MODEL]
    row = ModelCall.query.filter_by(purpose=Purpose.Transcribe).one()
    assert (row.user_id, row.diagram_id, row.input_tokens) == (test_user.id, family.id, 900)
    meter = TokenMeter.query.filter_by(user_id=test_user.id).one()
    assert (meter.input_tokens, meter.output_tokens) == (900, 80)


def test_every_speaker_gets_a_suggestion_and_a_stand_in_skips_a_number_taken(
    web, token, family, guessed
):
    # R-1035, R-1008
    data = family.get_diagram_data()
    data.people.append(asdict(Person(id=3, name="Person", last_name="1")))
    data.lastItemId = 3
    family.set_diagram_data(data)
    db.session.commit()
    guessed.guesses = [
        Guess("A", Who.Nobody, None, "", ""),
        Guess("B", Who.Person, 7, "Hugh and I keep fighting about his mother.", "B"),
    ]
    assert [v["suggestion"] for v in voices(web, token)] == [stand_in(2), stand_in(3), stand_in(4)]


def test_a_name_heard_is_kept_only_with_its_words_in_the_transcript(
    web, token, family, guessed
):
    # R-1035
    data = family.get_diagram_data()
    data.people[1]["name"] = None
    data.people[1]["last_name"] = None
    family.set_diagram_data(data)
    db.session.commit()
    guessed.guesses = [
        Guess("A", Who.NewPerson, None, "I'm Ruth", "A", "Ruth"),
        Guess("B", Who.Person, 2, "Hugh and I keep fighting", "B", "Ada"),
        Guess("C", Who.NewPerson, None, "remember it, Ada.", "C", "Ada"),
    ]
    assert [v["suggestion"] for v in voices(web, token)] == [
        stand_in(1),
        resting("person", 2, "Ada", "Hugh and I keep fighting", "B"),
        resting("new_person", None, "Ada", "remember it, Ada.", "C"),
    ]


def test_a_named_person_takes_no_name_and_a_clinician_keeps_the_one_heard(
    web, token, family, guessed
):
    # R-1035, R-1029
    guessed.guesses = [
        Guess("A", Who.Clinician, None, "What brings you both in today?", "A", " Dr. Lena Ortiz "),
        Guess("B", Who.Person, 1, "remember it, Ada.", "C", "Adeline"),
        Guess("C", Who.NewPerson, None, "remember it, Ada.", "C", "  "),
    ]
    assert [v["suggestion"] for v in voices(web, token)] == [
        resting("clinician", None, "Dr. Lena Ortiz", "What brings you both in today?", "A"),
        resting("person", 1, None, "remember it, Ada.", "C"),
        stand_in(1),
    ]


def test_the_names_heard_are_those_said_in_the_transcript(web, token, family, guessed):
    # R-1035
    guessed.names = ["Hugh", " ada ", "Rory Hale"]
    answered = web.post(
        "/app/recordings/voices",
        json={"utterances": UTTERANCES},
        headers={"X-CSRFToken": token},
    ).get_json()
    assert answered["names_heard"] == ["Hugh", "ada"]


def test_a_guess_rests_on_words_another_speaker_said(web, token, family, guessed):
    # R-1035
    guessed.guesses = [
        Guess("A", Who.Person, 2, "Hugh and I keep fighting", "A"),
        Guess("B", Who.NewPerson, None, "Tell me more", "B", "Rory"),
        Guess("C", Who.NewPerson, None, "a line no one said", "A", "Uma"),
    ]
    assert [v["suggestion"] for v in voices(web, token)] == [
        resting("person", 2, None, "Hugh and I keep fighting", "B"),
        resting("new_person", None, "Rory", "Tell me more", "A"),
        stand_in(1),
    ]


def test_the_answer_names_the_people_who_have_no_name(web, token, test_user, guessed):
    # R-1035
    diagram = test_user.free_diagram
    data = diagram.get_diagram_data()
    data.people = [
        asdict(Person(id=1, name="User")) | {"primary": True},
        asdict(Person(id=2, name=" ", last_name="")),
        asdict(Person(id=3, name="Hugh", last_name="Hale")),
        asdict(Person(id=4, name="User", last_name="Hale")),
        asdict(Person(id=5, name=None, last_name="Hale")),
    ]
    data.lastItemId = 5
    diagram.set_diagram_data(data)
    db.session.commit()
    answered = web.post(
        "/app/recordings/voices",
        json={"utterances": UTTERANCES},
        headers={"X-CSRFToken": token},
    ).get_json()
    assert answered["unnamed_person_ids"] == [1, 2]


@pytest.mark.parametrize(
    "failure, paid",
    [
        (Unreadable("not JSON", Served("claude-opus-5-5"), Spent(input=900)), 1),
        (anthropic.APIConnectionError(request=httpx.Request("POST", "https://model")), 0),
    ],
)
def test_the_speakers_come_under_stand_in_names_when_the_model_fails(
    web, token, family, monkeypatch, guessed, failure, paid
):
    # R-1022, R-1035
    def fails(*args, **kwargs):
        raise failure

    monkeypatch.setattr("btcopilot.metered.gemini_structured_sync", fails)
    answered = web.post(
        "/app/recordings/voices",
        json={"utterances": UTTERANCES},
        headers={"X-CSRFToken": token},
    )
    assert answered.status_code == 200
    assert answered.get_json()["voices"] == [
        {"label": "A", "said": "What brings you both in today?", "suggestion": stand_in(1)},
        {"label": "B", "said": "Hugh and I keep fighting about his mother.", "suggestion": stand_in(2)},
        {"label": "C", "said": "That's not how I remember it, Ada.", "suggestion": stand_in(3)},
    ]
    assert answered.get_json()["names_heard"] == []
    row = Observation.query.one()
    assert (row.kind, row.diagram_id) == (ObservationKind.TurnFailed, family.id)
    assert row.detail["reason"] == f"speaker suggestion: {type(failure).__name__}"
    assert ModelCall.query.filter_by(purpose=Purpose.Transcribe).count() == paid


def test_the_key_is_in_no_answer(web, token, service, family, guessed, monkeypatch):
    # R-0348
    coach(monkeypatch, Model(said("Thank you.")))
    answers = [
        web.post(
            "/app/transcriptions",
            data={"audio": (io.BytesIO(b"RIFF"), "a.m4a")},
            headers={"X-CSRFToken": token},
        ),
        web.get("/app/transcriptions/t1"),
        web.post(
            "/app/recordings/voices",
            json={"utterances": UTTERANCES},
            headers={"X-CSRFToken": token},
        ),
        send(web, token, form(VOICES)),
        web.get("/app/statements"),
    ]
    assert [a.status_code for a in answers] == [202, 200, 200, 202, 200]
    assert not [a for a in answers if KEY in a.get_data(as_text=True)]


def test_the_old_recording_session_route_is_gone(web, token):
    # R-1016
    gone = web.post("/app/recordings", json={}, headers={"X-CSRFToken": token})
    assert gone.status_code in (404, 405)


def test_a_new_speaker_on_an_empty_diagram_is_never_the_person_it_is_about(
    web, token, guessed, test_user
):
    # R-0934, R-1011
    web.post(
        "/app/recordings/voices",
        json={"utterances": UTTERANCES},
        headers={"X-CSRFToken": token},
    )
    added = web.post(
        "/app/people",
        json={"name": "Ada", "last_name": "Hale"},
        headers={"X-CSRFToken": token},
    ).get_json()
    db.session.refresh(test_user.free_diagram)
    primary = test_user.free_diagram.get_diagram_data().primary_person()
    assert primary is not None
    assert primary["id"] != added["id"]
