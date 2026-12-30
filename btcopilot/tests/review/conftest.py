import datetime

import pytest
from mock import Mock, patch

import btcopilot
from btcopilot import diagramjson, extensions
from btcopilot.extensions import db
from btcopilot.models import Discussion, Speaker, SpeakerType, Statement
from btcopilot.models import Diagram
from btcopilot.review import choices, pairing, ruledraft
from btcopilot.review.models import Coding, Cut, Item, ReviewStatus
from btcopilot.tests.fixtures import web_client  # noqa: F401  autouse client


@pytest.fixture(autouse=True)
def no_csrf(flask_app):
    """The review's endpoints are JSON, driven here without a page to read a
    token from. One test puts the check back to prove it is on."""
    flask_app.config["WTF_CSRF_METHODS"] = []


@pytest.fixture(autouse=True)
def no_coach():
    """No test reaches the real coach; the drafting test scripts its own."""
    with patch.object(ruledraft, "draft", return_value={}) as drafted:
        yield drafted


TASKS = {pairing.TASK: pairing.built, choices.TASK: choices.written}
# The queue, stood in for: a job runs where it is sent.
QUEUE = Mock(send_task=lambda name, args, kwargs: TASKS[name](*args, **kwargs))


def plain(cut: Cut) -> choices.Answer:
    """The open vote's text, stood in for: two sentences per item on the
    ballot, naming each of its boxes by letter."""
    items = Item.query.filter_by(cut_id=cut.id).all()
    seen = pairing.seen(cut, items)
    return choices.Answer(
        [
            choices.Choice(
                item.id,
                "Ann worried. "
                + ", ".join(f"{{{x}}} differs" for x in choices.letters(boxes))
                + ".",
            )
            for item in items
            if (boxes := pairing.boxes(item, seen)).versions
            and item.status is ReviewStatus.Disputed
        ]
    )


class Plain:
    """The meter of the call that writes the open vote's text, answering
    `plain` with no model."""

    def __init__(self, user_id, diagram_id, turn_id, purpose):
        self.cut_id = int(turn_id.split("-")[1])

    def structured(self, *args, **kwargs):
        return plain(db.session.get(Cut, self.cut_id))


@pytest.fixture(autouse=True)
def worker():
    """No test reaches the queue or the model that writes the open vote's
    text; a test that checks that call stands in its own meter."""
    with patch.object(extensions, "celery", QUEUE), patch.object(
        choices, "Metered", Plain
    ):
        yield


def sign_in(flask_app, user, role):
    user.roles = role
    db.session.merge(user)
    db.session.commit()
    client = flask_app.test_client(use_cookies=True, user=user)
    client.user = user
    with client.session_transaction() as sess:
        sess["user_id"] = user.id
        sess["logged_in_at"] = datetime.datetime.now(
            datetime.timezone.utc
        ).isoformat()
    return client


@pytest.fixture
def patrick(flask_app, test_user):
    """The admin: the only one who opens a vote or ratifies (R-0273)."""
    return sign_in(flask_app, test_user, btcopilot.ROLE_ADMIN)


@pytest.fixture
def coder(flask_app, test_user_2):
    """Only the auditor role takes part in the coding work (R-0311)."""
    return sign_in(flask_app, test_user_2, btcopilot.ROLE_AUDITOR)


@pytest.fixture
def subscriber(flask_app, test_user_2):
    """A reader of the chat and nothing else: no coding role (R-0311)."""
    return sign_in(flask_app, test_user_2, btcopilot.ROLE_SUBSCRIBER)


@pytest.fixture
def case(test_user):
    diagram = Diagram(
        user_id=test_user.id, name="Case A", data=diagramjson.dumps({})
    )
    db.session.add(diagram)
    db.session.commit()
    return diagram


@pytest.fixture
def session(test_user, case):
    """A session of the case with four turns to cut."""
    discussion = Discussion(user_id=test_user.id, diagram_id=case.id)
    db.session.add(discussion)
    db.session.commit()
    subject = Speaker(
        discussion_id=discussion.id, name="Client", type=SpeakerType.Subject
    )
    db.session.add(subject)
    db.session.commit()
    for order in range(4):
        db.session.add(
            Statement(
                discussion_id=discussion.id,
                speaker_id=subject.id,
                text=f"turn {order}",
                order=order,
            )
        )
    db.session.commit()
    return discussion


@pytest.fixture
def turns(session):
    return sorted(session.statements, key=lambda s: s.order)


@pytest.fixture
def cut(test_user, session, turns):
    cut = Cut(
        diagram_id=session.diagram_id,
        start_statement_id=turns[0].id,
        end_statement_id=turns[1].id,
        user_id=test_user.id,
        meeting_date=datetime.date(2026, 10, 1),
    )
    db.session.add(cut)
    db.session.commit()
    return cut


def coded(user, cut, record: dict, done=True, agent=None) -> Coding:
    """A finished coding on a record with the given people and events. An
    `agent` makes it the coach's replay rather than a person's (R-0242)."""
    diagram = Diagram(
        user_id=user.id, name=f"coding by {user.id}", data=diagramjson.dumps(record)
    )
    db.session.add(diagram)
    db.session.flush()
    coding = Coding(
        cut_id=cut.id,
        user_id=user.id,
        diagram_id=diagram.id,
        done_at=datetime.datetime.utcnow() if done else None,
        agent=agent,
    )
    db.session.add(coding)
    db.session.commit()
    return coding


def person(person_id: int, name: str) -> dict:
    return {"id": person_id, "name": name, "gender": "female"}


def shift(event_id: int, person_id: int, description: str, date="2020-01-01") -> dict:
    return {
        "id": event_id,
        "kind": "shift",
        "person": person_id,
        "title": "Symptom got worse",
        "description": description,
        "symptom": "up",
        "dateTime": date,
    }


def ground_truth(case_id: int) -> dict:
    """What the meeting wrote into the ground truth diagram of that case."""
    case = db.session.get(Diagram, case_id)
    db.session.refresh(case)
    found = db.session.get(Diagram, case.ground_truth_diagram_id)
    db.session.refresh(found)
    return diagramjson.loads(found.data)
