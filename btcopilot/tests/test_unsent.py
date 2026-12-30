"""A recording is kept on the server from its first second until it is sent:
its sound arrives in numbered pieces, a crash of the page goes on from the
pieces held, its audio and its transcript go at the send, and an unsent one
expires 30 days after it was made (R-1055, R-1057, R-1058, R-1059, R-1061).
AssemblyAI and the coach are stood in for here.

Invented names and words only.
"""

import datetime
import io
import pathlib
import wave

import btcopilot
from btcopilot import transcription, unsent
from btcopilot import extensions
from btcopilot.extensions import db
from btcopilot.models import (
    Diagram,
    ModelCall,
    Observation,
    ObservationKind,
    Statement,
    UnsentRecording,
)
from btcopilot.models.modelcall import Purpose
from btcopilot.tests.conftest import Model, said
from btcopilot.tests.fixtures import ORIGINALS
from btcopilot.tests.test_recordings import (  # noqa: F401  fixtures
    KEY,
    UTTERANCES,
    family,
    send,
    service,
    token,
)
from btcopilot.tests.test_recordingsession import other_client
from btcopilot.tests.test_turnhistory import coach


def made(web, token, **body) -> dict:
    answer = web.post("/app/recordings", json=body, headers={"X-CSRFToken": token})
    assert answer.status_code == 201, answer.get_data(as_text=True)
    return answer.get_json()


def piece(web, token, row_id: int, number: int, data: bytes):
    return web.put(
        f"/app/recordings/{row_id}/audio/{number}",
        data=data,
        content_type="application/octet-stream",
        headers={"X-CSRFToken": token},
    )


def patched(web, token, row_id: int, **body):
    return web.patch(
        f"/app/recordings/{row_id}", json=body, headers={"X-CSRFToken": token}
    )


def sound(row_id: int) -> pathlib.Path:
    return unsent.audio(db.session.get(UnsentRecording, row_id))


def tone() -> bytes:
    """A tenth of a second of silence as a WAV file, invented here."""
    out = io.BytesIO()
    with wave.open(out, "wb") as made:
        made.setnchannels(1)
        made.setsampwidth(2)
        made.setframerate(8000)
        made.writeframes(b"\0\0" * 800)
    return out.getvalue()


def test_a_recording_is_made_on_the_diagram_and_listed_for_its_maker(
    web, token, family
):
    # R-1055, R-1057
    row = made(web, token, file_name="kitchen.m4a")
    assert (row["state"], row["file_name"], row["pieces_held"], row["bytes"]) == (
        "recording",
        "kitchen.m4a",
        0,
        0,
    )
    assert row["bytes_left"] == transcription.MAX_BYTES
    listed = web.get(f"/app/recordings?diagram_id={family.id}").get_json()
    assert [r["id"] for r in listed] == [kept_id(family), row["id"]]


def kept_id(family) -> int:
    return (
        UnsentRecording.query.filter_by(diagram_id=family.id, audio_path="kept.audio")
        .one()
        .id
    )


def test_pieces_go_on_from_the_count_held_after_a_crash(web, token, family):
    # R-1055, R-1057
    row = made(web, token)
    for n, data in enumerate([b"one-", b"two-", b"three-"], start=1):
        assert piece(web, token, row["id"], n, data).status_code == 200
    held = web.get(f"/app/recordings/{row['id']}").get_json()["pieces_held"]
    assert held == 3
    assert piece(web, token, row["id"], held + 1, b"four").status_code == 200
    assert sound(row["id"]).read_bytes() == b"one-two-three-four"


def test_a_piece_sent_twice_is_written_once_and_a_gap_is_refused(web, token, family):
    # R-1055, R-1061
    row = made(web, token)
    piece(web, token, row["id"], 1, b"first")
    again = piece(web, token, row["id"], 1, b"other")
    assert (again.status_code, again.get_json()["pieces_held"]) == (200, 1)
    gap = piece(web, token, row["id"], 3, b"third")
    assert (gap.status_code, gap.get_json()["pieces_held"]) == (409, 1)
    assert sound(row["id"]).read_bytes() == b"first"


def test_stop_joins_the_pieces_into_one_file_a_decoder_reads_and_starts_one_transcript(
    web, token, family, service
):
    # R-1055, R-1022
    row = made(web, token)
    whole = tone()
    third = len(whole) // 3
    for n, part in enumerate(
        [whole[:third], whole[third : 2 * third], whole[2 * third :]], 1
    ):
        piece(web, token, row["id"], n, part)
    stopped = patched(web, token, row["id"], state="stopped", seconds=0.1)
    assert stopped.get_json()["state"] == "transcribing"
    with wave.open(str(sound(row["id"]))) as read:
        assert read.getnframes() == 800
    assert [call[3] for call in service.calls if call[1].endswith("/upload")] == [whole]
    patched(web, token, row["id"], state="stopped")
    assert len(service.asked()) == 1
    assert service.asked()[0]["speech_models"] == [transcription.MODEL]
    assert service.asked()[0]["disfluencies"] is False


def test_a_stopped_recording_takes_no_more_sound(web, token, family, service):
    # R-1055
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    patched(web, token, row["id"], state="stopped")
    assert piece(web, token, row["id"], 2, b"more").status_code == 409


def test_a_finished_transcript_is_stored_on_the_row_and_charged_once(
    web, token, family, service
):
    # R-1022, R-1055
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    patched(web, token, row["id"], state="stopped")
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    web.get(f"/app/recordings/{row['id']}")
    assert (read["state"], read["seconds"], read["utterances"]) == (
        "transcribed",
        1800,
        UTTERANCES,
    )
    assert ModelCall.query.filter_by(purpose=Purpose.Transcribe).count() == 1


def test_a_transcription_that_fails_at_assemblyai_is_observed_once(
    web, token, family, service
):
    # R-1022
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    patched(web, token, row["id"], state="stopped")
    service.body = {
        "status": "error",
        "error": "audio unreadable",
        "audio_duration": None,
    }
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    web.get(f"/app/recordings/{row['id']}")
    assert read["state"] == "failed"
    rows = Observation.query.filter_by(kind=ObservationKind.Import).all()
    assert [r.detail["outcome"] for r in rows] == ["not transcribed"]


def test_speakers_title_and_date_are_kept_for_the_send(web, token, family):
    # R-1055, R-1057
    row = made(web, token)
    answer = patched(
        web,
        token,
        row["id"],
        voices={"A": {"clinician": True}},
        title="Kitchen talk",
        recorded_on="2026-12-01",
    ).get_json()
    assert (answer["voices"], answer["title"], answer["recorded_on"]) == (
        {"A": {"clinician": True}},
        "Kitchen talk",
        "2026-12-01",
    )
    assert patched(web, token, row["id"], colour="red").status_code == 400


def test_a_piece_past_the_size_limit_is_refused_and_nothing_is_added(
    web, token, family, monkeypatch
):
    # R-1061
    monkeypatch.setattr(transcription, "MAX_BYTES", 10)
    row = made(web, token)
    piece(web, token, row["id"], 1, b"123456")
    refused = piece(web, token, row["id"], 2, b"7890123")
    assert refused.status_code == 413
    assert transcription.TOO_BIG in refused.get_data(as_text=True)
    held = web.get(f"/app/recordings/{row['id']}").get_json()
    assert (held["bytes"], held["bytes_left"]) == (6, 4)


def test_removing_a_recording_deletes_its_sound_its_transcript_and_its_row(
    web, token, family, service
):
    # R-1058
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    patched(web, token, row["id"], state="stopped")
    held = sound(row["id"])
    gone = web.delete(f"/app/recordings/{row['id']}", headers={"X-CSRFToken": token})
    assert gone.status_code == 204
    assert not held.exists()
    assert service.calls[-1][:2] == ("delete", transcription.SERVICE + "/transcript/t1")
    assert db.session.get(UnsentRecording, row["id"]) is None


def test_the_send_deletes_the_sound_the_transcript_and_the_row(
    web, token, service, family, monkeypatch
):
    # R-1058, R-1022, R-1016
    coach(monkeypatch, Model(said("Thank you.")))
    row = db.session.get(UnsentRecording, kept_id(family))
    held = unsent.audio(row)
    held.write_bytes(b"sound")
    row.voices = {
        "A": {"clinician": True},
        "B": {"person_id": 1},
        "C": {"person_id": 2},
    }
    db.session.commit()
    sent = send(web, token, {"statement": "", "recording": str(row.id)})
    assert sent.status_code == 202, sent.get_data(as_text=True)
    assert (
        Statement.query.filter(Statement.attachment_name == "First meeting").count()
        == 1
    )
    assert not held.exists()
    assert (
        "delete",
        transcription.SERVICE + "/transcript/t1",
        KEY,
        None,
    ) in service.calls
    assert UnsentRecording.query.count() == 0


def test_an_unsent_recording_expires_after_30_days_and_stays_until_removed(
    web, token, family, service, monkeypatch
):
    # R-1059, R-1061
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    patched(web, token, row["id"], state="stopped")
    web.get(f"/app/recordings/{row['id']}")
    held = sound(row["id"])
    later = datetime.datetime.utcnow() + datetime.timedelta(days=31)
    monkeypatch.setattr(unsent, "now", lambda: later)
    assert unsent.expire() == 2
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    assert (read["state"], read["utterances"]) == ("expired", None)
    assert not held.exists()
    assert (
        "delete",
        transcription.SERVICE + "/transcript/t1",
        KEY,
        None,
    ) in service.calls
    refused = piece(web, token, row["id"], 2, b"more")
    assert refused.status_code == 410
    assert "That recording expired on" in refused.get_data(as_text=True)
    sent = send(web, token, {"statement": "", "recording": str(row["id"])})
    assert sent.status_code == 410
    assert (
        web.delete(
            f"/app/recordings/{row['id']}", headers={"X-CSRFToken": token}
        ).status_code
        == 204
    )


def test_an_unsent_recording_younger_than_30_days_is_kept(web, token, family):
    # R-1059
    row = made(web, token)
    assert unsent.expire() == 0
    assert web.get(f"/app/recordings/{row['id']}").get_json()["state"] == "recording"


def test_the_expiry_job_runs_once_a_day_on_celery_beat(flask_app, monkeypatch):
    # R-1059
    monkeypatch.setattr(extensions, "celery", None)
    ORIGINALS["init_celery"](flask_app)
    assert extensions.celery.conf.beat_schedule[unsent.TASK] == {
        "task": unsent.TASK,
        "schedule": 24 * 3600,
    }


def test_a_second_device_of_the_same_person_lists_and_continues_it(
    flask_app, web, token, family, test_user
):
    # R-1057, R-1061
    row = made(web, token)
    piece(web, token, row["id"], 1, b"phone-")
    flask_app.config["WTF_CSRF_METHODS"] = []
    laptop = other_client(flask_app, test_user)
    listed = laptop.get(f"/app/recordings?diagram_id={family.id}").get_json()
    assert row["id"] in [r["id"] for r in listed]
    assert (
        laptop.put(
            f"/app/recordings/{row['id']}/audio/1",
            data=b"laptop",
            content_type="application/octet-stream",
        ).get_json()["pieces_held"]
        == 1
    )
    assert sound(row["id"]).read_bytes() == b"phone-"


def test_another_user_cannot_see_or_write_a_recording(
    flask_app, web, token, family, test_user_2
):
    # R-1056
    row = made(web, token)
    flask_app.config["WTF_CSRF_METHODS"] = []
    other = other_client(flask_app, test_user_2)
    assert other.get(f"/app/recordings/{row['id']}").status_code == 404
    assert (
        other.put(f"/app/recordings/{row['id']}/audio/1", data=b"x").status_code == 404
    )
    assert other.delete(f"/app/recordings/{row['id']}").status_code == 404


def test_a_user_who_may_only_read_the_diagram_makes_no_recording(
    web, token, test_user_2
):
    # R-1022
    shared = Diagram(user_id=test_user_2.id, name="Theirs")
    db.session.add(shared)
    db.session.commit()
    user = btcopilot.models.User.query.filter(
        btcopilot.models.User.id != test_user_2.id
    ).first()
    shared.grant_access(user, btcopilot.ACCESS_READ_ONLY, _commit=True)
    refused = web.post(
        f"/app/recordings?diagram_id={shared.id}",
        json={},
        headers={"X-CSRFToken": token},
    )
    assert refused.status_code == 403


def test_the_key_is_in_no_answer(web, token, service, family, monkeypatch):
    # R-0348
    row = made(web, token)
    answers = [
        piece(web, token, row["id"], 1, b"sound"),
        patched(web, token, row["id"], state="stopped"),
        web.get(f"/app/recordings/{row['id']}"),
        web.get(f"/app/recordings?diagram_id={family.id}"),
    ]
    assert [a.status_code for a in answers] == [200, 200, 200, 200]
    assert not [a for a in answers if KEY in a.get_data(as_text=True)]
