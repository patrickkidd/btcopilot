"""A recording as a cut: its lines sit in the coders' thread straight after
the message that carried it, each with its speaker's name, and the coach's own
coding reads it whole, as the coach read it in the chat (R-1017, R-1018).

Invented names and words only.
"""

import datetime

import pytest

from btcopilot import transcription
from btcopilot.extensions import db
from btcopilot.models.statement import attached
from btcopilot.models import (
    Discussion,
    DiscussionKind,
    Speaker,
    SpeakerType,
    Statement,
)
from btcopilot.review import adapter, pairing
from btcopilot.review.models import Coding, Cut
from btcopilot.review.routes import items

DAY = datetime.date(2026, 12, 1)
TOLD = [
    ("The clinician", SpeakerType.Expert, "What brings you in?"),
    ("Ada Hale", SpeakerType.Subject, "My brother stopped calling."),
    ("Hugh Hale", SpeakerType.Subject, "That was years ago."),
]


@pytest.fixture
def thread(test_user, case):
    """A chat: a message carrying a recording, the recording's three lines,
    then the coach's reply, stored after them."""
    chat = Discussion(user_id=test_user.id, diagram_id=case.id)
    db.session.add(chat)
    db.session.flush()
    person = Speaker(discussion_id=chat.id, name="Ada", type=SpeakerType.Subject)
    coach = Speaker(discussion_id=chat.id, name="Coach", type=SpeakerType.Expert)
    db.session.add_all([person, coach])
    db.session.flush()
    chat.chat_user_speaker_id, chat.chat_ai_speaker_id = person.id, coach.id
    sent = Statement(
        discussion_id=chat.id,
        speaker_id=person.id,
        text="Here is our first meeting.",
        order=1,
        attachment_name="First meeting",
        attachment_text=transcription.written(
            [(name, text) for name, _, text in TOLD],
            {name: name for name, _, _ in TOLD},
            "First meeting",
            DAY,
        ),
    )
    db.session.add(sent)
    db.session.flush()
    voices = {name: Speaker(name=name, type=kind) for name, kind, _ in TOLD}
    db.session.add(
        Discussion(
            user_id=test_user.id,
            diagram_id=case.id,
            kind=DiscussionKind.Recording,
            title="First meeting",
            discussion_date=DAY,
            sent_in=sent,
            speakers=list(voices.values()),
            statements=[
                Statement(text=text, speaker=voices[name], order=at)
                for at, (name, _, text) in enumerate(TOLD, start=1)
            ],
        )
    )
    db.session.add(
        Statement(discussion_id=chat.id, speaker_id=coach.id, text="Thank you.", order=2)
    )
    db.session.commit()
    return adapter.thread(case.id)


def texts(lines) -> list[str]:
    return [s.text for s in lines]


@pytest.fixture
def recording_cut(test_user, thread):
    """A cut ending on the recording's last line."""
    cut = Cut(
        diagram_id=thread[0].discussion.diagram_id,
        start_statement_id=thread[0].id,
        end_statement_id=thread[3].id,
        user_id=test_user.id,
        meeting_date=datetime.date(2026, 12, 22),
    )
    db.session.add(cut)
    db.session.commit()
    return cut


def test_a_recordings_lines_follow_their_message_and_come_before_the_reply(thread):
    # R-1017, R-1018
    assert texts(thread) == [
        "Here is our first meeting.",
        *(text for _, _, text in TOLD),
        "Thank you.",
    ]
    assert list(adapter.statement_order(thread[0].discussion.diagram_id).values()) == [1, 2, 3, 4, 5]


def test_a_cut_ending_on_a_recordings_last_line_shows_the_coder_no_later_line(
    coder, test_user_2, recording_cut, thread
):
    # R-1018, R-1017
    coding = Coding(cut_id=recording_cut.id, user_id=test_user_2.id, diagram_id=recording_cut.diagram_id)
    db.session.add(coding)
    db.session.commit()
    read = coder.get(f"/review/codings/{coding.id}/thread").get_json()
    assert read["start_statement_id"] == recording_cut.start_statement_id
    shown = read["turns"]
    assert [t["text"] for t in shown] == texts(thread[:4])
    assert [(t["who"], t["recorded"]) for t in shown] == [
        ("Ada", False),
        *((name, True) for name, _, _ in TOLD),
    ]
    assert texts(adapter.statements_between(recording_cut.diagram_id, thread[0].id, thread[3].id)) == texts(thread[:4])


def test_the_cut_placing_screen_names_every_line_and_marks_the_recordings(patrick, thread):
    # R-1018, R-1017
    read = patrick.get(f"/review/turns?discussion_id={thread[0].discussion_id}").get_json()
    assert [(t["who"], t["recorded"]) for t in read["turns"]] == [
        ("Ada", False),
        *((name, True) for name, _, _ in TOLD),
        ("Coach", False),
    ]
    assert {t["sitting_id"] for t in read["turns"]} == {thread[0].discussion_id}
    assert [s["id"] for s in read["sittings"]] == [thread[0].discussion_id]


def heard(lines) -> str:
    talk = [(name, text) for name, _, text in lines]
    return attached(
        "First meeting",
        transcription.written(talk, {n: n for n, _ in talk}, "First meeting", DAY),
    )


def test_a_cut_holding_the_whole_recording_reads_what_the_coach_read_in_the_chat(thread):
    # R-1018, R-1017
    replayed = adapter.replayed(thread)
    assert replayed == ["Here is our first meeting.", heard(TOLD)]
    assert replayed[1] == attached(thread[0].attachment_name, thread[0].attachment_text)


def test_a_cut_starting_at_the_recordings_third_line_reads_that_line_alone(thread):
    # R-1018, R-1017
    assert adapter.replayed(thread[3:]) == [heard(TOLD[2:])]


def test_a_cut_ending_at_the_recordings_second_line_reads_its_first_two(thread):
    # R-1018, R-1017
    assert adapter.replayed(thread[:3]) == ["Here is our first meeting.", heard(TOLD[:2])]


def test_a_cut_with_no_recording_replays_the_persons_words_as_before(turns):
    # R-0242
    assert adapter.replayed(turns) == [s.text for s in turns]


def test_the_scribe_the_ballots_quote_and_the_pairing_input_carry_the_speakers_name(
    recording_cut, thread
):
    # R-1018, R-1017
    line = thread[2]
    assert adapter.who(line) == "Ada Hale"
    assert items._line(line.id, {line.id: 3})["who"] == "Ada Hale"
    assert f"[line {line.id}] Ada Hale: My brother stopped calling." in pairing.transcript(recording_cut)
