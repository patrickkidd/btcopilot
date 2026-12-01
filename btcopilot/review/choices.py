"""The open vote's text on the choices: when Patrick taps open the vote, one
model call writes, for every item on the ballot as it stands then, two
sentences on what the item is about and what sets each lettered box apart; a
job on the worker, after which the vote is open [Oracle: R-0992, R-0993,
R-0994].

A fixed check holds every text to two sentences naming each of its item's
boxes once, by letter, in the order shown. A failure is one observation on the
cut's diagram and leaves the ballot built and shut, as before the tap; the call
is never made again until Patrick taps again.
"""

import dataclasses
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
SENTENCES = re.compile(r"(?<=[.!?])\s+")
LETTERS = re.compile(r"\{([A-Z])\}")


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
        answer = meter.structured(
            prompt(cut, balloted, drawn),
            Answer,
            SCHEMA,
            LIMIT,
            model=WRITER.model,
            effort=WRITER.effort,
        )
        found = problems(answer, {i.id: letters(drawn[i.id]) for i in balloted})
        if found:
            pairing.opening_failed(cut, turn_id, found)
            return
        texts = {c.item_id: c.text.strip() for c in answer.choices}
    for item in items:
        item.choices_description = texts.get(item.id)
    cut.vote_opened_at = adapter.utcnow()
    snapshot.recompute(cut)
    cut.pairing_agent = {
        k: v for k, v in cut.pairing_agent.items() if k != pairing.OPENING
    }
    db.session.commit()
    _log.info(f"Cut {cut.id}: the vote is open, {len(texts)} texts written")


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


def problems(answer: Answer, wanted: dict[int, list[str]]) -> dict:
    """What breaks the fixed check: an item with no text or with two, a text
    for an item not on the ballot, and a text that is not two sentences
    naming its item's letters once each, in order, as {A}. Empty when every
    text stands."""
    given = [c.item_id for c in answer.choices]
    found = {
        "missing": [i for i in wanted if i not in given],
        "unknown": [i for i in given if i not in wanted],
        "repeated": sorted({i for i in given if given.count(i) > 1}),
        "malformed": [
            c.item_id
            for c in answer.choices
            if c.item_id in wanted and not reads(c.text, wanted[c.item_id])
        ],
    }
    return {k: v for k, v in found.items() if v}


def reads(text: str, wanted: list[str]) -> bool:
    parts = SENTENCES.split(text.strip())
    plain = LETTERS.sub("", text)
    return (
        len(parts) == 2
        and all(p and p[-1] in ".!?" for p in parts)
        and LETTERS.findall(text) == wanted
        and "{" not in plain
        and "}" not in plain
    )
