"""The parts of a recording joined by the real ffmpeg: sound ffmpeg makes here,
in the files Chrome and iPhone Safari record. Needs ffmpeg and ffprobe on the
machine."""

import json
import subprocess

import pytest

from btcopilot import transcription

pytestmark = pytest.mark.integration

CHROME = ["-c:a", "libopus", "-b:a", "64k", "-ar", "48000", "-f", "webm"]
SAFARI = [
    *["-c:a", "aac", "-b:a", "64k", "-ar", "44100", "-f", "mp4"],
    *["-movflags", "frag_keyframe+empty_moov+default_base_moof"],
    *["-frag_duration", "1000000"],
]


@pytest.fixture(autouse=True)
def asked(request):
    if not request.config.getoption("--integration"):
        pytest.skip("need --integration: runs the real ffmpeg")


@pytest.fixture
def recorded(tmp_path):
    def part(name: str, device: list[str], seconds: int):
        path = tmp_path / name
        tone = f"sine=frequency=440:duration={seconds}"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", tone, *device, str(path)],
            check=True,
        )
        return path

    return part


def probed(path) -> dict:
    found = subprocess.run(
        ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json"]
        + [str(path)],
        check=True,
        capture_output=True,
    )
    return json.loads(found.stdout)


def assert_joined(path, seconds: float) -> None:
    found = probed(path)
    [stream] = found["streams"]
    assert (
        found["format"]["format_name"],
        stream["codec_name"],
        stream["channels"],
        stream["sample_rate"],
    ) == ("ogg", "opus", 1, "48000")
    assert float(found["format"]["duration"]) == pytest.approx(seconds, abs=1)


def test_two_parts_from_chrome_join(recorded, tmp_path):
    # R-1055, R-1057
    parts = [recorded("1.audio", CHROME, 4), recorded("2.audio", CHROME, 7)]
    joined = tmp_path / "joined.ogg"
    assert transcription.join(parts, joined) == []
    assert_joined(joined, 11)


def test_a_part_an_iphone_was_cut_off_in_gives_what_can_be_read(recorded, tmp_path):
    # R-1055, R-1057
    cut = recorded("1.audio", SAFARI, 10)
    data = cut.read_bytes()
    starts = [at for at in range(len(data)) if data.startswith(b"moof", at)]
    seventh, eighth = starts[6], starts[7]
    cut.write_bytes(data[: (seventh + eighth) // 2])
    joined = tmp_path / "joined.ogg"
    assert transcription.join([cut, recorded("2.audio", SAFARI, 5)], joined) == []
    assert_joined(joined, 6.5 + 5)


def test_parts_from_two_devices_join(recorded, tmp_path):
    # R-1055, R-1057
    parts = [recorded("1.audio", SAFARI, 5), recorded("2.audio", CHROME, 4)]
    joined = tmp_path / "joined.ogg"
    assert transcription.join(parts, joined) == []
    assert_joined(joined, 9)


def test_a_part_that_cannot_be_read_is_left_out_and_named(recorded, tmp_path):
    # R-1055, R-1057
    noise = tmp_path / "1.audio"
    noise.write_bytes(b"no sound here" * 1000)
    joined = tmp_path / "joined.ogg"
    good = recorded("2.audio", CHROME, 4)
    assert transcription.join([noise, good], joined) == [noise]
    assert_joined(joined, 4)
    with pytest.raises(transcription.Unjoined):
        transcription.join([noise, noise], joined)


def test_a_part_that_names_another_file_is_never_followed(recorded, tmp_path):
    # R-1056
    good = recorded("2.audio", CHROME, 4)
    list_ = tmp_path / "1.audio"
    list_.write_text(f"ffconcat version 1.0\nfile '{good}'\n")
    joined = tmp_path / "joined.ogg"
    assert transcription.join([list_, good], joined) == [list_]
    assert_joined(joined, 4)


def test_a_join_out_of_time_fails(recorded, tmp_path, monkeypatch):
    # R-1055
    monkeypatch.setattr(transcription, "JOIN_S", 0)
    parts = [recorded("1.audio", CHROME, 4), recorded("2.audio", CHROME, 4)]
    with pytest.raises(subprocess.TimeoutExpired):
        transcription.join(parts, tmp_path / "joined.ogg")
