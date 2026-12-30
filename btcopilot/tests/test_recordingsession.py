"""A recording sent in the chat is also kept as a session of its own: each turn
of talk a line with its speaker, read back by whoever may read the message it
came in, and never reaching any reader of the coach's conversations (R-1017).
AssemblyAI and the model are stood in for here.

Invented names and words only.
"""

import datetime

import flask
import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

import btcopilot
from btcopilot import discussions, questions, shadow, transcription
from btcopilot.admin import catchup, flow
from btcopilot.extensions import db
from btcopilot.models import (
    Discussion,
    DiscussionKind,
    SpeakerType,
    Statement,
    UnsentRecording,
)
from btcopilot.review.models import Coding, Cut
from btcopilot.schema import Person, PersonKind, asdict
from btcopilot.tests.conftest import Model, said
from btcopilot.tests.repo import REPO
from btcopilot.tests.review.test_migration import revision
from btcopilot.tests.test_recordings import (  # noqa: F401  fixtures
    UTTERANCES,
    VOICES,
    family,
    form,
    send,
    service,
    token,
)
from btcopilot.tests.test_turnhistory import coach
from btcopilot.toolbox import EvidenceKind, ToolError, Toolbox, said_before, said_on

TURN = "a" * 32


def recording(web, token, monkeypatch, voices=VOICES, **more) -> Discussion:
    coach(monkeypatch, Model(said("Thank you.")))
    sent = send(web, token, form(voices, turn_id=TURN, **more))
    assert sent.status_code == 202, sent.get_data(as_text=True)
    return Discussion.query.filter_by(kind=DiscussionKind.Recording).one()


@pytest.fixture
def heard(web, token, service, family, monkeypatch):
    return recording(web, token, monkeypatch)


def lines(session: Discussion) -> list[tuple]:
    return [
        (s.speaker.name, s.speaker.person_id, s.speaker.type, s.text)
        for s in session.statements
    ]


def message() -> Statement:
    return Statement.query.filter_by(turn_id=TURN).filter(
        Statement.attachment_name.isnot(None)
    ).one()


def test_a_clinician_and_two_people_are_kept_as_lines_of_the_recordings_own_session(
    heard, test_user, family
):
    # R-1017, R-1008
    assert lines(heard) == [
        ("The clinician", None, SpeakerType.Expert, "What brings you both in today?"),
        ("Ada Hale", 1, SpeakerType.Subject, "Hugh and I keep fighting about his mother. It started when she moved in."),
        ("Hugh Hale", 2, SpeakerType.Subject, "That's not how I remember it, Ada."),
        ("The clinician", None, SpeakerType.Expert, "Tell me more."),
    ]
    assert [s.order for s in heard.statements] == [1, 2, 3, 4]
    assert {s.turn_id for s in heard.statements} == {None}
    assert (heard.user_id, heard.diagram_id, heard.sent_in_statement_id) == (
        test_user.id,
        family.id,
        message().id,
    )
    assert (heard.title, heard.discussion_date) == ("First meeting", datetime.date(2026, 10, 12))
    assert (heard.chat_user_speaker_id, heard.chat_ai_speaker_id) == (None, None)


def test_the_text_the_coach_reads_and_the_lines_come_from_the_same_turns(heard):
    # R-1017, R-1011
    blocks = message().attachment_text.split("\n\n")[1:]
    assert blocks == [f"{name}\n{text}" for name, _, _, text in lines(heard)]


def test_a_recording_with_no_clinician_keeps_everyone_a_subject(
    web, token, service, family, monkeypatch
):
    # R-1017, R-1009
    heard = recording(
        web, token, monkeypatch, '{"A": {"person_id": 2}, "B": {"person_id": 1}, "C": {"person_id": 2}}'
    )
    assert {s.speaker.type for s in heard.statements} == {SpeakerType.Subject}
    assert [s.speaker.name for s in heard.statements] == ["Hugh Hale", "Ada Hale", "Hugh Hale", "Hugh Hale"]


def test_two_clinicians_are_two_experts_each_under_their_name(
    web, token, service, family, monkeypatch
):
    # R-1029, R-1017
    heard = recording(
        web,
        token,
        monkeypatch,
        '{"A": {"clinician": true, "name": "Dr. Lena Ortiz"}, "B": {"clinician": true}, "C": {"person_id": 2}}',
    )
    assert {(s.name, s.person_id, s.type) for s in heard.speakers} == {
        ("Dr. Lena Ortiz", None, SpeakerType.Expert),
        ("The clinician", None, SpeakerType.Expert),
        ("Hugh Hale", 2, SpeakerType.Subject),
    }
    assert message().attachment_text.startswith(
        "Recording: First meeting\nRecorded on 12 October 2026.\n"
        "Speakers: Dr. Lena Ortiz, The clinician, Hugh Hale."
    )


def test_a_name_with_no_person_is_refused_and_nothing_is_kept(
    web, token, service, family, monkeypatch
):
    # R-1028
    coach(monkeypatch, Model(said("Thank you.")))
    sent = send(
        web,
        token,
        form(
            '{"A": {"clinician": true}, "B": {"person_id": 1}, "C": {"name": "Uncle Rory"}}',
            turn_id=TURN,
        ),
    )
    assert sent.status_code == 400
    assert Discussion.query.filter_by(kind=DiscussionKind.Recording).count() == 0


def test_a_person_made_before_the_send_is_the_speakers_person(
    web, token, service, family, monkeypatch
):
    # R-1017, R-1008
    data = family.get_diagram_data()
    data.people.append(asdict(Person(id=3, name="Rory", last_name="Hale", gender=PersonKind.Male)))
    data.lastItemId = 3
    family.set_diagram_data(data)
    db.session.commit()
    heard = recording(
        web, token, monkeypatch, '{"A": {"clinician": true}, "B": {"person_id": 1}, "C": {"person_id": 3}}'
    )
    assert ("Rory Hale", 3, SpeakerType.Subject, "That's not how I remember it, Ada.") in lines(heard)


def test_a_try_again_of_the_same_message_keeps_nothing_twice(
    web, token, service, family, monkeypatch, heard
):
    # R-1017, R-0182
    again = send(web, token, form(VOICES, turn_id=TURN))
    assert again.status_code == 202
    assert Discussion.query.filter_by(kind=DiscussionKind.Recording).count() == 1
    assert Statement.query.filter_by(discussion_id=heard.id).count() == 4


def test_the_thread_names_the_recordings_session_on_its_message_only(web, heard):
    # R-1017
    thread = web.get("/app/statements").get_json()
    assert [s["recording_session_id"] for s in thread] == [
        heard.id if s["id"] == message().id else None for s in thread
    ]
    assert heard.id not in {s["session_id"] for s in thread}


def test_a_recordings_session_reads_back_its_lines_with_their_speakers(web, heard):
    # R-1017
    read = web.get(f"/app/sessions/{heard.id}").get_json()
    assert (read["title"], read["date"]) == ("First meeting", "2026-10-12")
    assert [(s["speaker_name"], s["speaker_type"], s["text"]) for s in read["statements"]] == [
        (name, kind.value, text) for name, _, kind, text in lines(heard)
    ]


def test_each_line_names_its_speakers_row_and_person(web, heard):
    # R-1030, R-1017
    read = web.get(f"/app/sessions/{heard.id}").get_json()
    assert [(s["speaker_id"], s["speaker_person_id"]) for s in read["statements"]] == [
        (s.speaker_id, s.speaker.person_id) for s in heard.statements
    ]


def speaker(heard: Discussion, name: str) -> int:
    return next(s.id for s in heard.speakers if s.name == name)


def test_changing_who_the_speakers_are_rewrites_their_lines_and_the_text_only(
    web, token, heard, family
):
    # R-1030, R-1029
    before = family.get_diagram_data().people
    replies = Statement.query.count()
    hugh = speaker(heard, "Hugh Hale")
    answer = web.patch(
        f"/app/sessions/{heard.id}",
        json={
            "speakers": [
                {"id": speaker(heard, "The clinician"), "person_id": 2},
                {"id": hugh, "clinician": True, "name": "Dr. Lena Ortiz"},
            ]
        },
        headers={"X-CSRFToken": token},
    )
    assert answer.status_code == 200
    assert [
        (s["speaker_name"], s["speaker_type"], s["speaker_person_id"])
        for s in answer.get_json()["statements"]
    ] == [
        ("Hugh Hale", "subject", 2),
        ("Ada Hale", "subject", 1),
        ("Dr. Lena Ortiz", "expert", None),
        ("Hugh Hale", "subject", 2),
    ]
    db.session.expire_all()
    assert message().attachment_text == (
        "Recording: First meeting\n"
        "Recorded on 12 October 2026.\n"
        "Speakers: Hugh Hale, Ada Hale, Dr. Lena Ortiz.\n\n"
        "Hugh Hale\nWhat brings you both in today?\n\n"
        "Ada Hale\nHugh and I keep fighting about his mother. It started when she moved in.\n\n"
        "Dr. Lena Ortiz\nThat's not how I remember it, Ada.\n\n"
        "Hugh Hale\nTell me more."
    )
    assert Statement.query.count() == replies
    assert family.get_diagram_data().people == before


def test_a_speaker_of_another_recording_or_a_reader_is_refused(
    flask_app, web, token, heard, family, test_user_2
):
    # R-1030
    other = web.patch(
        f"/app/sessions/{heard.id}",
        json={"speakers": [{"id": heard.speakers[0].id + 100, "person_id": 1}]},
        headers={"X-CSRFToken": token},
    )
    assert other.status_code == 400
    flask_app.config["WTF_CSRF_METHODS"] = []
    family.grant_access(test_user_2, btcopilot.ACCESS_READ_ONLY, _commit=True)
    change = {"speakers": [{"id": heard.speakers[0].id, "person_id": 1}]}
    reader = other_client(flask_app, test_user_2)
    shared = reader.patch(f"/app/sessions/{heard.id}", json=change)
    assert shared.status_code == 404
    test_user_2.roles = btcopilot.ROLE_ADMIN
    db.session.commit()
    viewing = reader.patch(f"/app/sessions/{heard.id}", json=change)
    assert viewing.status_code == 403
    db.session.expire_all()
    assert heard.speakers[0].name == "The clinician"


def test_a_user_who_cannot_see_the_message_is_refused_its_recording(
    flask_app, heard, test_user_2
):
    # R-1017
    assert other_client(flask_app, test_user_2).get(f"/app/sessions/{heard.id}").status_code == 404


def test_a_recordings_session_is_not_renamed_or_written_into(web, token, heard):
    # R-1017
    headers = {"X-CSRFToken": token}
    assert web.patch(f"/app/sessions/{heard.id}", json={"title": "x"}, headers=headers).status_code == 404
    assert web.delete(f"/app/sessions/{heard.id}", headers=headers).status_code == 404


def test_deleting_the_chat_session_deletes_its_recording(web, token, heard):
    # R-1017
    chat = message().discussion_id
    assert web.delete(f"/app/sessions/{chat}", headers={"X-CSRFToken": token}).status_code == 204
    assert Discussion.query.filter_by(kind=DiscussionKind.Recording).count() == 0
    assert Statement.query.filter_by(discussion_id=heard.id).count() == 0


def test_the_sessions_list_and_its_counts_leave_the_recording_out(web, heard):
    # R-1017
    listed = web.get("/app/sessions").get_json()
    assert [s["id"] for s in listed] == [message().discussion_id]
    assert listed[0]["message_count"] == Statement.query.filter_by(
        discussion_id=message().discussion_id
    ).count()
    diagrams = web.get("/app/diagrams").get_json()
    assert {d["session_count"] for d in diagrams if d["id"] == heard.diagram_id} == {1}


def test_the_coachs_history_and_crisis_check_never_read_a_recordings_line(heard, test_user):
    # R-1017
    later = Statement(
        discussion_id=message().discussion_id,
        text="And another thing.",
        speaker_id=message().speaker_id,
        order=99,
    )
    db.session.add(later)
    db.session.commit()
    ids = {s.id for s in heard.statements}
    assert not ids & {s.id for s in said_before(later)}
    assert not ids & {s.id for s in said_on(heard.diagram_id, test_user.id)}


def test_the_coachs_search_finds_no_recordings_line(web, heard):
    # R-1017
    assert web.get("/app/sessions?words=fighting").get_json() == []


def test_the_coach_cannot_rest_an_impression_on_a_recordings_line(heard, test_user):
    # R-1017
    box = Toolbox(heard.diagram_id, TURN, user_id=test_user.id)
    with pytest.raises(ToolError):
        box._evidence({"kind": EvidenceKind.Statement.value, "id": heard.statements[0].id})


def test_the_case_report_and_questions_read_the_chat_sessions_only(heard, family):
    # R-1017
    assert heard.id not in {d.id for d in questions.sessions(family)}


def test_readers_keyed_by_a_turn_never_reach_a_recordings_line(heard):
    # R-1017
    keyed = Statement.query.filter(Statement.turn_id.isnot(None)).all()
    assert not {s.id for s in heard.statements} & {s.id for s in keyed}


def test_proactive_messages_and_sittings_read_the_chat_sessions_only(heard, test_user, family):
    # R-1017
    assert [d.id for d in discussions.chats(test_user, family.id)] == [message().discussion_id]


def test_the_catch_up_reads_no_recordings_line(heard, family):
    # R-1017
    _, mine, coach_said = catchup.said(family)
    assert not {s.id for s in heard.statements} & (set(mine) | set(coach_said))


def test_the_side_by_side_models_read_no_recordings_line(heard, test_user):
    # R-1017
    assert not {s.id for s in heard.statements} & {s.id for s in shadow._mine(test_user)}


def test_the_admin_flow_report_reads_no_recordings_line(heard):
    # R-1017
    stmts, _ = flow.stored()
    assert heard.id not in {s["did"] for s in stmts}


def other_client(flask_app, user):
    flask_app.test_client_class = flask.testing.FlaskClient
    client = flask_app.test_client(use_cookies=True)
    with client.session_transaction() as sess:
        sess["user_id"] = user.id
        sess["logged_in_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return client


def test_an_admin_viewing_the_diagram_reads_its_recording(flask_app, heard, test_user_2):
    # R-1017
    test_user_2.roles = btcopilot.ROLE_ADMIN
    db.session.commit()
    read = other_client(flask_app, test_user_2).get(f"/app/sessions/{heard.id}")
    assert read.status_code == 200
    assert len(read.get_json()["statements"]) == 4


def test_the_revision_adds_the_column_and_takes_it_away_on_sqlite():
    # R-1017, R-1055
    path = REPO / "btcopilot/migrations/versions/1b00000000c9_recording_session.py"
    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE statements (id INTEGER PRIMARY KEY)"))
        conn.execute(sa.text("CREATE TABLE discussions (id INTEGER PRIMARY KEY)"))
        with Operations.context(MigrationContext.configure(conn)):
            revision(path).upgrade()
            added = {c["name"] for c in sa.inspect(conn).get_columns("discussions")}
            keys = sa.inspect(conn).get_foreign_keys("discussions")
            kept = {c["name"] for c in sa.inspect(conn).get_columns("unsent_recordings")}
            revision(path).downgrade()
        after = {c["name"] for c in sa.inspect(conn).get_columns("discussions")}
        left = sa.inspect(conn).get_table_names()
    assert kept == set(UnsentRecording.__table__.columns.keys())
    assert "unsent_recordings" not in left
    assert "sent_in_statement_id" in added
    assert [(k["constrained_columns"], k["referred_table"]) for k in keys] == [
        (["sent_in_statement_id"], "statements")
    ]
    assert "sent_in_statement_id" not in after


def test_the_sends_answer_names_the_recordings_session_on_a_try_again_too(
    web, token, heard
):
    # R-1017, R-0182
    again = send(web, token, form(VOICES, turn_id=TURN)).get_json()
    assert again["recording_session_id"] == heard.id


def test_the_first_sends_answer_names_the_recordings_session(
    web, token, service, family, monkeypatch
):
    # R-1017
    coach(monkeypatch, Model(said("Thank you.")))
    sent = send(web, token, form(VOICES, turn_id=TURN)).get_json()
    heard = Discussion.query.filter_by(kind=DiscussionKind.Recording).one()
    assert sent["recording_session_id"] == heard.id


def test_an_admin_viewing_cuts_on_recording_lines_and_the_coder_sees_them(
    flask_app, heard, test_user_2
):
    # R-1018, R-1017
    flask_app.config["WTF_CSRF_METHODS"] = []
    test_user_2.roles = f"{btcopilot.ROLE_ADMIN},{btcopilot.ROLE_AUDITOR}"
    db.session.commit()
    admin = other_client(flask_app, test_user_2)
    ids = [s["id"] for s in admin.get(f"/app/sessions/{heard.id}").get_json()["statements"]]
    assert ids == [s.id for s in heard.statements]
    made = admin.post(
        "/review/cuts",
        json={"start_statement_id": ids[1], "end_statement_id": ids[2], "meeting_date": "2026-12-29"},
    )
    assert made.status_code == 201, made.get_data(as_text=True)
    cut = db.session.get(Cut, made.get_json()["id"])
    coding = Coding(cut_id=cut.id, user_id=test_user_2.id, diagram_id=heard.diagram_id)
    db.session.add(coding)
    db.session.commit()
    shown = admin.get(f"/review/codings/{coding.id}/thread").get_json()["turns"]
    assert [t["id"] for t in shown][-2:] == ids[1:3]
    assert [t["recorded"] for t in shown][-2:] == [True, True]


def nameless(family) -> None:
    data = family.get_diagram_data()
    data.people.append(asdict(Person(id=3, name=" ", last_name="")))
    data.lastItemId = 3
    family.set_diagram_data(data)
    db.session.commit()


def test_a_person_with_no_name_is_refused_as_a_speaker_on_the_send(
    web, token, service, family, monkeypatch
):
    # R-1028
    nameless(family)
    coach(monkeypatch, Model(said("Thank you.")))
    sent = send(
        web,
        token,
        form(
            '{"A": {"clinician": true}, "B": {"person_id": 1}, "C": {"person_id": 3}}',
            turn_id=TURN,
        ),
    )
    assert sent.status_code == 400
    assert "no name" in sent.get_data(as_text=True)
    assert Discussion.query.filter_by(kind=DiscussionKind.Recording).count() == 0
    assert Statement.query.filter_by(turn_id=TURN).count() == 0


def test_a_person_with_no_name_is_refused_as_a_speaker_on_a_change(
    web, token, heard, family
):
    # R-1030
    nameless(family)
    before = message().attachment_text
    refused = web.patch(
        f"/app/sessions/{heard.id}",
        json={"speakers": [{"id": speaker(heard, "Ada Hale"), "person_id": 3}]},
        headers={"X-CSRFToken": token},
    )
    assert refused.status_code == 400
    assert "no name" in refused.get_data(as_text=True)
    db.session.expire_all()
    assert speaker(heard, "Ada Hale")
    assert message().attachment_text == before


def test_a_recordings_session_names_the_people_who_have_no_name(web, heard, family):
    # R-1035, R-1030
    nameless(family)
    assert web.get(f"/app/sessions/{heard.id}").get_json()["unnamed_person_ids"] == [3]


def test_a_change_of_speakers_answers_with_the_people_who_have_no_name(
    web, token, heard, family
):
    # R-1035, R-1030
    nameless(family)
    changed = web.patch(
        f"/app/sessions/{heard.id}",
        json={"speakers": [{"id": speaker(heard, "Hugh Hale"), "person_id": 1}]},
        headers={"X-CSRFToken": token},
    )
    assert changed.get_json()["unnamed_person_ids"] == [3]
