"""A recording is kept on the server from its first second until it is sent:
its sound arrives in numbered pieces, a crash of the page goes on from the
pieces held, its audio and its transcript go at the send, and an unsent one
expires 30 days after it was made (R-1055, R-1057, R-1058, R-1059, R-1061).
AssemblyAI and the coach are stood in for here.

Invented names and words only.
"""

import datetime
import io
import os
import pathlib
import wave

import pytest
import requests
from celery.schedules import crontab
from celery.signals import beat_init

import btcopilot
from btcopilot import transcription, turns, unsent
from btcopilot import extensions
from btcopilot.extensions import db
from btcopilot.models import (
    Diagram,
    ModelCall,
    Observation,
    ObservationKind,
    RecordingState,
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


def piece(web, token, row_id: int, number: int, data: bytes, part: int | None = None):
    return web.put(
        f"/app/recordings/{row_id}/audio/{number}",
        query_string={"part": part} if part else None,
        data=data,
        content_type="application/octet-stream",
        headers={"X-CSRFToken": token},
    )


def patched(web, token, row_id: int, **body):
    return web.patch(
        f"/app/recordings/{row_id}", json=body, headers={"X-CSRFToken": token}
    )


def parted(web, token, row_id: int):
    return web.post(f"/app/recordings/{row_id}/parts", headers={"X-CSRFToken": token})


def sounds(row_id: int) -> list[bytes]:
    row = db.session.get(UnsentRecording, row_id)
    return [part.path.read_bytes() for part in unsent.parts(row)]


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
    assert row["bytes_left"] == 500_000_000
    piece(web, token, row["id"], 1, b"sound")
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
    # R-1055, R-1061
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


@pytest.fixture
def laptop(flask_app, test_user):
    flask_app.config["WTF_CSRF_METHODS"] = []
    return other_client(flask_app, test_user)


def held(web, token) -> dict:
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    return row


def uploading(monkeypatch, service, during):
    """What happens elsewhere while the audio is on its way to AssemblyAI."""
    post = service.post

    def slow(url, **sent):
        if url.endswith("/upload"):
            monkeypatch.setattr(transcription.requests, "post", post)
            during()
        return post(url, **sent)

    monkeypatch.setattr(transcription.requests, "post", slow)


def test_a_second_stop_while_the_audio_is_sent_starts_no_second_transcript(
    web, laptop, token, family, service, monkeypatch
):
    # R-1055
    row = held(web, token)
    second = []
    uploading(
        monkeypatch,
        service,
        lambda: second.append(patched(laptop, token, row["id"], state="stopped")),
    )
    first = patched(web, token, row["id"], state="stopped")
    assert [a.get_json()["state"] for a in (*second, first)] == [
        "stopped",
        "transcribing",
    ]
    assert len(service.asked()) == 1


def test_a_stop_left_by_a_server_that_died_is_taken_up_after_ten_minutes(
    web, token, family, service, monkeypatch
):
    # R-1055, R-1057
    row = held(web, token)
    left = db.session.get(UnsentRecording, row["id"])
    left.state = RecordingState.Stopped
    left.updated_at = began = datetime.datetime.utcnow()
    db.session.commit()
    monkeypatch.setattr(unsent, "now", lambda: began + datetime.timedelta(minutes=9))
    early = patched(web, token, row["id"], state="stopped", title="Kitchen talk")
    assert early.get_json()["state"] == "stopped"
    assert service.asked() == []
    monkeypatch.setattr(unsent, "now", lambda: began + datetime.timedelta(minutes=11))
    late = patched(web, token, row["id"], state="stopped")
    assert late.get_json()["state"] == "transcribing"
    assert len(service.asked()) == 1


def test_a_recording_removed_while_its_audio_is_sent_stays_removed(
    web, laptop, token, family, service, monkeypatch
):
    # R-1055, R-1058
    row = held(web, token)
    uploading(
        monkeypatch,
        service,
        lambda: laptop.delete(f"/app/recordings/{row['id']}"),
    )
    assert patched(web, token, row["id"], state="stopped").status_code == 404
    assert db.session.get(UnsentRecording, row["id"]) is None
    assert service.calls[-1][:2] == ("delete", transcription.SERVICE + "/transcript/t1")


def test_a_stop_whose_sending_failed_is_failed_and_starts_again(
    web, token, family, service, monkeypatch
):
    # R-1055
    row = held(web, token)

    def unreachable():
        raise requests.ConnectionError("no answer")

    uploading(monkeypatch, service, unreachable)
    assert patched(web, token, row["id"], state="stopped").status_code == 500
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    assert read["state"] == "failed"
    again = patched(web, token, row["id"], state="stopped")
    assert again.get_json()["state"] == "transcribing"


@pytest.mark.parametrize("read_late", [True, False])
def test_a_sending_out_of_time_is_failed_and_asks_for_no_transcript(
    web, token, family, service, monkeypatch, read_late
):
    # R-1055
    row = held(web, token)
    at = [0.0]
    monkeypatch.setattr(transcription, "monotonic", lambda: at[0])
    post = service.post
    waits = []

    def slow(url, **sent):
        """The upload is slow before the sound is read, or after it."""
        waits.append(sum(sent["timeout"]))
        if read_late:
            at[0] = transcription.UPLOAD_S + 1
        answer = post(url, **sent)
        at[0] = transcription.UPLOAD_S + 1
        return answer

    monkeypatch.setattr(transcription.requests, "post", slow)
    assert patched(web, token, row["id"], state="stopped").status_code == 500
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    assert (read["state"], service.asked()) == ("failed", [])
    assert transcription.UPLOAD_S + max(waits) < unsent.SENDING.total_seconds()


def unanswered(monkeypatch, service, arrives: bool) -> None:
    """The next transcript asked for gets no answer, whether or not the
    request arrived."""
    post = service.post

    def lost(url, **sent):
        if url.endswith("/upload"):
            return post(url, **sent)
        monkeypatch.setattr(transcription.requests, "post", post)
        if arrives:
            post(url, **sent)
        raise requests.Timeout("no answer")

    monkeypatch.setattr(transcription.requests, "post", lost)


def test_a_transcript_whose_answer_was_lost_is_taken_up_and_not_paid_twice(
    web, token, family, service, monkeypatch
):
    # R-1055, R-1058
    row = held(web, token)["id"]
    unanswered(monkeypatch, service, arrives=True)
    assert patched(web, token, row, state="stopped").status_code == 500
    assert web.get(f"/app/recordings/{row}").get_json()["state"] == "failed"
    for _ in range(3):
        patched(web, token, held(web, token)["id"], state="stopped")
    again = patched(web, token, row, state="stopped")
    assert again.get_json()["state"] == "transcribing"
    assert db.session.get(UnsentRecording, row).transcript_id == "t1"
    assert len(service.asked()) == 4
    assert [path.suffix for path in unsent.folder().iterdir()] == [".audio"] * 4


def test_a_request_that_never_arrived_is_asked_again_and_no_other_taken(
    web, token, family, service, monkeypatch
):
    # R-1055, R-1056
    row = held(web, token)["id"]
    unanswered(monkeypatch, service, arrives=False)
    patched(web, token, row, state="stopped")
    patched(web, token, held(web, token)["id"], state="stopped")
    patched(web, token, row, state="stopped")
    assert db.session.get(UnsentRecording, row).transcript_id == "t2"
    assert [body["audio_url"] for body in service.asked()] == ["u://2", "u://3"]


def test_nothing_is_asked_for_while_the_lost_transcript_cannot_be_looked_for(
    web, token, family, service, monkeypatch
):
    # R-1055
    row = held(web, token)["id"]
    unanswered(monkeypatch, service, arrives=True)
    patched(web, token, row, state="stopped")
    get = service.get

    def unreachable(*_, **__):
        raise requests.ConnectionError("no answer")

    monkeypatch.setattr(transcription.requests, "get", unreachable)
    assert patched(web, token, row, state="stopped").status_code == 500
    assert len(service.asked()) == 1
    monkeypatch.setattr(transcription.requests, "get", get)
    patched(web, token, row, state="stopped")
    assert db.session.get(UnsentRecording, row).transcript_id == "t1"


def test_a_lost_transcript_that_failed_is_asked_for_again(
    web, token, family, service, monkeypatch
):
    # R-1055
    row = held(web, token)["id"]
    unanswered(monkeypatch, service, arrives=True)
    patched(web, token, row, state="stopped")
    service.made[0]["status"] = "error"
    patched(web, token, row, state="stopped")
    assert db.session.get(UnsentRecording, row).transcript_id == "t2"


def asked(row_id: int) -> pathlib.Path:
    return sound(row_id).with_suffix(".asked")


@pytest.mark.parametrize("ending", ["send", "remove", "expire"])
def test_the_address_of_the_upload_goes_when_the_recording_ends(
    web, token, family, service, monkeypatch, ending
):
    # R-1056, R-1058, R-1059
    coach(monkeypatch, Model(said("Thank you.")))
    row = db.session.get(UnsentRecording, kept_id(family))
    row.voices = {
        "A": {"clinician": True},
        "B": {"person_id": 1},
        "C": {"person_id": 2},
    }
    db.session.commit()
    unsent.audio(row).write_bytes(b"sound")
    asked(row.id).write_text("u://1")
    if ending == "send":
        sent = send(web, token, {"statement": "", "recording": str(row.id)})
        assert sent.status_code == 202
    elif ending == "remove":
        web.delete(f"/app/recordings/{row.id}", headers={"X-CSRFToken": token})
    else:
        later = datetime.datetime.utcnow() + datetime.timedelta(days=31)
        monkeypatch.setattr(unsent, "now", lambda: later)
        unsent.expire()
    assert list(unsent.folder().iterdir()) == []


def test_the_daily_job_keeps_a_living_recordings_address_and_deletes_a_gone_ones(
    web, token, family, service, monkeypatch
):
    # R-1055, R-1058
    row = held(web, token)["id"]
    unanswered(monkeypatch, service, arrives=True)
    patched(web, token, row, state="stopped")
    gone = unsent.folder() / "gone.asked"
    gone.write_text("u://9")
    unsent.run()
    assert (asked(row).read_text(), gone.exists()) == ("u://1", False)


def test_a_new_request_replaces_the_address_of_the_old_one(
    web, token, family, service, monkeypatch
):
    # R-1055, R-1058
    row = held(web, token)["id"]
    unanswered(monkeypatch, service, arrives=False)
    patched(web, token, row, state="stopped")
    assert asked(row).read_text() == "u://1"
    unanswered(monkeypatch, service, arrives=True)
    patched(web, token, row, state="stopped")
    assert asked(row).read_text() == "u://2"


def test_the_address_is_no_part_and_no_sound(
    web, token, family, service, ffmpeg, monkeypatch
):
    # R-1055, R-1058
    row = held(web, token)["id"]
    parted(web, token, row)
    piece(web, token, row, 1, b"-more", part=2)
    unanswered(monkeypatch, service, arrives=False)
    patched(web, token, row, state="stopped")
    assert asked(row).exists()
    read = web.get(f"/app/recordings/{row}").get_json()
    assert [part["bytes"] for part in read["parts"]] == [5, 5]
    patched(web, token, row, state="stopped")
    assert ffmpeg == [[b"sound", b"-more"]] * 2


def test_a_piece_is_read_before_its_row_is_locked(web, token, family, monkeypatch):
    # R-1055
    row = made(web, token)["id"]
    seen = []
    locked = UnsentRecording.locked

    def lock(row_id):
        seen.append("locked")
        return locked(row_id)

    class Slow(io.BytesIO):
        def readinto(self, into):
            seen.append(("read", db.session().in_transaction()))
            return super().readinto(into)

        def read(self, size=-1):
            seen.append(("read", db.session().in_transaction()))
            return super().read(size)

    monkeypatch.setattr(UnsentRecording, "locked", lock)
    sent = web.put(
        f"/app/recordings/{row}/audio/1",
        input_stream=Slow(b"sound"),
        content_type="application/octet-stream",
        headers={"X-CSRFToken": token},
    )
    assert sent.status_code == 200
    assert seen[-1] == "locked"
    assert set(seen[:-1]) == {("read", False)}
    assert sound(row).read_bytes() == b"sound"


def test_a_piece_too_large_is_refused_unread(web, token, family):
    # R-1055, R-1061
    row = made(web, token)["id"]

    class Unread(io.BytesIO):
        def readinto(self, into):
            raise AssertionError("read")

        read = readinto

    refused = web.put(
        f"/app/recordings/{row}/audio/1",
        input_stream=Unread(bytes(8_000_001)),
        content_type="application/octet-stream",
        headers={"X-CSRFToken": token},
    )
    assert refused.status_code == 413
    assert transcription.TOO_BIG in refused.get_data(as_text=True)
    assert piece(web, token, row, 1, bytes(8_000_000)).status_code == 200


def test_a_piece_of_no_stated_length_is_read_no_further_than_the_largest(
    web, token, family
):
    # R-1055, R-1061
    row = made(web, token)["id"]
    url = f"/app/recordings/{row}/audio/1"

    def streamed(sound: io.BytesIO):
        environ = {"wsgi.input_terminated": True, "CONTENT_LENGTH": ""}
        return web.put(
            url,
            input_stream=sound,
            content_type="application/octet-stream",
            environ_overrides=environ,
            headers={"X-CSRFToken": token},
        )

    endless = io.BytesIO(bytes(20_000_000))
    assert streamed(endless).status_code == 413
    assert endless.tell() < 8_100_000
    assert streamed(io.BytesIO(bytes(100_000))).get_json()["bytes"] == 100_000


def test_a_title_or_file_name_longer_than_its_column_is_refused(web, token, family):
    # R-1055
    row = held(web, token)["id"]
    refused = patched(web, token, row, title="x" * 256)
    assert refused.status_code == 400
    assert "at most 255 characters" in refused.get_data(as_text=True)
    assert patched(web, token, row, title="é" * 255).get_json()["title"] == "é" * 255
    unmade = web.post(
        "/app/recordings", json={"file_name": "x" * 256}, headers={"X-CSRFToken": token}
    )
    assert unmade.status_code == 400


def test_a_piece_is_on_the_disk_before_it_is_counted(web, token, family, monkeypatch):
    # R-1055
    row = made(web, token)
    synced = []

    def fsync(fd):
        counted = db.session.get(UnsentRecording, row["id"]).pieces_held
        synced.append((os.fstat(fd).st_size, counted))

    monkeypatch.setattr(os, "fsync", fsync)
    piece(web, token, row["id"], 1, b"sound")
    assert synced == [(5, 0)]


def test_a_piece_written_before_a_crash_and_not_counted_is_not_doubled(
    web, token, family
):
    # R-1055
    row = held(web, token)
    with sound(row["id"]).open("ab") as crashed:
        crashed.write(b"-and more")
    piece(web, token, row["id"], 2, b"-and more")
    assert sound(row["id"]).read_bytes() == b"sound-and more"


def test_a_piece_is_never_joined_to_sound_the_disk_has_lost(web, token, family):
    # R-1055
    row = db.session.get(UnsentRecording, held(web, token)["id"])
    unsent.audio(row).write_bytes(b"so")
    with pytest.raises(RuntimeError):
        unsent.appended(row, 1, 2, b"more")
    assert (row.pieces_held, unsent.audio(row).read_bytes()) == (1, b"so")


def test_stop_on_a_failed_transcription_starts_it_again(web, token, family, service):
    # R-1055
    row = held(web, token)
    patched(web, token, row["id"], state="stopped", title="Kitchen talk")
    done = service.body
    service.body = {
        "status": "error",
        "error": "audio unreadable",
        "audio_duration": None,
    }
    web.get(f"/app/recordings/{row['id']}")
    patched(web, token, row["id"], voices={"A": {"clinician": True}})
    again = patched(web, token, row["id"], state="stopped").get_json()
    assert (again["state"], again["voices"], again["title"]) == (
        "transcribing",
        None,
        "Kitchen talk",
    )
    assert len(service.asked()) == 2
    assert (
        "delete",
        transcription.SERVICE + "/transcript/t1",
        KEY,
        None,
    ) in service.calls
    service.body = done
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    assert read["state"] == "transcribed"


def test_a_transcript_assemblyai_lost_is_started_once_more_then_failed(
    web, laptop, token, family, service, monkeypatch
):
    # R-1055
    row = held(web, token)
    patched(web, token, row["id"], state="stopped")
    service.status_code = 400
    service.body = {"error": transcription.UNKNOWN}
    meanwhile = []
    uploading(
        monkeypatch,
        service,
        lambda: meanwhile.append(laptop.get(f"/app/recordings/{row['id']}")),
    )
    first = web.get(f"/app/recordings/{row['id']}")
    assert [(a.status_code, a.get_json()["state"]) for a in (*meanwhile, first)] == [
        (200, "stopped"),
        (200, "transcribing"),
    ]
    second = web.get(f"/app/recordings/{row['id']}")
    assert (second.status_code, second.get_json()["state"]) == (200, "failed")
    assert len(service.asked()) == 2


def test_a_recording_that_expires_while_its_transcript_is_read_stays_expired(
    web, token, family, service, monkeypatch
):
    # R-1059
    row = held(web, token)
    patched(web, token, row["id"], state="stopped")
    get = service.get

    def slow(url, **sent):
        answer = get(url, **sent)
        later = datetime.datetime.utcnow() + datetime.timedelta(days=31)
        monkeypatch.setattr(unsent, "now", lambda: later)
        unsent.expire()
        return answer

    monkeypatch.setattr(transcription.requests, "get", slow)
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    assert (read["state"], read["utterances"]) == ("expired", None)


def test_the_row_says_what_its_transcription_cost_once_transcribed(
    web, token, family, service
):
    # R-1011
    row = held(web, token)
    stopped = patched(web, token, row["id"], state="stopped", seconds=1790)
    assert stopped.get_json()["price"] is None
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    assert read["price"] == pytest.approx(0.115)


def test_the_rows_times_carry_their_zone_and_its_last_write(
    web, token, family, monkeypatch
):
    # R-1057, R-1059
    row = made(web, token)
    assert row["updated_at"] == row["created_at"]
    wrote = datetime.datetime(2026, 12, 30, 2, 50)
    monkeypatch.setattr(unsent, "now", lambda: wrote)
    after = piece(web, token, row["id"], 1, b"sound").get_json()
    assert after["updated_at"] == "2026-12-30T02:50:00+00:00"
    assert [after[at][-6:] for at in ("created_at", "expires_at")] == ["+00:00"] * 2


def test_a_recorder_that_starts_again_adds_a_part_with_pieces_of_its_own(
    web, token, family, monkeypatch
):
    # R-1055, R-1057
    row = made(web, token)["id"]
    piece(web, token, row, 1, b"one-")
    piece(web, token, row, 2, b"two")
    with sound(row).open("ab") as crashed:
        crashed.write(b"-uncounted")
    begun = parted(web, token, row)
    assert begun.status_code == 201
    assert begun.get_json()["parts"] == [
        {"part": 1, "pieces_held": 2, "bytes": 7},
        {"part": 2, "pieces_held": 0, "bytes": 0},
    ]
    piece(web, token, row, 1, b"three", part=2)
    again = piece(web, token, row, 1, b"other", part=2)
    assert again.status_code == 200
    held = again.get_json()
    assert held["parts"][1] == {"part": 2, "pieces_held": 1, "bytes": 5}
    assert (held["pieces_held"], held["bytes"]) == (3, 12)
    assert held["bytes_left"] == 500_000_000 - 12
    assert sounds(row) == [b"one-two", b"three"]
    assert patched(web, token, row, seconds=61.5).get_json()["seconds"] == 61.5


def test_a_piece_past_the_next_or_for_a_part_not_the_newest_is_refused(
    web, token, family
):
    # R-1055
    row = held(web, token)["id"]
    parted(web, token, row)
    answers = [
        piece(web, token, row, n, b"more", part=part)
        for part, n in [(1, 1), (1, 2), (2, 2), (3, 1)]
    ]
    assert [a.status_code for a in answers] == [200, 409, 409, 409]
    assert {len(a.get_json()["parts"]) for a in answers} == {2}
    assert sounds(row) == [b"sound", b""]


def test_two_devices_that_go_on_recording_never_share_a_part(
    web, laptop, token, family
):
    # R-1055, R-1057
    row = held(web, token)["id"]
    parted(web, token, row)
    parted(laptop, token, row)
    piece(laptop, token, row, 1, b"laptop", part=3)
    phone = piece(web, token, row, 1, b"phone", part=2)
    assert phone.status_code == 409
    assert sounds(row) == [b"sound", b"", b"laptop"]


def test_a_new_part_starts_only_while_recording(
    web, token, family, service, monkeypatch
):
    # R-1055, R-1059
    row = held(web, token)["id"]
    patched(web, token, row, state="stopped")
    assert parted(web, token, row).status_code == 409
    later = datetime.datetime.utcnow() + datetime.timedelta(days=31)
    monkeypatch.setattr(unsent, "now", lambda: later)
    unsent.expire()
    gone = parted(web, token, row)
    assert gone.status_code == 410
    assert web.get(f"/app/recordings/{row}").get_json()["parts"] == []


def test_the_size_limit_counts_all_parts_together(web, token, family, monkeypatch):
    # R-1055, R-1061
    monkeypatch.setattr(transcription, "MAX_BYTES", 8)
    row = held(web, token)["id"]
    parted(web, token, row)
    assert piece(web, token, row, 1, b"four", part=2).status_code == 413
    assert piece(web, token, row, 1, b"six", part=2).get_json()["bytes_left"] == 0


@pytest.fixture
def ffmpeg(monkeypatch):
    """Stands in for the join: the parts it was given, one after the other."""
    joins = []

    def join(paths, into):
        joins.append([path.read_bytes() for path in paths])
        into.write_bytes(b"".join(joins[-1]))
        return [path for path in paths if path.read_bytes() == b"noise"]

    monkeypatch.setattr(transcription, "join", join)
    return joins


def uploaded(service) -> list[bytes]:
    return [body for _, url, _, body in service.calls if url.endswith("/upload")]


def test_one_part_with_sound_is_sent_as_it_came(web, token, family, service, ffmpeg):
    # R-1055, R-1057
    row = held(web, token)["id"]
    parted(web, token, row)
    patched(web, token, row, state="stopped")
    assert (uploaded(service), ffmpeg) == ([b"sound"], [])


def test_stop_joins_the_parts_with_sound_and_keeps_them(
    web, token, family, service, ffmpeg
):
    # R-1055, R-1057
    row = held(web, token)["id"]
    parted(web, token, row)
    parted(web, token, row)
    piece(web, token, row, 1, b"-more", part=3)
    stopped = patched(web, token, row, state="stopped").get_json()
    assert stopped["state"] == "transcribing"
    assert ffmpeg == [[b"sound", b"-more"]]
    assert uploaded(service) == [b"sound-more"]
    assert sounds(row) == [b"sound", b"", b"-more"]
    assert len(list(unsent.folder().iterdir())) == 3


def test_a_join_that_fails_keeps_the_parts_and_stop_joins_again(
    web, token, family, service, ffmpeg, monkeypatch
):
    # R-1055, R-1057
    row = held(web, token)["id"]
    parted(web, token, row)
    piece(web, token, row, 1, b"-more", part=2)

    def broken(paths, into):
        into.write_bytes(b"half")
        raise transcription.Unjoined("no sound")

    join = transcription.join
    monkeypatch.setattr(transcription, "join", broken)
    assert patched(web, token, row, state="stopped").status_code == 500
    read = web.get(f"/app/recordings/{row}").get_json()
    assert (read["state"], uploaded(service)) == ("failed", [])
    assert sounds(row) == [b"sound", b"-more"]
    assert len(list(unsent.folder().iterdir())) == 2
    monkeypatch.setattr(transcription, "join", join)
    again = patched(web, token, row, state="stopped").get_json()
    assert (again["state"], uploaded(service)) == ("transcribing", [b"sound-more"])


def test_a_part_that_gives_no_sound_is_written_down(
    web, token, family, service, ffmpeg
):
    # R-1055, R-1057
    row = held(web, token)["id"]
    parted(web, token, row)
    piece(web, token, row, 1, b"noise", part=2)
    stopped = patched(web, token, row, state="stopped").get_json()
    assert stopped["state"] == "transcribing"
    [written] = Observation.query.filter_by(kind=ObservationKind.Import).all()
    assert written.detail == {
        "outcome": "part not read",
        "recording": row,
        "part": 2,
    }


def test_a_recording_removed_while_its_parts_are_joined_is_not_sent(
    web, laptop, token, family, service, ffmpeg, monkeypatch
):
    # R-1055, R-1058
    row = held(web, token)["id"]
    parted(web, token, row)
    piece(web, token, row, 1, b"-more", part=2)
    join = transcription.join

    def slow(paths, into):
        silent = join(paths, into)
        laptop.delete(f"/app/recordings/{row}")
        return silent

    monkeypatch.setattr(transcription, "join", slow)
    assert patched(web, token, row, state="stopped").status_code == 404
    assert uploaded(service) == []
    assert list(unsent.folder().iterdir()) == []


def test_the_ten_minutes_count_from_the_sending_after_a_join(
    web, token, family, service, ffmpeg, monkeypatch
):
    # R-1055
    row = held(web, token)["id"]
    parted(web, token, row)
    piece(web, token, row, 1, b"-more", part=2)
    sent_at = datetime.datetime.utcnow() + datetime.timedelta(minutes=8)
    join = transcription.join

    def slow(paths, into):
        silent = join(paths, into)
        monkeypatch.setattr(unsent, "now", lambda: sent_at)
        return silent

    monkeypatch.setattr(transcription, "join", slow)
    seen = []
    uploading(
        monkeypatch,
        service,
        lambda: seen.append(db.session.get(UnsentRecording, row).updated_at),
    )
    patched(web, token, row, state="stopped")
    assert seen == [sent_at]


def test_a_server_without_ffmpeg_says_so_at_the_join(tmp_path, monkeypatch):
    # R-1055
    monkeypatch.setenv("PATH", "")
    with pytest.raises(FileNotFoundError, match="ffmpeg"):
        transcription.join([tmp_path / "a", tmp_path / "b"], tmp_path / "joined.ogg")


@pytest.mark.parametrize("expiring", [True, False])
def test_every_part_goes_when_the_recording_expires_or_is_removed(
    web, token, family, service, monkeypatch, expiring
):
    # R-1055, R-1057, R-1058, R-1059
    row = held(web, token)["id"]
    parted(web, token, row)
    piece(web, token, row, 1, b"-more", part=2)
    unsent.swept()
    assert sounds(row) == [b"sound", b"-more"]
    if expiring:
        later = datetime.datetime.utcnow() + datetime.timedelta(days=31)
        monkeypatch.setattr(unsent, "now", lambda: later)
        unsent.expire()
    else:
        web.delete(f"/app/recordings/{row}", headers={"X-CSRFToken": token})
    assert list(unsent.folder().iterdir()) == []


def test_a_stopped_recording_takes_no_more_sound(web, token, family, service):
    # R-1055
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    patched(web, token, row["id"], state="stopped")
    assert piece(web, token, row["id"], 2, b"more").status_code == 409


def test_a_finished_transcript_is_stored_on_the_row_and_charged_once(
    web, token, family, service
):
    # R-1055, R-1061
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
    # R-1055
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


@pytest.mark.parametrize("paused", [False, True])
def test_an_empty_change_moves_only_the_last_write(
    web, laptop, token, family, monkeypatch, paused
):
    # R-1055, R-1057
    row = held(web, token)["id"]
    if paused:
        patched(web, token, row, seconds=61.5)
    before = web.get(f"/app/recordings/{row}").get_json()
    later = datetime.datetime.utcnow() + datetime.timedelta(minutes=5)
    monkeypatch.setattr(unsent, "now", lambda: later)
    assert patched(web, token, row).status_code == 200
    listed = laptop.get(f"/app/recordings?diagram_id={family.id}").get_json()
    [after] = [r for r in listed if r["id"] == row]
    assert after == before | {"updated_at": later.isoformat() + "+00:00"}
    assert piece(web, token, row, 2, b"more").get_json()["pieces_held"] == 2


@pytest.mark.parametrize(
    "state",
    [
        RecordingState.Stopped,
        RecordingState.Transcribing,
        RecordingState.Transcribed,
        RecordingState.Failed,
        RecordingState.Expired,
    ],
)
def test_an_empty_change_after_stop_starts_nothing(
    web, token, family, service, ffmpeg, monkeypatch, state
):
    # R-1055, R-1057
    row = held(web, token)["id"]
    parted(web, token, row)
    piece(web, token, row, 1, b"-more", part=2)
    left = db.session.get(UnsentRecording, row)
    left.state = state
    left.voices = {"A": {"clinician": True}}
    left.seconds = 61.5
    left.updated_at = datetime.datetime.utcnow() - datetime.timedelta(minutes=11)
    db.session.commit()
    before = unsent.payload(left)
    answer = patched(web, token, row)
    gone = state == RecordingState.Expired
    assert answer.status_code == (410 if gone else 200)
    after = unsent.payload(db.session.get(UnsentRecording, row))
    still = state in (RecordingState.Stopped, RecordingState.Expired)
    assert (after["updated_at"] == before["updated_at"]) == still
    assert after | {"updated_at": None} == before | {"updated_at": None}
    assert (service.calls, ffmpeg) == ([], [])
    assert ModelCall.query.count() == 0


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
    # R-1058, R-1016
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


def test_a_server_that_dies_during_the_send_leaves_no_unsent_recording(
    web, token, service, family, monkeypatch
):
    # R-1058, R-1016
    coach(monkeypatch, Model(said("Thank you.")))
    row = db.session.get(UnsentRecording, kept_id(family))
    row.voices = {
        "A": {"clinician": True},
        "B": {"person_id": 1},
        "C": {"person_id": 2},
    }
    db.session.commit()

    def died(*_, **__):
        raise SystemExit

    monkeypatch.setattr(turns, "enqueue", died)
    with pytest.raises(SystemExit):
        send(web, token, {"statement": "", "recording": str(row.id)})
    db.session.rollback()
    assert Statement.query.filter_by(attachment_name="First meeting").count() == 1
    assert UnsentRecording.query.count() == 0


def test_an_unsent_recording_expires_after_30_days_and_stays_until_removed(
    web, token, family, service, monkeypatch
):
    # R-1059, R-1061
    row = made(web, token)
    piece(web, token, row["id"], 1, b"sound")
    patched(web, token, row["id"], state="stopped")
    web.get(f"/app/recordings/{row['id']}")
    patched(
        web, token, row["id"], voices={"A": {"clinician": True, "name": "Dr. Vane"}}
    )
    held = sound(row["id"])
    later = datetime.datetime.utcnow() + datetime.timedelta(days=31)
    monkeypatch.setattr(unsent, "now", lambda: later)
    assert unsent.expire() == 2
    read = web.get(f"/app/recordings/{row['id']}").get_json()
    assert (read["state"], read["utterances"], read["voices"]) == (
        "expired",
        None,
        None,
    )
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


def test_the_daily_job_deletes_sound_no_row_names_and_keeps_the_rest(
    web, token, family
):
    # R-1055, R-1058
    row = held(web, token)
    left = unsent.folder() / "left.audio"
    left.write_bytes(b"sound")
    unsent.run()
    assert not left.exists()
    assert sound(row["id"]).read_bytes() == b"sound"


def test_a_row_that_holds_no_sound_is_not_listed(web, token, family):
    # R-1057
    row = made(web, token)
    listed = web.get(f"/app/recordings?diagram_id={family.id}").get_json()
    assert row["id"] not in [r["id"] for r in listed]


def test_the_daily_job_deletes_a_row_that_holds_no_sound_after_a_day(
    web, token, family, monkeypatch
):
    # R-1055, R-1057
    empty, full = made(web, token), held(web, token)
    began = datetime.datetime.utcnow()
    monkeypatch.setattr(unsent, "now", lambda: began + datetime.timedelta(hours=23))
    unsent.run()
    assert db.session.get(UnsentRecording, empty["id"])
    monkeypatch.setattr(unsent, "now", lambda: began + datetime.timedelta(hours=25))
    unsent.run()
    assert db.session.get(UnsentRecording, empty["id"]) is None
    assert sound(full["id"]).read_bytes() == b"sound"


def test_an_unsent_recording_younger_than_30_days_is_kept(web, token, family):
    # R-1059
    row = made(web, token)
    assert unsent.expire() == 0
    assert web.get(f"/app/recordings/{row['id']}").get_json()["state"] == "recording"


def test_the_expiry_job_runs_at_a_time_of_day_and_when_beat_starts(
    flask_app, monkeypatch
):
    # R-1059
    monkeypatch.setattr(extensions, "celery", None)
    ORIGINALS["init_celery"](flask_app)
    assert extensions.celery.conf.beat_schedule[unsent.TASK] == {
        "task": unsent.TASK,
        "schedule": crontab(hour=10, minute=0),
    }
    asked = []
    monkeypatch.setattr(extensions.celery, "send_task", asked.append)
    beat_init.send(sender=None)
    assert asked == [unsent.TASK]


def test_a_second_device_of_the_same_person_lists_and_continues_it(
    web, laptop, token, family
):
    # R-1057, R-1061
    row = made(web, token)
    piece(web, token, row["id"], 1, b"phone-")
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
    # R-1056, R-1061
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
