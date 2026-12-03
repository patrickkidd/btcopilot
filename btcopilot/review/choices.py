"""The open vote's text on the choices: when Patrick taps open the vote, one
model call writes, for every item on the ballot as it stands then, two
sentences on what the item is about and what sets each lettered box apart; a
job on the worker, after which the vote is open [Oracle: R-0992, R-0993,
R-0994].

A fixed check holds every text to what the screen needs: some text, naming
each of its item's boxes once, by letter, in the order shown, and no other
brace. The items whose text fails are asked again once, in one more call; if
any still fails, nothing is stored and the ballot stays built and shut, as
before the tap. Any failing text is one observation on the cut's diagram.
"""

import dataclasses
import enum
import json
import logging
import re
import uuid

from werkzeug.exceptions import Conflict

from btcopilot import extensions
from btcopilot.extensions import db
from btcopilot.metered import Metered
from btcopilot.models import Purpose
from btcopilot.review import adapter, pairing, snapshot
from btcopilot.review.models import Cut, Item, ReviewStatus
from btcopilot.schema import ItemKind

_log = logging.getLogger(__name__)


@dataclasses.dataclass(frozen=True)
class Writer:
    model: str
    effort: str


TASK = "review_choices"
WRITER = Writer(model="claude-sonnet-5-5", effort="high")
LIMIT = 64000
KIND = {ItemKind.Person: "person", ItemKind.PairBond: "couple", ItemKind.Event: "event"}
LETTERS = re.compile(r"\{([A-Z])\}")


class Broke(enum.StrEnum):
    Missing = "no text"
    Repeated = "two texts"
    Empty = "empty"
    Letters = "letters not the item's, once each in order"
    Brace = "a brace that is not a letter"


@dataclasses.dataclass
class Choice:
    item_id: int
    text: str


@dataclasses.dataclass
class Answer:
    choices: list[Choice]


SCHEMA = {
    "type": "object",
    "properties": {
        "choices": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "item_id": {"type": "integer"},
                    "text": {"type": "string"},
                },
                "required": ["item_id", "text"],
            },
        }
    },
    "required": ["choices"],
}


def start(cut: Cut, user_id: int) -> None:
    """The job that opens the vote, started; the ballot shows as opening until
    it ends."""
    job = f"choices-{cut.id}-{uuid.uuid4().hex[:8]}"
    if not adapter.seize_job(pairing.opening_held(cut.id), job):
        raise Conflict("the vote is opening")
    cut.pairing_agent = dict(
        cut.pairing_agent, **{pairing.OPENING: pairing.Opening.Opening}
    )
    db.session.commit()
    extensions.celery.send_task(
        TASK, args=[cut.id], kwargs={"user_id": user_id, "job": job}
    )


def written(cut_id: int, *, user_id: int, job: str) -> None:
    """The worker's task, holding its cut while it runs. Anything that stops
    it before the texts are stored gives the opening up with an observation,
    and is raised."""
    key = pairing.opening_held(cut_id)
    if not adapter.seize_job(key, job):
        return
    with adapter.job_held(key, job):
        cut = db.session.get(Cut, cut_id)
        if pairing.ballot(cut) is not pairing.Ballot.Opening:
            return
        try:
            _written(cut, user_id, job)
        # every way the job ends without an open vote gives the opening up
        except Exception as error:
            db.session.rollback()
            pairing.opening_failed(
                db.session.get(Cut, cut_id), job, {"error": repr(error)}
            )
            raise


def _written(cut: Cut, user_id: int, turn_id: str) -> None:
    items = Item.query.filter_by(cut_id=cut.id).order_by(Item.id).all()
    seen = pairing.seen(cut, items)
    drawn = {item.id: pairing.boxes(item, seen) for item in items}
    balloted = [
        item
        for item in items
        if item.status is ReviewStatus.Disputed and drawn[item.id].versions
    ]
    texts = {}
    if balloted:
        meter = Metered(user_id, cut.diagram_id, turn_id, Purpose.Choices)
        wanted = {i.id: letters(drawn[i.id]) for i in balloted}
        first = written_by(meter, cut, balloted, drawn)
        failing = broken(first, wanted)
        texts = stood(first, wanted, failing)
        if failing:
            again = [i for i in balloted if i.id in failing]
            asked = {i.id: wanted[i.id] for i in again}
            second = written_by(meter, cut, again, drawn)
            still = broken(second, asked)
            texts |= stood(second, asked, still)
            detail = {"failed": failed(first, failing, second, still)}
            if still:
                pairing.opening_failed(cut, turn_id, detail)
                return
            pairing.observed(cut, turn_id, dict(detail, step=pairing.NAME_CHOICES))
    for item in items:
        item.choices_description = texts.get(item.id)
    cut.vote_opened_at = adapter.utcnow()
    snapshot.recompute(cut)
    cut.pairing_agent = {
        k: v for k, v in cut.pairing_agent.items() if k != pairing.OPENING
    }
    db.session.commit()
    _log.info(f"Cut {cut.id}: the vote is open, {len(texts)} texts written")


def written_by(
    meter: Metered, cut: Cut, items: list[Item], drawn: dict[int, pairing.Boxes]
) -> Answer:
    return meter.structured(
        prompt(cut, items, drawn),
        Answer,
        SCHEMA,
        LIMIT,
        model=WRITER.model,
        effort=WRITER.effort,
    )


def stood(answer: Answer, wanted: dict, failing: dict) -> dict[int, str]:
    return {
        c.item_id: c.text.strip()
        for c in answer.choices
        if c.item_id in wanted and c.item_id not in failing
    }


def failed(first: Answer, failing: dict, second: Answer, still: dict) -> list:
    """Each failing item's text and the rule it broke, and whether the repair
    fixed it; when it did not, the second text and its rule too."""
    said = {c.item_id: c.text for c in first.choices}
    again = {c.item_id: c.text for c in second.choices}
    return [
        {
            "item_id": i,
            "text": said.get(i),
            "broke": broke,
            "repaired": i not in still,
        }
        | ({"again": again.get(i), "again_broke": still[i]} if i in still else {})
        for i, broke in failing.items()
    ]


def letters(boxes: pairing.Boxes) -> list[str]:
    """An item's letters in the order shown: its boxes, then left out."""
    return [*boxes.versions, *([boxes.left_out] if boxes.left_out else [])]


def prompt(cut: Cut, items: list[Item], drawn: dict[int, pairing.Boxes]) -> str:
    """Each item as the open vote shows it: the line it cites, and each box
    worded as the screen words it."""
    turns = {
        coding.id: {kind: adapter.coded_in(coding.diagram_id, kind) for kind in KIND}
        for coding in snapshot.voters(cut)
    }
    statements = adapter.statements_between(
        cut.diagram_id, cut.start_statement_id, cut.end_statement_id
    )
    shown = [
        {
            "id": item.id,
            "kind": KIND[item.item_kind],
            "cited_statement": cited(item, turns, statements),
            **reason(item),
            "options": [
                {"letter": box, "shown": pairing.worded(entries)}
                for box, entries in drawn[item.id].versions.items()
            ]
            + (
                [{"letter": drawn[item.id].left_out, "shown": pairing.LEFT_OUT}]
                if drawn[item.id].left_out
                else []
            ),
        }
        for item in items
    ]
    return adapter.prompt_text(
        pairing.NAME_CHOICES,
        lines=pairing.transcript(cut),
        items=json.dumps(shown, indent=1, ensure_ascii=False),
    )


def reason(item: Item) -> dict:
    """Why the model put the item's entries together; none for an item
    Patrick put together by hand [Oracle: R-1003]."""
    if item.pairing_reason == pairing.SET_BY_PATRICK:
        return {}
    return {"reason": item.pairing_reason}


def cited(item: Item, turns: dict, statements: list) -> str | None:
    """The line an item's passage shows, as the screen picks it: the
    statement most of its entries were written from, the earliest on a tie,
    numbered as the prompt's lines are."""
    said = [
        turns[o["coding_id"]][item.item_kind].get(o["item_id"], {}).get("statement_id")
        for o in item.opinions or []
        if o["coding_id"] in turns
    ]
    counts = {}
    for statement_id in said:
        if statement_id is not None:
            counts[statement_id] = counts.get(statement_id, 0) + 1
    if not counts:
        return None
    most = min(counts, key=lambda s: (-counts[s], s))
    line = next(s for s in statements if s.id == most)
    who = (line.speaker.name if line.speaker else None) or "Someone"
    return f"[line {line.id}] {who}: “{line.text or ''}”"


def broken(answer: Answer, wanted: dict[int, list[str]]) -> dict[int, Broke]:
    """Each item on the ballot whose text fails the fixed check, with the rule
    it broke; empty when every text stands. A text for an item not asked
    about is never stored."""
    given: dict[int, list[str]] = {}
    for c in answer.choices:
        given.setdefault(c.item_id, []).append(c.text)
    found = {i: rule(given.get(i, []), wanted[i]) for i in wanted}
    return {i: r for i, r in found.items() if r}


def rule(texts: list[str], wanted: list[str]) -> Broke | None:
    if not texts:
        return Broke.Missing
    if len(texts) > 1:
        return Broke.Repeated
    text = texts[0].strip()
    if not text:
        return Broke.Empty
    if LETTERS.findall(text) != wanted:
        return Broke.Letters
    plain = LETTERS.sub("", text)
    if "{" in plain or "}" in plain:
        return Broke.Brace
    return None
