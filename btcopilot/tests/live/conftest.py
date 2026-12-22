"""The live venue: one real coach turn on the private prompts, and the record it
leaves behind. It costs money and needs the prompts' key, so it never runs on CI
(R-0451). It always spends on ANTHROPIC_TESTING_KEY, never ANTHROPIC_API_KEY
(production's key); there is no fallback to the production key. Run it by hand:

    SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt uv run pytest \
        btcopilot/btcopilot/tests/live --e2e

Without --e2e every test here is skipped; with it and no key (either key), every
test fails.

A run checks the balance with one 1-token call first, charges every model call
at the app's own prices, stops at its cap, prints what it spent and leaves one
results file; `python -m btcopilot.tests.live.passrate` reads them back.

Every coach call is saved and replayed (replay.py). LIVE_REPLAY picks the mode:
`replay` (the default) replays a saved response and records a missing one;
`record` makes every call real and saves it again; `only` replays and fails on
a missing one, needs no testing key and spends nothing; `dump` replays and writes
each missing request to LIVE_REQUESTS for an answer on the Claude Code
subscription (answer.py), spending nothing.

The calibration against the API (README.md) sets LIVE_CAP, dollars for the
whole run: no call is made that could pass it, and each paid call is a ledger
line as it is paid. LIVE_STORE keeps its answers apart from the subscription's,
and LIVE_SAMPLES=1 runs a k of n case once.

LIVE_SCRIBE=production runs the scribe's cases on the scribe's own Gemini model
on GOOGLE_GEMINI_API_KEY: no Claude call is made, no Anthropic key is asked for,
Gemini's answers are never saved or replayed, and every call is charged at the
app's own price for the model that answered.
"""

import datetime
import enum
import os
from decimal import Decimal
import subprocess
from pathlib import Path

import pytest
from sqlalchemy import event

from btcopilot.coachmodel import CoachModel
from btcopilot import diagramjson, llmutil, provider, turnlog
from btcopilot.extensions import db
from btcopilot.geminimodel import GeminiModel
from btcopilot.models import Diagram, ModelCall
from btcopilot.pricing import cost
from btcopilot.promptdir import key_present
from btcopilot.provider import Provider
from btcopilot.schema import DiagramData
from btcopilot.tests.conftest import MACHINE, csrf_token, replied, wrote
from btcopilot.tests.live.criterion import WAITING
from btcopilot.tests.live.replay import STORE, Miss, Mode, Replay
from btcopilot.quality import Source
from btcopilot.review import adapter, scribe
from btcopilot.tests.live.run import RUN_CAP, Outcome, Run

HERE = Path(__file__).parent
RUN = pytest.StashKey[Run]()
REPLAY = pytest.StashKey[Replay]()
# The prompt carries today's date; a fixed one keeps a saved response's request
# the same from one day to the next.
TODAY = datetime.date(2026, 9, 25)


class Scribe(enum.StrEnum):
    """The model the scribe's cases run on: the coach's Claude, through the
    subscription by default, or the scribe's own production model."""

    Claude = "claude"
    Production = "production"


def mode() -> Mode:
    return Mode(os.environ.get("LIVE_REPLAY", Mode.Replay))


def scribing() -> Scribe:
    return Scribe(os.environ.get("LIVE_SCRIBE", Scribe.Claude))


def capped(real, run: Run, charged: bool):
    """`real` is a model's `turn`, refused once the next call could pass the
    cap. A calibration charges each call as it returns, before the next, unless
    the app's written-down call is `charged` for it."""

    def turn(model, *args, **kwargs):
        if not run.affords():
            raise Miss(f"live run stopped: {run.reason}")
        answered = yield from real(model, *args, **kwargs)
        if charged:
            run.charge(answered.spent, cost(answered.served.model, answered.spent))
        return answered

    return turn


def no_claude(model, *args, **kwargs):
    raise Miss("the scribe's production run makes no Claude call")


def pytest_collection_modifyitems(config, items):
    live = [item for item in items if HERE in Path(item.path).parents]
    undeclared = [item.name for item in live if not hasattr(item.function, "criterion")]
    if undeclared:
        raise pytest.UsageError(f"live cases without a pass criterion: {undeclared}")
    for item in live:
        item.add_marker(pytest.mark.live)
        item.add_marker(pytest.mark.e2e)
        held = item.get_closest_marker("waiting")
        if held:
            item.add_marker(pytest.mark.skip(reason=held.kwargs.get("reason", WAITING)))


@pytest.fixture(scope="session", autouse=True)
def run(request):
    """The run's meter: opened with a balance check before any spend, and
    charged for every model call the app writes down."""
    if not request.config.getoption("--e2e"):
        pytest.skip("need --e2e option to run")
    git = subprocess.run(
        ["git", "-C", str(HERE), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    cap = os.environ.get("LIVE_CAP")
    production = scribing() is Scribe.Production
    with pytest.MonkeyPatch.context() as patched:
        if MACHINE is Provider.Bedrock:
            patched.setenv(provider.SETTING, Provider.Bedrock.value)
        if production:
            llmutil.gemini_key()
            patched.setenv(llmutil.GEMINI_ENDPOINT, llmutil.GeminiEndpoint.Developer.value)
        opened = request.config.stash[RUN] = Run(
            scribe.MODEL if production else CoachModel().model,
            git,
            cap=Decimal(cap) if cap else RUN_CAP,
            calls=bool(cap),
        )
        replay = request.config.stash[REPLAY] = Replay(
            mode(),
            Path(os.environ.get("LIVE_STORE", STORE)).resolve(),
            requests=(
                Path(os.environ["LIVE_REQUESTS"]) if mode() is Mode.Dump else None
            ),
        )
        replay.prune()
        if production:
            opened.open(None, balance=False)
        elif not replay.mode.offline:
            opened.open(credentials())
        charged = opened.recorded
        listening = production or not opened.calls
        if listening:
            event.listen(ModelCall, "after_insert", charged)
        if production:
            patched.setattr(CoachModel, "turn", no_claude)
            patched.setattr(GeminiModel, "turn", capped(GeminiModel.turn, opened, False))
        else:
            patched.setattr(
                CoachModel,
                "turn",
                replay.wrap(capped(CoachModel.turn, opened, opened.calls)),
            )
        patched.setattr("btcopilot.clock.today", lambda zone=None: TODAY)
        yield opened
    if listening:
        event.remove(ModelCall, "after_insert", charged)


@pytest.fixture(autouse=True)
def replayed(request):
    request.config.stash[REPLAY].begin()


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item, call):
    report = yield
    run = item.config.stash.get(RUN, None)
    if run is None:
        return report
    if report.when == "setup":
        run.begin(item.name, str(item.function.criterion))
    awaiting = item.config.stash[REPLAY].awaiting
    if report.when == "call" and awaiting:
        report.outcome = "skipped"
        report.longrepr = (
            str(item.path),
            item.location[1] or 0,
            f"awaiting answers: {awaiting}",
        )
        run.end(item.name, Outcome.Awaiting)
    elif report.when == "call" or not report.passed:
        run.end(item.name, Outcome(report.outcome))
    if run.reason:
        item.session.shouldstop = f"live run stopped: {run.reason}"
    return report


def pytest_sessionfinish(session, exitstatus):
    run = session.config.stash.get(RUN, None)
    if run is not None:
        run.source = (
            Source.Subscription
            if session.config.stash[REPLAY].subscribed
            else Source.Api
        )
        run.finish(exitstatus)


def pytest_terminal_summary(terminalreporter, config):
    run = config.stash.get(RUN, None)
    if run is not None:
        terminalreporter.write_line(run.summary())
        terminalreporter.write_line(config.stash[REPLAY].summary())


def require_testing_key() -> str:
    key = os.environ.get("ANTHROPIC_TESTING_KEY")
    assert key, (
        "the live venue makes real model calls; set ANTHROPIC_TESTING_KEY "
        "(never ANTHROPIC_API_KEY, which is production's key; there is no fallback)"
    )
    return key


def credentials() -> str | None:
    """What the real calls run on: the machine's AWS sign-in through Bedrock,
    with no key, on a Bedrock machine; the testing key everywhere else."""
    if MACHINE is Provider.Bedrock:
        provider.credentials()
        return None
    return require_testing_key()


@pytest.fixture(autouse=True)
def testing_key(request, monkeypatch):
    """The live venue's own key, never production's: set ANTHROPIC_API_KEY from
    ANTHROPIC_TESTING_KEY for this test only, and fail loudly if it is unset.
    A Bedrock machine has no key to set."""
    if (
        request.config.getoption("--e2e")
        and not mode().offline
        and scribing() is Scribe.Claude
        and MACHINE is Provider.Anthropic
    ):
        monkeypatch.setenv("ANTHROPIC_API_KEY", require_testing_key())


@pytest.fixture(autouse=True)
def private_prompts(request):
    if request.config.getoption("--e2e"):
        assert (
            key_present()
        ), "the live venue runs the private prompts; set SOPS_AGE_KEY_FILE"


@pytest.fixture(autouse=True)
def titles(monkeypatch):
    """Naming the session is its own model call, and not what is under test."""
    monkeypatch.setattr(
        "btcopilot.metered.response_text_sync",
        lambda *a, **k: wrote("A session title"),
    )


@pytest.fixture
def claude_scribe(monkeypatch):
    """The scribe on the coach's Claude model, through the subscription for
    nothing, unless LIVE_SCRIBE=production leaves it on its own model."""
    if scribing() is Scribe.Claude:
        monkeypatch.setattr(adapter, "scribe_model", lambda name: CoachModel())


@pytest.fixture
def token(web):
    return csrf_token(web)


# The speaker's own place in the record is complete, so the coach's first turn
# goes to what is said rather than to intake questions about the speaker.
ME = {
    "id": 1,
    "name": "Wren",
    "last_name": "Hale",
    "gender": "female",
    "primary": True,
    "parents": 10,
}
MOTHER = {"id": 2, "name": "Ada", "last_name": "Hale", "gender": "female"}
FATHER = {"id": 3, "name": "Hugh", "last_name": "Hale", "gender": "male"}
PARENTS = {"id": 10, "person_a": 2, "person_b": 3, "married": True}
BORN = {
    "id": 30,
    "kind": "birth",
    "person": 2,
    "spouse": 3,
    "child": 1,
    "dateTime": "1985-04-12",
}


class Coach:
    """The signed-in user's record, and one real turn on it."""

    def __init__(self, web, token, user):
        self.web, self.token, self.user = web, token, user

    def record(self, people=(), pair_bonds=(), events=()) -> None:
        """The speaker, their parents and their birth, plus what the test adds,
        in a new record with one new session, so a case run again starts from
        nothing said and no earlier session of its own runs. A person the test
        adds replaces the one the record already has with that id."""
        diagram = Diagram(user_id=self.user.id, name="Free Diagram", data=diagramjson.dumps({}))
        db.session.add(diagram)
        db.session.flush()
        self.user.free_diagram_id = diagram.id
        self.user.current_diagram_id = None
        db.session.commit()
        response = self.web.post(
            "/app/sessions", json={}, headers={"X-CSRFToken": self.token}
        )
        assert response.status_code == 201, response.get_data(as_text=True)
        people = list({p["id"]: p for p in (ME, MOTHER, FATHER, *people)}.values())
        pair_bonds = [PARENTS, *pair_bonds]
        events = [BORN, *events]
        ids = [item["id"] for item in (*people, *pair_bonds, *events)]
        self.user.free_diagram.set_diagram_data(
            DiagramData(
                people=people, pair_bonds=pair_bonds, events=events, lastItemId=max(ids)
            )
        )
        db.session.commit()

    @property
    def events(self) -> list[dict]:
        db.session.expire_all()
        return self.user.free_diagram.get_diagram_data().events

    @property
    def people(self) -> list[dict]:
        db.session.expire_all()
        return self.user.free_diagram.get_diagram_data().people

    def turn(self, statement: str) -> list[dict]:
        """Everything one real turn told the page, in order, ending in its reply."""
        response = self.web.post(
            "/app/chat",
            json={"statement": statement},
            headers={"X-CSRFToken": self.token},
        )
        assert response.status_code == 202, response.get_data(as_text=True)
        replied(response)
        return [e for _, e in turnlog.read_from(response.get_json()["turn_id"], 0)]

    def say(self, statement: str) -> str:
        return self.turn(statement)[-1]["statement"]


@pytest.fixture
def coach(web, token, test_user):
    return Coach(web, token, test_user)
