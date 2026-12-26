"""Personal app REST surface: sessions, preferences, account, event CRUD."""

import datetime

import flask
import pytest

import btcopilot
from btcopilot import attachments, diagramjson, turnlog, turns
from btcopilot.discussions import open_session
from btcopilot.models.etc import AccessRight
from btcopilot.routes import Access
from btcopilot.routes.settings import PLAN_PLACEHOLDER
from btcopilot.extensions import db
from btcopilot.models import Author, Change, Discussion, Interaction, Statement
from btcopilot.models.turnevent import TurnEvent
from btcopilot.models.interaction import InteractionKind
from btcopilot.models import Diagram, License, Policy
from btcopilot.models.license import LicenseStatus
from btcopilot.models.preferences import (
    BugReports,
    ChatMode,
    PrefKey,
    Proactive,
    Spotlight,
    Theme,
)
from btcopilot.schema import (
    Cluster,
    DateCertainty,
    DiagramData,
    EventKind,
    ItemKind,
    Person,
    RelationshipKind,
    TraceKey,
    VariableShift,
    asdict,
)
from btcopilot.tests.conftest import Model, csrf_token, replied, said, version
from btcopilot.tests.test_attachments import send
from btcopilot.tests.test_turnhistory import coach
from btcopilot.toolbox import ToolName, Toolbox


@pytest.fixture
def token(web):
    return csrf_token(web)


@pytest.fixture
def family(test_user):
    """Three people to hang events on. Invented names only."""
    diagram = test_user.free_diagram
    data = diagram.get_diagram_data()
    data.people = [
        asdict(Person(id=1, name="Wren")),
        asdict(Person(id=2, name="Bo")),
        asdict(Person(id=3, name="Nell")),
    ]
    data.lastItemId = 3
    diagram.set_diagram_data(data)
    db.session.commit()
    return diagram


def post(web, token, url, body):
    return web.post(url, json=body, headers={"X-CSRFToken": token})


def patch(web, token, url, body):
    return web.patch(url, json=body, headers={"X-CSRFToken": token})


# ── sessions ────────────────────────────────────────────────────────────────


@pytest.mark.chat_flow(response="a coach reply", title="Sleep and the move")
def test_session_auto_titled_after_first_exchange(web, token, test_user):
    # R-0097
    post(web, token, "/app/chat", {"statement": "hello"})

    discussion = Discussion.query.one()
    assert discussion.title == "Sleep and the move"


@pytest.mark.chat_flow(title="Sleep and the move")
def test_session_title_kept_after_later_exchanges(web, token):
    # R-0097
    post(web, token, "/app/chat", {"statement": "one"})
    Discussion.query.one().update(title="Hand written")
    db.session.commit()
    post(web, token, "/app/chat", {"statement": "two"})

    assert Discussion.query.one().title == "Hand written"


@pytest.mark.chat_flow
def test_session_list(web, token):
    # R-0097
    post(web, token, "/app/chat", {"statement": "hello"})

    sessions = web.get("/app/sessions").get_json()
    assert len(sessions) == 1
    assert sessions[0]["message_count"] == 2
    assert sessions[0]["summary"]
    assert sessions[0]["last_activity"]


def test_session_create(web, token, test_user):
    # R-0894
    response = post(web, token, "/app/sessions", {})
    assert response.status_code == 201
    assert response.get_json()["message_count"] == 0
    assert Discussion.query.one().diagram_id == test_user.free_diagram_id


@pytest.mark.chat_flow
def test_session_switch_by_last_activity(web, token):
    # R-0347
    first = post(web, token, "/app/chat", {"statement": "one"}).get_json()
    second = post(web, token, "/app/sessions", {}).get_json()
    post(
        web,
        token,
        f"/app/sessions/{first['discussion_id']}/statements",
        {"statement": "back to the first"},
    )

    listed = web.get("/app/sessions").get_json()
    assert [s["id"] for s in listed] == [first["discussion_id"], second["id"]]


@pytest.mark.chat_flow(response="a coach reply")
def test_session_statements(web, token):
    # R-0016
    created = post(web, token, "/app/chat", {"statement": "hello"}).get_json()

    session = web.get(f"/app/sessions/{created['discussion_id']}").get_json()
    assert [(s["role"], s["text"]) for s in session["statements"]] == [
        ("user", "hello"),
        ("coach", "a coach reply"),
    ]


def test_session_rename(web, token):
    # R-0097
    created = post(web, token, "/app/sessions", {}).get_json()

    renamed = patch(
        web, token, f"/app/sessions/{created['id']}", {"title": "The move"}
    )
    assert renamed.get_json()["title"] == "The move"
    assert db.session.get(Discussion, created["id"]).title == "The move"


@pytest.mark.chat_flow(response="a coach reply")
def test_session_delete_keeps_the_record(web, token, test_user):
    # R-0019
    created = post(web, token, "/app/chat", {"statement": "hello"}).get_json()
    events = len(test_user.free_diagram.get_diagram_data().events)

    response = web.delete(
        f"/app/sessions/{created['discussion_id']}", headers={"X-CSRFToken": token}
    )
    assert response.status_code == 204
    assert db.session.get(Discussion, created["discussion_id"]) is None
    assert len(test_user.free_diagram.get_diagram_data().events) == events


@pytest.mark.chat_flow(response="a coach reply")
def test_session_delete_keeps_the_edits_its_words_made(
    web, token, test_user, foreign_keys
):
    # R-0019
    created = post(web, token, "/app/chat", {"statement": "hello"}).get_json()
    said = Statement.query.filter_by(discussion_id=created["discussion_id"]).first()
    change = Change(
        diagram_id=test_user.free_diagram_id,
        statement_id=said.id,
        turn_id="t1",
        author=Author.Coach,
        deltas=[],
    )
    look = Interaction(
        diagram_id=test_user.free_diagram_id,
        statement_id=said.id,
        kind=InteractionKind.Look,
        item_kind=ItemKind.Person,
    )
    db.session.add_all([change, look])
    db.session.commit()

    response = web.delete(
        f"/app/sessions/{created['discussion_id']}", headers={"X-CSRFToken": token}
    )
    assert response.status_code == 204
    db.session.expire_all()
    assert (change.statement_id, look.statement_id) == (None, None)


def test_session_delete_of_another_user_is_not_found(web, token, test_user_2):
    # R-0080
    other = Discussion(user_id=test_user_2.id, summary="theirs")
    db.session.add(other)
    db.session.commit()

    response = web.delete(
        f"/app/sessions/{other.id}", headers={"X-CSRFToken": token}
    )
    assert response.status_code == 404
    assert db.session.get(Discussion, other.id) is not None


def test_session_rename_rejects_unknown_field(web, token):
    # R-0453
    created = post(web, token, "/app/sessions", {}).get_json()

    response = patch(
        web, token, f"/app/sessions/{created['id']}", {"summary": "x"}
    )
    assert response.status_code == 400


def test_chat_requires_json(web, token):
    # R-0453
    response = web.post("/app/chat", data="hello", headers={"X-CSRFToken": token})
    assert response.status_code == 415


def test_a_refused_file_is_answered_with_its_words_alone(web, token):
    # R-0830
    response = send(web, token, "notes.docx", b"PK")
    assert (response.status_code, response.get_data(as_text=True)) == (
        415,
        attachments.UNKNOWN,
    )


@pytest.mark.chat_flow
def test_chat_hands_the_turn_the_time_zone_sent_with_the_words(web, token, monkeypatch):
    # R-0760
    """The browser's zone rides beside the words and reaches the worker's task;
    a name the server does not know, or none, is handed on as none (UTC)."""
    handed = []

    def enqueue(*args, **kwargs):
        handed.append(kwargs.get("zone"))
        return turns.run(*args, **kwargs)

    monkeypatch.setattr("btcopilot.turns.enqueue", enqueue)
    for body in (
        {"statement": "hi", "time_zone": "America/Anchorage"},
        {"statement": "hi", "time_zone": "Mars/Olympus"},
        {"statement": "hi"},
    ):
        assert post(web, token, "/app/chat", body).status_code == 202
    assert handed == ["America/Anchorage", None, None]


def test_session_of_another_user_is_not_found(web, token, test_user_2):
    # R-0080
    other = Discussion(user_id=test_user_2.id, summary="theirs")
    db.session.add(other)
    db.session.commit()

    assert web.get(f"/app/sessions/{other.id}").status_code == 404


# ── chips ───────────────────────────────────────────────────────────────────
@pytest.mark.chat_flow(
    response="That sits in [[event:10|two winters]], with [[person:1|Wren]]."
)
def test_chat_keeps_the_chips_the_record_resolves(web, token, family):
    # R-0072, R-0085
    """Chips are the primitive (R-0072): they live in the words the page
    renders. Three kinds only — event, cluster, person."""
    data = family.get_diagram_data()
    data.events = [
        {
            "id": 10,
            "kind": EventKind.Shift.value,
            "person": 1,
            "title": "Slept badly",
            "dateTime": "2010-03-01",
        }
    ]
    family.set_diagram_data(data)
    db.session.commit()

    body = replied(post(web, token, "/app/chat", {"statement": "hi"}))
    assert body["statement"] == (
        "That sits in [[event:10|two winters]], with [[person:1|Wren]]."
    )

    stored = Statement.query.order_by(Statement.order).all()[-1]
    assert stored.text == body["statement"]


@pytest.mark.chat_flow(response="I mean [[person:99|someone]].")
def test_a_chip_pointing_at_nothing_becomes_its_own_words(web, token, family):
    # R-0085
    body = replied(post(web, token, "/app/chat", {"statement": "hi"}))
    assert body["statement"] == "I mean someone."


@pytest.fixture
def dated(family):
    """Two dated events and a cluster over them, so there is a cluster to aim at."""
    data = family.get_diagram_data()
    data.events = [
        {
            "id": 10,
            "kind": EventKind.Shift.value,
            "person": 1,
            "title": "Slept badly",
            "dateTime": "2010-03-01",
        },
        {
            "id": 11,
            "kind": EventKind.Shift.value,
            "person": 1,
            "dateTime": "2010-06-01",
        },
    ]
    data.clusters = [
        asdict(
            Cluster(
                id="c1",
                title="A run",
                summary="",
                eventIds=[10, 11],
                startDate="2010-03-01",
            )
        )
    ]
    data.lastItemId = 11
    family.set_diagram_data(data)
    db.session.commit()
    return family


def test_clusters_survive_a_server_side_write(dated):
    # R-0076
    """The cluster chip aims at a stored cluster, so a server write that keeps
    events but drops clusters would silently kill it."""
    data = dated.get_diagram_data()
    data.events[0]["description"] = "edited"
    dated.set_diagram_data(data)
    db.session.commit()
    assert [c["id"] for c in dated.get_diagram_data().clusters] == ["c1"]

@pytest.mark.chat_flow(response="That cluster: [[cluster:c1|the run]].")
def test_a_cluster_chip_survives_when_the_record_holds_it(web, token, dated):
    # R-0072, R-0085
    body = replied(post(web, token, "/app/chat", {"statement": "hi"}))
    assert body["statement"] == "That cluster: [[cluster:c1|the run]]."


@pytest.mark.chat_flow(response="Off the line: [[cluster:c9|elsewhere]].")
def test_a_cluster_chip_the_record_does_not_hold_is_dropped(web, token, dated):
    # R-0085
    body = replied(post(web, token, "/app/chat", {"statement": "hi"}))
    assert body["statement"] == "Off the line: elsewhere."


@pytest.mark.chat_flow(response="An undated one: [[event:12|that]].")
def test_a_chip_may_name_an_undated_event(web, token, dated):
    # R-0072
    """The old chip mechanism could only aim at the drawn line, so an undated
    event was dropped. A chip is a reference into the record, and the record
    holds undated events."""
    data = dated.get_diagram_data()
    data.events = data.events + [
        {"id": 12, "kind": EventKind.Shift.value, "person": 1, "dateTime": None}
    ]
    dated.set_diagram_data(data)
    db.session.commit()

    body = replied(post(web, token, "/app/chat", {"statement": "hi"}))
    assert body["statement"] == "An undated one: [[event:12|that]]."


# ── preferences ─────────────────────────────────────────────────────────────


def test_preferences_defaults(web, test_user):
    # R-0099, R-0017
    body = web.get("/app/preferences").get_json()
    assert body == {
        PrefKey.Speak.value: False,
        PrefKey.Proactive.value: Proactive.Never.value,
        PrefKey.Mode.value: ChatMode.Text.value,
        PrefKey.Theme.value: Theme.System.value,
        PrefKey.Spotlight.value: Spotlight.Unified.value,
        PrefKey.HowItWorks.value: True,
        PrefKey.LineHint.value: True,
        PrefKey.TaskCardSeen.value: None,
        PrefKey.BugReports.value: BugReports.Ask.value,
        PrefKey.ShadowModels.value: [],
        PrefKey.ShadowSince.value: None,
        "shadow_expires_at": None,
        "first_name": test_user.first_name,
        "last_name": test_user.last_name,
        "birthdate": None,
        "shadow_candidates": ["sonnet"],
    }


def test_preferences_round_trip(web, token, test_user):
    # R-0099
    body = patch(
        web,
        token,
        "/app/preferences",
        {
            PrefKey.Speak.value: True,
            PrefKey.Theme.value: Theme.Dark.value,
            "first_name": "Wren",
            "birthdate": "1984-02-29",
        },
    ).get_json()
    assert body[PrefKey.Speak.value] is True
    assert body[PrefKey.Theme.value] == Theme.Dark.value
    assert body["birthdate"] == "1984-02-29"

    assert test_user.pref(PrefKey.Theme) is Theme.Dark
    assert test_user.birthdate == datetime.date(1984, 2, 29)
    assert web.get("/app/preferences").get_json()["first_name"] == "Wren"


def test_preferences_rejects_unknown_key(web, token):
    # R-0453
    assert (
        patch(web, token, "/app/preferences", {"colour": "blue"}).status_code
        == 400
    )


def test_preferences_rejects_bad_value(web, token):
    # R-0453
    response = patch(
        web, token, "/app/preferences", {PrefKey.Theme.value: "aubergine"}
    )
    assert response.status_code == 400


# ── account ─────────────────────────────────────────────────────────────────


def test_account(web, test_user):
    # R-0100
    policy = Policy(code="beta", name="Beta")
    db.session.add(policy)
    db.session.flush()
    db.session.add(License(user_id=test_user.id, policy_id=policy.id, active=True))
    db.session.commit()

    body = web.get("/app/account").get_json()
    assert body["email"] == test_user.username
    assert body["plan"] == PLAN_PLACEHOLDER
    assert body["sign_in_method"] == "password"
    assert [l["policy"] for l in body["licenses"]] == ["Beta"]
    assert body["licenses"][0]["status"] == LicenseStatus.Active.value
    assert test_user.free_diagram_id in [d["id"] for d in body["diagrams"]]


def test_account_license_status_follows_the_license(web, test_user):
    # R-0100
    policy = Policy(code="beta", name="Beta")
    db.session.add(policy)
    db.session.flush()
    db.session.add(
        License(user_id=test_user.id, policy_id=policy.id, active=True, canceled=True)
    )
    db.session.commit()

    body = web.get("/app/account").get_json()
    assert body["licenses"][0]["status"] == LicenseStatus.Canceled.value


# ── diagram access ──────────────────────────────────────────────────────────


def test_read_only_grant_is_not_listed_or_writable(web, token, test_user, test_user_2):
    # R-0080
    shared = Diagram(
        user_id=test_user_2.id, name="Shared Family", data=diagramjson.dumps({})
    )
    db.session.add(shared)
    db.session.commit()
    shared.grant_access(test_user, btcopilot.ACCESS_READ_ONLY, _commit=True)

    listed = web.get("/app/diagrams").get_json()
    assert shared.id not in {d["id"] for d in listed}

    response = post(web, token, f"/app/diagrams/{shared.id}/select", {})
    assert response.status_code == 404
    assert test_user.current_diagram_id is None

    # Force the app onto the read-only diagram the way a stale current_diagram_id
    # would, bypassing the switcher, and confirm the writing routes still refuse.
    test_user.current_diagram_id = shared.id
    db.session.commit()

    assert post(web, token, "/app/people", {"name": "Nova"}).status_code == 403
    assert shared.get_diagram_data().people == []


@pytest.fixture
def theirs(test_user_2):
    """Another person's diagram with a question on it and one sitting said in."""
    asked = {"id": "q1", "text": "Who?", "kind": "fact", "state": "asked", "asked_at": None}
    diagram = Diagram(
        user_id=test_user_2.id,
        name="Their Family",
        data=diagramjson.dumps({"questions": [asked]}),
    )
    db.session.add(diagram)
    db.session.flush()
    sitting = open_session(test_user_2, diagram)
    db.session.add(
        Statement(
            discussion_id=sitting.id,
            speaker_id=sitting.chat_user_speaker_id,
            text="My mother moved in.",
        )
    )
    db.session.commit()
    return diagram


def view(admin, diagram):
    return admin.post(
        f"/app/diagrams/{diagram.id}/select",
        json={},
        headers={"X-CSRFToken": csrf_token(admin)},
    )


def test_an_admin_finds_a_person_by_name_and_opens_their_diagram_read_only(
    admin, test_user, test_user_2, theirs
):
    # R-0080
    found = admin.get("/app/users", query_string={"q": "tESTER 2"}).get_json()
    assert found == [
        {"id": test_user_2.id, "username": test_user_2.username, "name": "Unit Tester 2"}
    ]

    listed = admin.get(f"/app/diagrams?user_id={test_user_2.id}").get_json()
    assert theirs.id in {d["id"] for d in listed}

    opened = view(admin, theirs)
    assert opened.status_code == 200
    assert opened.get_json()["access"] == Access.AdminView
    assert opened.get_json()["owner"] == "Unit Tester 2"
    assert test_user.current_diagram_id == theirs.id
    assert AccessRight.query.filter_by(user_id=test_user.id, diagram_id=theirs.id).count() == 0

    said = admin.get("/app/statements").get_json()
    assert [s["text"] for s in said] == ["My mother moved in."]
    sitting = admin.get("/app/sessions").get_json()[0]["id"]
    assert admin.get(f"/app/sessions/{sitting}").status_code == 200
    drawer = admin.get(f"/app/sessions?diagram_id={theirs.id}")
    assert [s["id"] for s in drawer.get_json()] == [sitting]


def test_a_person_found_by_an_admin_lists_their_diagrams_as_theirs_not_the_admins(
    admin, test_user_2, theirs
):
    # R-0952
    listed = admin.get(f"/app/diagrams?user_id={test_user_2.id}").get_json()
    found = next(d for d in listed if d["id"] == theirs.id)
    assert (found["owned"], found["access"]) == (False, Access.AdminView)
    assert found["owner_name"] == test_user_2.first_name


def test_a_page_reads_the_diagram_it_names_whatever_the_account_is_on(
    admin, test_user, theirs
):
    # R-0080
    assert test_user.current_diagram_id is None
    q = {"diagram_id": theirs.id}
    said = admin.get("/app/statements", query_string=q).get_json()
    assert [s["text"] for s in said] == ["My mother moved in."]
    sittings = admin.get("/app/sessions", query_string=q).get_json()
    assert [s["id"] for s in sittings] == [said[0]["session_id"]]
    assert admin.get(f"/app/sessions/{sittings[0]['id']}").status_code == 200
    assert admin.get("/app/timeline", query_string=q).status_code == 200
    assert admin.post(
        f"/app/chat?diagram_id={theirs.id}",
        json={"statement": "hello"},
        headers={"X-CSRFToken": csrf_token(admin)},
    ).status_code == 403


def test_a_diagram_the_caller_may_not_open_is_not_found_by_its_id(web, theirs):
    # R-0080
    for path in ("/app/statements", "/app/sessions", "/app/timeline"):
        assert web.get(path, query_string={"diagram_id": theirs.id}).status_code == 404


@pytest.mark.parametrize(
    "method, path, body",
    [
        ("post", "/app/chat", {"statement": "hello"}),
        ("post", "/app/sessions", {}),
        ("post", "/app/people", {"name": "Nova"}),
        ("post", "/app/events", {"kind": "shift", "description": "moved"}),
        ("patch", "/app/questions/q1", {"state": "dismissed"}),
        ("post", "/app/play", {"cluster_id": "c1"}),
        ("patch", "/app/sessions/{sitting}", {"title": "Mine now"}),
        ("delete", "/app/sessions/{sitting}", None),
        ("post", "/app/sessions/{sitting}/statements", {"statement": "hello"}),
        ("post", "/app/case-report-rewrites", {}),
        ("post", "/app/pair_bonds", {"person_a": 1, "person_b": 2}),
        ("patch", "/app/people/1", {"name": "Nova"}),
        ("delete", "/app/people/1", None),
        ("patch", "/app/events/3", {"description": "moved"}),
        ("delete", "/app/events/3", None),
        ("post", "/app/transcriptions", None),
        ("delete", "/app/transcriptions/t1", None),
        ("post", "/app/recordings/voices", {"utterances": []}),
        ("post", "/app/turns/held/stop", None),
        ("post", "/app/turns/kept/resume", None),
    ],
)
def test_an_admin_viewing_a_diagram_writes_nothing_on_it(
    admin, test_user, test_license, theirs, method, path, body
):
    # R-0080, R-0952
    data = theirs.get_diagram_data()
    data.people = [{"id": 1, "name": "Ann"}, {"id": 2, "name": "Bo"}]
    data.events = [{"id": 3, "kind": EventKind.Shift.value, "person": 1}]
    theirs.set_diagram_data(data)
    view(admin, theirs)
    sitting = Discussion.query.filter_by(diagram_id=theirs.id).one()
    db.session.add(
        TurnEvent(
            turn_id="kept",
            discussion_id=sitting.id,
            seq=0,
            kind=turnlog.TurnEventKind.Text.value,
            payload={},
        )
    )
    db.session.commit()
    turnlog.start(sitting.id, "held")
    stored = theirs.data
    before = (Statement.query.count(), Discussion.query.count(), Change.query.count())

    refused = getattr(admin, method)(
        path.format(sitting=sitting.id),
        json=body,
        headers={"X-CSRFToken": csrf_token(admin)},
    )
    assert refused.status_code == 403
    assert "read-only" in refused.get_data(as_text=True)
    db.session.expire_all()
    assert (Statement.query.count(), Discussion.query.count(), Change.query.count()) == before
    assert sitting.title is None
    assert theirs.data == stored


def test_someone_who_is_not_an_admin_cannot_open_another_persons_diagram(
    web, token, test_user, theirs
):
    # R-0080
    assert post(web, token, f"/app/diagrams/{theirs.id}/select", {}).status_code == 404
    assert test_user.current_diagram_id is None


def test_a_search_needs_two_letters(admin):
    # R-0080
    assert admin.get("/app/users?q=t").status_code == 400


def test_only_an_admin_finds_people_or_lists_their_diagrams(web, test_user_2):
    # R-0080
    assert web.get("/app/users?q=Unit").status_code == 403
    assert web.get(f"/app/diagrams?user_id={test_user_2.id}").status_code == 403


# ── event CRUD ──────────────────────────────────────────────────────────────


SHIFT = {
    "kind": EventKind.Shift.value,
    "person": 1,
    "title": "Slept badly",
    "description": "Sleep got worse",
    "dateTime": "2019-04-02",
    "dateCertainty": DateCertainty.Approximate.value,
    "symptom": VariableShift.Up.value,
    "relationship": RelationshipKind.Conflict.value,
    "relationshipTargets": [2],
}


def test_event_round_trip(web, token, family):
    # R-0141
    created = post(web, token, "/app/events", SHIFT)
    assert created.status_code == 201
    event = created.get_json()
    assert event["id"] > 0
    assert event["dateTime"] == "2019-04-02"
    assert event["relationshipTargets"] == [2]

    read = web.get("/app/timeline").get_json()
    assert [p["event_id"] for lane in read["lanes"] for p in lane["points"]] == [
        event["id"]
    ]

    updated = patch(
        web,
        token,
        f"/app/events/{event['id']}",
        {"description": "Sleep improved", "symptom": VariableShift.Down.value},
    ).get_json()
    assert updated["description"] == "Sleep improved"
    assert updated["symptom"] == VariableShift.Down.value
    assert updated["dateTime"] == "2019-04-02"

    assert (
        web.delete(
            f"/app/events/{event['id']}", headers={"X-CSRFToken": token}
        ).status_code
        == 204
    )
    assert family.get_diagram_data().events == []


def test_a_named_record_takes_the_write_and_a_stranger_s_does_not(
    web, token, family, test_user, test_user_2
):
    # R-0080
    """The coding screen writes onto the record its coding is of, which it names
    on the request; a record the user may not write is refused."""
    mine = Diagram(user_id=test_user.id, name="Coding", data=diagramjson.dumps({}))
    mine.set_diagram_data(family.get_diagram_data())
    theirs = Diagram(
        user_id=test_user_2.id, name="Theirs", data=diagramjson.dumps({})
    )
    db.session.add_all([mine, theirs])
    db.session.commit()

    created = post(web, token, f"/app/events?diagram_id={mine.id}", SHIFT)
    assert created.status_code == 201
    assert [e["description"] for e in mine.get_diagram_data().events] == [
        "Sleep got worse"
    ]
    assert family.get_diagram_data().events == []

    event_id = created.get_json()["id"]
    assert (
        patch(
            web,
            token,
            f"/app/events/{event_id}?diagram_id={mine.id}",
            {"description": "Sleep improved"},
        ).get_json()["description"]
        == "Sleep improved"
    )
    assert (
        web.delete(
            f"/app/events/{event_id}?diagram_id={mine.id}",
            headers={"X-CSRFToken": token},
        ).status_code
        == 204
    )
    assert mine.get_diagram_data().events == []

    refused = post(web, token, f"/app/people?diagram_id={theirs.id}", {"name": "Nova"})
    assert refused.status_code == 404
    assert theirs.get_diagram_data().people == []


def test_a_hand_added_couple_event_adds_the_couples_bond(web, token, family):
    # R-0593
    created = post(
        web,
        token,
        "/app/events",
        {
            "kind": EventKind.Married.value,
            "person": 1,
            "spouse": 2,
            "dateTime": "1990-06-01",
            "dateCertainty": DateCertainty.Certain.value,
        },
    )
    assert created.status_code == 201
    bonds = family.get_diagram_data().pair_bonds
    assert [(b["person_a"], b["person_b"], b["married"]) for b in bonds] == [(1, 2, True)]


def test_a_hand_edited_date_is_stored_as_text_like_the_coachs(web, token, family):
    # R-0084
    event = post(web, token, "/app/events", SHIFT).get_json()
    patch(web, token, f"/app/events/{event['id']}", {"endDateTime": "2019-05-01"})
    db.session.refresh(family)
    stored = family.get_diagram_data().events[0]
    assert (stored["dateTime"], stored["endDateTime"]) == ("2019-04-02", "2019-05-01")


def test_a_hand_edited_bad_date_is_refused_in_plain_words(web, token, family):
    # R-0453
    event = post(web, token, "/app/events", SHIFT).get_json()
    refused = patch(web, token, f"/app/events/{event['id']}", {"endDateTime": "spring"})
    assert (refused.status_code, refused.get_data(as_text=True)) == (
        400,
        'The end date "spring" could not be read. Give the year, month and day.',
    )


def test_event_write_takes_the_diagram_lock(web, token, family):
    # R-0084
    before = family.version
    post(web, token, "/app/events", SHIFT)
    db.session.refresh(family)
    assert family.version == before + 1


def test_a_hand_edit_of_an_event_is_logged_as_the_users_own_change(
    web, token, family, test_user
):
    # R-0084
    event = post(web, token, "/app/events", SHIFT).get_json()
    last = Change.query.order_by(Change.id.desc()).first().id

    patch(web, token, f"/app/events/{event['id']}", {"description": "Sleep improved"})
    rows = Change.query.filter(Change.id > last).all()
    assert [(r.author, r.user_id, r.version) for r in rows] == [
        (Author.User, test_user.id, version(family))
    ]
    assert [(d["field"], d["before"], d["after"]) for d in rows[0].deltas] == [
        ("description", "Sleep got worse", "Sleep improved")
    ]


def test_the_coach_reads_a_hand_edit_among_the_recent_changes(web, token, family):
    # R-0084
    event = post(web, token, "/app/events", SHIFT).get_json()
    patch(web, token, f"/app/events/{event['id']}", {"description": "Sleep improved"})

    text, _ = Toolbox(family.id, "coach-turn").call(ToolName.ReadChanges.value, {})
    assert text.splitlines()[0] == (
        f'Version {version(family)}, user: event {event["id"]} '
        'description="Sleep improved"'
    )


def test_undo_puts_back_a_hand_edit_of_an_event(web, token, family):
    # R-0084
    event = post(web, token, "/app/events", SHIFT).get_json()
    patch(web, token, f"/app/events/{event['id']}", {"description": "Sleep improved"})

    Toolbox(family.id, "coach-turn").call(ToolName.Undo.value, {})
    db.session.expire_all()
    assert [e["description"] for e in family.get_diagram_data().events] == [
        "Sleep got worse"
    ]


def test_event_variables_dropped_when_kind_is_not_shift(web, token, family):
    # R-0144
    event = post(
        web, token, "/app/events", dict(SHIFT, kind=EventKind.Death.value)
    ).get_json()
    assert event["symptom"] is None
    assert event["relationship"] is None
    assert event["relationshipTargets"] == []


def test_event_switching_kind_drops_the_shift_values(web, token, family):
    # R-0144
    event = post(web, token, "/app/events", SHIFT).get_json()

    updated = patch(
        web,
        token,
        f"/app/events/{event['id']}",
        {"kind": EventKind.Death.value},
    ).get_json()
    assert updated["symptom"] is None
    assert updated["relationship"] is None
    assert updated["relationshipTargets"] == []


def test_event_targets_dropped_without_a_relationship(web, token, family):
    # R-0144
    body = dict(SHIFT)
    del body["relationship"]
    event = post(web, token, "/app/events", body).get_json()
    assert event["relationshipTargets"] == []


def test_event_triangles_kept_only_for_inside_and_outside(web, token, family):
    # R-0144, R-0076
    conflict = post(
        web,
        token,
        "/app/events",
        dict(SHIFT, relationshipTriangles=[3]),
    ).get_json()
    assert conflict["relationshipTriangles"] == []

    inside = post(
        web,
        token,
        "/app/events",
        dict(
            SHIFT,
            relationship=RelationshipKind.Inside.value,
            relationshipTriangles=[3],
        ),
    ).get_json()
    assert inside["relationshipTriangles"] == [3]


def test_event_rejects_unknown_field(web, token, family):
    # R-0453
    response = post(web, token, "/app/events", dict(SHIFT, mood="blue"))
    assert response.status_code == 400
    assert b"mood" in response.get_data()


def test_event_rejects_unknown_person(web, token, family):
    # R-0453
    response = post(web, token, "/app/events", dict(SHIFT, person=99))
    assert response.status_code == 400


def test_event_the_record_refuses_is_told_in_plain_words(web, token, family):
    # R-0453
    response = post(web, token, "/app/events", dict(SHIFT, endDateTime="2019-01-01"))
    assert response.status_code == 400
    assert response.get_data(as_text=True) == "The end date was before the start date."


def test_a_hand_edited_move_with_no_target_is_told_in_plain_words(web, token, family):
    # R-0585
    response = post(
        web, token, "/app/events", dict(SHIFT, relationship="toward", relationshipTargets=[])
    )
    assert response.status_code == 400
    assert response.get_data(as_text=True) == "Toward named no one it was aimed at."


def test_event_rejects_bad_kind(web, token, family):
    # R-0363
    assert (
        post(web, token, "/app/events", dict(SHIFT, kind="wedding")).status_code
        == 400
    )


def test_event_of_missing_id_is_404(web, token, family):
    # R-0453
    assert (
        patch(web, token, "/app/events/404", {"description": "x"}).status_code
        == 404
    )


# ── traceability ────────────────────────────────────────────────────────────


def test_timeline_reports_where_an_event_was_coded(web, family):
    # R-0140
    data = family.get_diagram_data()
    data.events = [
        {
            "id": 10,
            "kind": EventKind.Shift.value,
            "person": 1,
            "title": "Slept badly",
            "dateTime": "2019-04-02",
            "symptom": VariableShift.Up.value,
        }
    ]
    data.stamp_event_source([10], discussion_id=77)
    family.set_diagram_data(data)
    db.session.commit()

    body = web.get("/app/timeline").get_json()
    assert body["coded_in"] == {"10": {"discussion_id": 77, "statement_id": None}}


def test_timeline_omits_events_never_traced(web, family):
    # R-0140
    data = family.get_diagram_data()
    data.events = [
        {
            "id": 10,
            "kind": EventKind.Shift.value,
            "person": 1,
            "title": "Slept badly",
            "dateTime": "2010-03-01",
        }
    ]
    family.set_diagram_data(data)
    db.session.commit()

    assert web.get("/app/timeline").get_json()["coded_in"] == {}


def test_a_page_whose_token_went_stale_posts_with_the_one_any_answer_carries(web, monkeypatch):
    # R-0738
    coach(monkeypatch, Model(said("Tell me more.")))
    csrf_token(web)
    with web.session_transaction() as session:
        session.pop("csrf_token")
    # the test's one app context would otherwise hand back the token it cached
    flask.g.pop("csrf_token", None)

    fresh = web.get("/app/sessions").headers.get("X-CSRFToken")
    response = web.post("/app/chat", json={"statement": "My sister is Nell."}, headers={"X-CSRFToken": fresh})
    assert response.status_code != 400, response.get_data(as_text=True)
