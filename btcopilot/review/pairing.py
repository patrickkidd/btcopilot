"""The ballot by pairing: every coder's version of one thing said in a cut,
put together by one model call when Patrick asks for the ballot, as a job on
the worker [Oracle: R-0961, R-0962].

The call reads the cut's lines and, from every finished coding, each person,
couple and event beside the statement that produced it, and answers pairings of
{coding_id, item_id}, each with a one-line reason and how sure it was. A fixed
check then holds every human coder's entry to exactly one pairing, and each
pairing to one kind of item; a failure is an observation on the cut's diagram
and leaves the ballot failed. Only Patrick joins or splits a pairing, before
the vote opens (R-0963). The coach's replay is read too, so the result screen
can say where it differed, but it is never checked or counted (R-0254).

Each coder's version is put in a lettered box as the vote's screen draws it:
versions that read the same on screen share a box, people compared by the
people pairings they are in, never by each copy's own numbers. An item is
agreed when its versions fill one box and no coder left it out, by that one
rule for every ballot [Oracle: R-0995, R-0996].
"""

import dataclasses
import enum
import math
from collections import Counter
import hashlib
import json
import logging
import re
import uuid

from werkzeug.exceptions import Conflict

from btcopilot import extensions
from btcopilot.extensions import db
from btcopilot.metered import Metered
from btcopilot.models import Observation, ObservationKind, Purpose
from btcopilot.review import adapter, snapshot
from btcopilot.review.models import Cut, Item, ReviewStatus, Vote
from btcopilot.review.models.item import PairingConfidence
from btcopilot.schema import DateCertainty, DatePrecision, EventKind, ItemKind, asdict

_log = logging.getLogger(__name__)

TASK = "review_pairings"
NAME = "pairing"
NAME_CHOICES = "choices"
MODEL = "claude-fable-5-2"
LIMIT = 64000
LOST = "the pairing job stopped before it finished: its worker is gone"
SET_BY_PATRICK = "Set by Patrick"
CODER = "a coder"
COACH = "the coach, not a coder"
# What a reason says in place of a coding's label or number: a person reads
# the reason, and neither tells them anything (R-0969).
ONE_CODER = "one coder"
NUMBERED = re.compile(r"\bcod(?:ing|er)\s+#?\d+\b", re.IGNORECASE)
KINDS = {
    ItemKind.Person: "people",
    ItemKind.PairBond: "couples",
    ItemKind.Event: "events",
}
COLLECTION = {
    ItemKind.Person: "people",
    ItemKind.PairBond: "pair_bonds",
    ItemKind.Event: "events",
}
OPENING = "opening"
LOST_OPENING = (
    "the job that opens the vote stopped before it finished: its worker is gone"
)
# The vote's screen, as web/src/ballot.ts draws a box: its places in the order
# they read, what an empty one says, and how a date is said.
ARROWS = {"up": "\u2191", "down": "\u2193", "same": "="}
SHIFTS = ("symptom", "anxiety", "functioning")
PLACES = (*SHIFTS, "relationship", "last_name", "gender", "parents", "married")
LINES = ("who", "toward")
NOT_RECORDED = {
    "who": "no person recorded",
    "toward": "no one recorded",
    "symptom": "no symptom recorded",
    "anxiety": "no anxiety recorded",
    "functioning": "no functioning recorded",
    "relationship": "no relationship recorded",
    "last_name": "no last name recorded",
    "gender": "no gender recorded",
}
PARTNER_KINDS = {
    EventKind.Bonded.value,
    EventKind.Married.value,
    EventKind.Separated.value,
    EventKind.Divorced.value,
}
GUESSED = {DateCertainty.Approximate.value, DateCertainty.Unknown.value}
MONTHS = (
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
)
NO_DATE = "no date yet"
STRUCTURE = {ItemKind.Person: "person", ItemKind.PairBond: "couple"}
MANY = {"person": "people", "couple": "couples"}
LEFT_OUT = "left out"


class State(enum.StrEnum):
    Building = "building"
    Built = "built"
    Failed = "failed"


class Ballot(enum.StrEnum):
    Empty = "none"
    Building = "building"
    Built = "built"
    Failed = "failed"
    Opening = "opening"
    Open = "open"


class Opening(enum.StrEnum):
    """Where the job that opens the vote stands, kept on the cut's
    pairing_agent under `opening` until the vote is open."""

    Opening = "opening"
    Failed = "failed"


@dataclasses.dataclass
class Entry:
    coder: str
    item_id: int


@dataclasses.dataclass
class Pairing:
    entries: list[Entry]
    reason: str
    confidence: PairingConfidence


@dataclasses.dataclass
class Answer:
    pairings: list[Pairing]


SCHEMA = {
    "type": "object",
    "properties": {
        "pairings": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "entries": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "coder": {"type": "string"},
                                "item_id": {"type": "integer"},
                            },
                            "required": ["coder", "item_id"],
                        },
                    },
                    "reason": {"type": "string"},
                    "confidence": {
                        "type": "string",
                        "enum": [c.value for c in PairingConfidence],
                    },
                },
                "required": ["entries", "reason", "confidence"],
            },
        }
    },
    "required": ["pairings"],
}


class CheckFailed(ValueError):
    pass


def ballot(cut: Cut) -> Ballot:
    """The ballot's state. A ballot building with no job holding its cut is a
    job whose worker died: it is failed here, once, as the case report's
    rewrite is."""
    if cut.vote_opened_at is not None:
        return Ballot.Open
    if opening(cut) is Opening.Opening:
        if adapter.job_holder(opening_held(cut.id)) is not None:
            return Ballot.Opening
        opening_failed(cut, f"choices-{cut.id}-lost", {"error": LOST_OPENING})
    state = (cut.pairing_agent or {}).get("state")
    if state == State.Building and adapter.job_holder(held(cut.id)) is None:
        failed(cut, f"pairing-{cut.id}-lost", {"error": LOST})
        return Ballot.Failed
    return Ballot(state) if state else Ballot.Empty


def held(cut_id: int) -> str:
    return f"cut:{cut_id}:pairing"


def opening_held(cut_id: int) -> str:
    return f"cut:{cut_id}:choices"


def opening(cut: Cut) -> Opening | None:
    found = (cut.pairing_agent or {}).get(OPENING)
    return Opening(found) if found else None


def opening_failed(cut: Cut, turn_id: str, detail: dict) -> None:
    """The opening given up: the ballot is built and shut again, as before the
    tap, and the failure is one observation; nothing is tried again until
    Patrick taps again [Oracle: R-0994]."""
    cut.pairing_agent = dict(cut.pairing_agent, **{OPENING: Opening.Failed})
    observed(cut, turn_id, dict(detail, step=NAME_CHOICES))
    _log.warning(f"Cut {cut.id}: the vote did not open: {detail}")


def agent(cut: Cut) -> dict | None:
    if not cut.pairing_agent:
        return None
    return {k: cut.pairing_agent[k] for k in ("model", "prompt")}


def version() -> str:
    """The pairing prompt as the cut names it: its text with nothing filled in,
    hashed, as the coach's prompt is named."""
    text = adapter.prompt_text(NAME, lines="", codings="")
    return hashlib.sha256(text.encode()).hexdigest()[:12]


def start(cut: Cut, user_id: int) -> None:
    """The pairing job, started; it replaces the cut's items when it finishes.
    Never while the vote is open or a vote stands on the cut's items: those
    votes are the coders' and nothing deletes them on the way."""
    if ballot(cut) in (Ballot.Open, Ballot.Opening, Ballot.Building):
        raise Conflict(f"the ballot is {ballot(cut).value}")
    voted = Vote.query.join(Item).filter(Item.cut_id == cut.id).count()
    if voted:
        raise Conflict(f"{voted} votes stand on this cut's items")
    job = f"pairing-{cut.id}-{uuid.uuid4().hex[:8]}"
    if not adapter.seize_job(held(cut.id), job):
        raise Conflict("the ballot is building")
    cut.pairing_agent = {"model": MODEL, "prompt": version(), "state": State.Building}
    db.session.commit()
    extensions.celery.send_task(
        TASK, args=[cut.id], kwargs={"user_id": user_id, "job": job}
    )


def built(cut_id: int, *, user_id: int, job: str) -> None:
    """The worker's pairing task, holding its cut while it runs. Anything that
    stops it before the pairings are stored fails the ballot with an
    observation; nothing is tried again until Patrick asks again. A job that
    waited in the queue past its hold takes it again, unless a newer job holds
    it or the ballot is no longer building."""
    key = held(cut_id)
    if not adapter.seize_job(key, job):
        return
    with adapter.job_held(key, job):
        cut = db.session.get(Cut, cut_id)
        if ballot(cut) is not Ballot.Building:
            return
        try:
            _built(cut, user_id, job)
        # every way the job ends without a ballot is a failed ballot, then raised
        except Exception as error:
            db.session.rollback()
            failed(db.session.get(Cut, cut_id), job, {"error": repr(error)})
            raise


def _built(cut: Cut, user_id: int, turn_id: str) -> None:
    codings = snapshot.done_codings(cut)
    versions = listed(codings)
    voters = voter_ids(cut)
    names = labels([c.id for c in codings], voters)
    meter = Metered(user_id, cut.diagram_id, turn_id, Purpose.Pairing)
    answer = meter.structured(
        prompt(cut, codings, versions, names), Answer, SCHEMA, LIMIT, model=MODEL
    )
    groups = unlabelled(answer, names)
    found = problems([g[0] for g in groups], versions, voters)
    if found:
        failed(cut, turn_id, found)
        return
    stored(cut, groups, versions)
    _log.info(f"Cut {cut.id}: {len(groups)} pairings built")


def stored(cut: Cut, groups: list[tuple], versions: dict) -> None:
    """The cut's items replaced by these pairings, each (entries, reason,
    confidence), and the ballot built."""
    Item.query.filter_by(cut_id=cut.id).delete()
    db.session.add_all(
        row(cut, keys, versions, reason, confidence)
        for keys, reason, confidence in groups
    )
    db.session.flush()
    settle(cut)
    cut.pairing_agent = dict(cut.pairing_agent or {}, state=State.Built)
    db.session.commit()


def observed(cut: Cut, turn_id: str, detail: dict) -> None:
    db.session.add(
        Observation(
            diagram_id=cut.diagram_id,
            turn_id=turn_id,
            kind=ObservationKind.PairingCheck,
            detail=dict(detail, cut_id=cut.id),
        )
    )
    db.session.commit()


def failed(cut: Cut, turn_id: str, detail: dict) -> None:
    cut.pairing_agent = dict(cut.pairing_agent, state=State.Failed)
    observed(cut, turn_id, detail)
    _log.warning(f"Cut {cut.id}: the ballot failed: {detail}")


def voter_ids(cut: Cut) -> set[int]:
    return {c.id for c in snapshot.voters(cut)}


def listed(codings) -> dict[tuple[int, int], tuple[ItemKind, dict, int | None]]:
    """Every version each coding holds, by (coding_id, item_id): its kind, the
    item as the schema writes it, and the line it was written from."""
    found = {}
    for coding in codings:
        pdp = adapter.pdp_of(adapter.diagram_of(coding.diagram_id))
        for kind in KINDS:
            lines = adapter.coded_in(coding.diagram_id, kind)
            for item in getattr(pdp, COLLECTION[kind]):
                said = lines.get(item.id, {}).get("statement_id")
                found[(coding.id, item.id)] = (kind, asdict(item), said)
    return found


def labels(coding_ids: list[int], voters: set[int]) -> dict[int, str]:
    """Each coding as the call reads it: a letter by its position, never its
    database number, which the call could echo into a reason (R-0969)."""
    return {
        coding_id: f"{'coder' if coding_id in voters else 'coach'} {letter(at)}"
        for at, coding_id in enumerate(coding_ids)
    }


def letter(at: int) -> str:
    return (letter(at // 26 - 1) if at >= 26 else "") + chr(ord("A") + at % 26)


def unlabelled(answer: Answer, names: dict[int, str]) -> list[tuple]:
    """The call's pairings as (entries, reason, confidence), each entry by its
    coding again. A label no coding holds stays as it is, so the fixed check
    names it unknown."""
    back = {label: coding_id for coding_id, label in names.items()}
    return [
        (
            [(back.get(e.coder, e.coder), e.item_id) for e in p.entries],
            reworded(p.reason, names.values()),
            p.confidence,
        )
        for p in answer.pairings
    ]


def reworded(reason: str, names) -> str:
    """A reason that names a coding by its label or its number says "one
    coder" there instead (the coach's label, "the coach"); the call is never
    asked again for its wording."""

    def put(said: str):
        return lambda found: said.capitalize() if found.start() == 0 else said

    for label in sorted(names, key=len, reverse=True):
        said = "the coach" if label.startswith("coach") else ONE_CODER
        found = re.compile(rf"\b{re.escape(label)}\b", re.IGNORECASE)
        reason = found.sub(put(said), reason)
    return NUMBERED.sub(put(ONE_CODER), reason)


def transcript(cut: Cut) -> str:
    """The cut's lines as a model call reads them, each by its statement id."""
    return "\n".join(
        f"[line {s.id}] {(s.speaker.name if s.speaker else None) or 'Someone'}: "
        f"{s.text or ''}"
        for s in adapter.statements_between(
            cut.diagram_id, cut.start_statement_id, cut.end_statement_id
        )
    )


def prompt(cut: Cut, codings, versions, names: dict[int, str]) -> str:
    voters = voter_ids(cut)
    written = [
        block(
            names[coding.id],
            coding.id in voters,
            {
                kind: [
                    said(item, line)
                    for (coding_id, _), (each, item, line) in versions.items()
                    if coding_id == coding.id and each is kind
                ]
                for kind in KINDS
            },
        )
        for coding in codings
    ]
    return render(transcript(cut), written)


def block(label: str, voter: bool, versions: dict[ItemKind, list[dict]]) -> dict:
    """One coding as the call reads it: its label, whether a coder wrote it,
    and its versions by kind."""
    return {
        "coder": label,
        "role": CODER if voter else COACH,
        **{KINDS[kind]: versions[kind] for kind in KINDS},
    }


def said(item: dict, line: int | None) -> dict:
    """One version as the call reads it: what it holds, and its line."""
    return dict({k: v for k, v in item.items() if v not in (None, [], "")}, line=line)


def render(lines: str, written: list[dict]) -> str:
    return adapter.prompt_text(
        NAME, lines=lines, codings=json.dumps(written, indent=1, ensure_ascii=False)
    )


def problems(groups: list[list[tuple]], versions: dict, voters: set[int]) -> dict:
    """What breaks the fixed check: an entry no coding holds, an entry in two
    pairings, a coder's entry in none, a pairing of more than one kind or of
    nothing at all. Empty when the pairings stand."""
    seen: dict[tuple, int] = {}
    for keys in groups:
        for key in keys:
            seen[key] = seen.get(key, 0) + 1
    found = {
        "unknown": [k for k in seen if k not in versions],
        "repeated": [k for k, n in seen.items() if n > 1],
        "missing": [k for k in versions if k[0] in voters and k not in seen],
        "mixed": [
            keys
            for keys in groups
            if len({versions[k][0] for k in keys if k in versions}) > 1
        ],
        "empty": sum(1 for keys in groups if not keys),
    }
    return {
        k: [list(v) for v in found[k]] if isinstance(found[k], list) else found[k]
        for k in found
        if found[k]
    }


def row(cut: Cut, keys, versions, reason: str, confidence) -> Item:
    keys = sorted(keys)
    return Item(
        cut_id=cut.id,
        item_kind=versions[keys[0]][0],
        opinions=[entry(k, versions) for k in keys],
        status=ReviewStatus.Disputed,
        pairing_reason=reason,
        pairing_confidence=PairingConfidence(confidence),
    )


def entry(key: tuple[int, int], versions) -> dict:
    return {"coding_id": key[0], "item_id": key[1], "item": versions[key][1]}


def entries_of(cut: Cut) -> list[list[tuple]]:
    return [
        [(o["coding_id"], o["item_id"]) for o in item.opinions or []]
        for item in cut.items
    ]


def check(cut: Cut) -> None:
    """The fixed check over the cut's pairings as they stand, before the vote
    opens. A failure is observed and refuses the opening, and changes nothing
    else: the ballot stays built and shut with every vote on it, a failed
    ballot being only a build that failed [Oracle: R-0961, R-0987]."""
    codings = snapshot.done_codings(cut)
    groups = entries_of(cut)
    found = problems(groups, listed(codings), voter_ids(cut))
    if not found:
        return
    observed(cut, f"pairing-{cut.id}-open", found)
    on = {key[0] for keys in groups for key in keys}
    late = [c for c in codings if c.id in {k[0] for k in found.get("missing", [])} - on]
    if late:
        names = ", ".join(
            adapter.initials(db.session.get(adapter.User, c.user_id)) for c in late
        )
        raise CheckFailed(
            f"The vote did not open: the coding by {names} was finished after the "
            "ballot was built, so it is not on this ballot."
        )
    raise CheckFailed(
        "The vote did not open: the ballot's pairings no longer hold every "
        "coder's versions."
    )


def moved(
    cut: Cut, target: Item | None, named: list[dict]
) -> tuple[list[Item], list[int]]:
    """Patrick's join or split: the entries named go into `target`, or into a
    new pairing when there is none, out of whatever pairing held them; a
    pairing left empty is deleted. The page never receives the coach's versions
    (R-0254), so they are never his to name: a pairing keeps its own, and one
    left with no coder's version gives them to `target`. Every pairing touched
    is his, sure, and every vote on them is taken back, his and, once a vote
    was opened and closed again, the coders', since what they voted on is no
    longer there; every pairing is then agreed or disputed again [Oracle:
    R-0980, R-0987]."""
    if ballot(cut) is not Ballot.Built:
        raise ValueError("pairings change only on a built ballot before the vote opens")
    keys = [(int(o["coding_id"]), int(o["item_id"])) for o in named]
    if not keys or len(set(keys)) != len(keys):
        raise ValueError("name each version once")
    voters = voter_ids(cut)
    holder, whole = {}, {}
    for item in cut.items:
        for o in item.opinions or []:
            holder[(o["coding_id"], o["item_id"])] = item
            whole[(o["coding_id"], o["item_id"])] = o
    if any(k not in holder for k in keys):
        raise ValueError("that version is not on this ballot")
    if len({holder[k].item_kind for k in keys}) > 1:
        raise ValueError("a pairing holds one kind of item")
    if target is not None:
        if target.cut_id != cut.id:
            raise ValueError("that pairing is not on this ballot")
        own = {(o["coding_id"], o["item_id"]) for o in target.opinions or []}
        if not {k for k in own if k[0] in voters} <= set(keys):
            raise ValueError(
                "a join keeps the pairing's own versions; split them off instead"
            )
        keys = [*keys, *(own - set(keys))]
    if target is None:
        target = Item(
            cut_id=cut.id,
            item_kind=holder[keys[0]].item_kind,
            opinions=[],
            status=ReviewStatus.Disputed,
        )
        db.session.add(target)
    touched, deleted = {id(target): target}, []
    for item in {id(holder[k]): holder[k] for k in keys}.values():
        if item is target:
            continue
        left = [o for o in item.opinions if (o["coding_id"], o["item_id"]) not in keys]
        if any(o["coding_id"] in voters for o in left):
            item.opinions = left
            touched[id(item)] = item
        else:
            keys += [(o["coding_id"], o["item_id"]) for o in left]
            deleted.append(item.id)
            db.session.delete(item)
    target.opinions = [whole[k] for k in sorted(keys)]
    for item in touched.values():
        item.pairing_reason = SET_BY_PATRICK
        item.pairing_confidence = PairingConfidence.Sure
    db.session.flush()
    Vote.query.filter(
        Vote.review_item_id.in_([item.id for item in touched.values()])
    ).delete(synchronize_session=False)
    settle(cut)
    return list(touched.values()), deleted


def settle(cut: Cut) -> None:
    """Each pairing agreed or disputed by its boxes alone [Oracle: R-0995]."""
    items = Item.query.filter_by(cut_id=cut.id).all()
    found = seen(cut, items)
    for item in items:
        item.status = status(item, found)
    db.session.flush()


def status(item: Item, found: "Seen") -> ReviewStatus:
    """Agreed when the coders' versions fill one box and none left it out,
    by one rule for every ballot [Oracle: R-0995]."""
    drawn = boxes(item, found)
    one = len(drawn.versions) == 1 and drawn.left_out is None
    return ReviewStatus.Agreed if one else ReviewStatus.Disputed


@dataclasses.dataclass
class Seen:
    """What a box is read against: each coder's copy of the diagram, by
    coding, and each coder's person by the people pairing it is in, with the
    name most coders gave that pairing."""

    copies: dict[int, dict]
    who: dict[tuple[int, str], int]
    names: dict[int, str]


def seen(cut: Cut, items: list[Item]) -> Seen:
    copies = {
        c.id: adapter.record_of(adapter.diagram_of(c.diagram_id))
        for c in snapshot.voters(cut)
    }
    people = [i for i in items if i.item_kind is ItemKind.Person]
    return Seen(
        copies,
        {
            (o["coding_id"], str(o["item_id"])): item.id
            for item in people
            for o in item.opinions or []
            if o["coding_id"] in copies
        },
        {item.id: most_given(item, copies) for item in people},
    )


def most_given(item: Item, copies: dict) -> str:
    """The name the most coders gave a person; on a tie, the first stored
    (R-0968)."""
    coders: dict[str, set[int]] = {}
    for o in item.opinions or []:
        name = text(o["item"].get("name"))
        if o["coding_id"] in copies and name:
            coders.setdefault(name, set()).add(o["coding_id"])
    best = ""
    for name, by in coders.items():
        if len(by) > len(coders.get(best, ())):
            best = name
    return best


@dataclasses.dataclass
class Shown:
    """One coder's entry as a box draws it: fields by place, and what a place
    is compared by when it is not its words."""

    coding_id: int
    item_id: int
    kind: str
    date: str
    end: str
    prec: str
    cert: str
    who: str
    toward: str
    title: str
    desc: str
    values: list[tuple[str, str]]
    keys: dict[str, str]


@dataclasses.dataclass
class Boxes:
    """An item's boxes in the order the screen draws them: each letter with
    the entries its box draws, each entry's letter and what it reads as, and
    the letter of the box for the coders who left it out, if any did."""

    versions: dict[str, list[Shown]]
    of: dict[tuple[int, int], str]
    same: dict[tuple[int, int], str]
    left_out: str | None


def boxes(item: Item, found: Seen) -> Boxes:
    """Versions that read the same on screen are one box; the boxes are
    lettered in the screen's order: the coders by id, shuffled by the item's
    id, each box where its first version falls (R-0252, R-0965, R-0996)."""
    theirs = [o for o in item.opinions or [] if o["coding_id"] in found.copies]
    count = Counter(o["coding_id"] for o in theirs)
    built = [
        shown(item.item_kind, o, found, count[o["coding_id"]] == 1) for o in theirs
    ]
    by: dict[int, list[Shown]] = {}
    for one in same_places(built):
        by.setdefault(one.coding_id, []).append(one)
    versions: dict[str, list[Shown]] = {}
    of, same, keyed = {}, {}, {}
    for entries in shuffled([by[c] for c in sorted(by)], item.id):
        key = "‖".join(sorted(sameness(e) for e in entries))
        if key not in keyed:
            keyed[key] = letter(len(keyed))
            versions[keyed[key]] = entries
        for e in entries:
            of[(e.coding_id, e.item_id)] = keyed[key]
            same[(e.coding_id, e.item_id)] = hashlib.sha256(
                sameness(e).encode()
            ).hexdigest()[:12]
    left = len(found.copies) > len(by)
    return Boxes(versions, of, same, letter(len(keyed)) if left else None)


def shuffled(items: list, seed: int) -> list:
    """The page's fixed shuffle, in the same floating point, so a box falls
    where the page has always put it."""
    state = math.fmod(seed * 2654435761.0, 2147483648.0)
    out = list(items)
    for at in range(len(out) - 1, 0, -1):
        state = math.fmod(state * 1103515245.0 + 12345.0, 2147483648.0)
        other = math.floor(state / 2147483648.0 * (at + 1))
        out[at], out[other] = out[other], out[at]
    return out


def text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def couple(a: str, b: str) -> str:
    return " & ".join(sorted([a, b]))


def called(found: Seen, named: bool, coding: int, person, own):
    """A coder's person as every box names them: their pairing's name, or the
    coder's own; a coder's several entries keep their own names (R-0970)."""
    pairing = found.who.get((coding, str(person)))
    return (
        found.names.get(pairing, "") if named and pairing is not None else ""
    ) or own


def someone(found: Seen, coding: int, ids: list, names: list) -> str:
    """The people a version names, as the pairings they are in, in one order;
    a person in no pairing is known only by name."""
    said = []
    for at, person in enumerate(ids):
        pairing = found.who.get((coding, str(person)))
        own = names[at] if at < len(names) and names[at] is not None else ""
        said.append(f"={own}" if pairing is None else f"#{pairing}")
    return "&".join(sorted(said))


def name_in(people: list[dict], person, missing=None):
    found = next((p for p in people if str(p.get("id")) == str(person)), None)
    name = None if found is None else found.get("name")
    return missing if name is None else name


def shown(kind: ItemKind, opinion: dict, found: Seen, named: bool) -> Shown:
    copy = found.copies[opinion["coding_id"]]
    if kind is ItemKind.Event:
        return event_shown(opinion, copy, found, named)
    return structure_shown(kind, opinion, copy, found, named)


def event_shown(opinion: dict, copy: dict, found: Seen, named: bool) -> Shown:
    """A shift is about one person toward others; a couple event is about two
    people, written as a couple is (R-0965)."""
    event = opinion["item"]
    coding = opinion["coding_id"]
    people = copy.get("people") or []
    about = (
        event.get("child") if event.get("child") is not None else event.get("person")
    )
    own = "" if about is None else name_in(people, about, "")
    partner = (
        (event["spouse"], name_in(people, event["spouse"], ""))
        if about is not None
        and text(event.get("kind")) in PARTNER_KINDS
        and event.get("spouse") is not None
        else None
    )
    toward = event.get("relationshipTargets") or []
    toward_names = [name_in(people, t, "") for t in toward]
    values = [
        (field, f"{field} {ARROWS.get(text(event[field]), text(event[field]))}")
        for field in SHIFTS
        if event.get(field)
    ]
    if event.get("relationship"):
        values.append(
            (
                "relationship",
                f"relationship · {text(event['relationship']).replace('-', ' ')}",
            )
        )
    who = own if about is None else called(found, named, coding, about, own)
    keys = {}
    if about is not None:
        keys["who"] = (
            someone(found, coding, [about, partner[0]], [own, partner[1]])
            if partner
            else someone(found, coding, [about], [own])
        )
    if toward:
        keys["toward"] = someone(found, coding, toward, toward_names)
    return Shown(
        coding_id=coding,
        item_id=opinion["item_id"],
        kind=text(event.get("kind")),
        date=text(event.get("dateTime")),
        end=text(event.get("endDateTime")),
        prec=text(event.get("datePrecision")),
        cert=text(event.get("dateCertainty")),
        who=(
            couple(who, called(found, named, coding, partner[0], partner[1]))
            if partner
            else who
        ),
        toward=", ".join(
            called(found, named, coding, t, toward_names[at])
            for at, t in enumerate(toward)
        ),
        title=text(event.get("title")),
        desc=text(event.get("description")),
        values=values,
        keys=keys,
    )


def structure_shown(
    kind: ItemKind, opinion: dict, copy: dict, found: Seen, named: bool
) -> Shown:
    """A person or a couple: the name or the two names, and what the copy
    says of them as values (R-0326, R-0965)."""
    coding = opinion["coding_id"]
    people = [
        dict(p, name=called(found, named, coding, p.get("id"), p.get("name")))
        for p in copy.get("people") or []
    ]
    bonds = copy.get("pair_bonds") or []
    item = opinion["item"]
    if kind is ItemKind.Person:
        item = dict(
            item,
            name=called(found, named, coding, item.get("id"), text(item.get("name"))),
        )

    def bond_of(value):
        return next(
            (b for b in bonds if value is not None and str(b.get("id")) == str(value)),
            None,
        )

    def pair(a, b) -> str:
        return someone(
            found, coding, [a, b], [name_in(people, a, ""), name_in(people, b, "")]
        )

    def words(field: str) -> str:
        value = item.get(field)
        if field == "parents":
            bond = bond_of(value)
            if bond is None:
                return "no parents recorded"
            return "born to " + couple(
                name_in(people, bond.get("person_a"), "someone"),
                name_in(people, bond.get("person_b"), "someone"),
            )
        if field == "married":
            return "married" if value else "together, not married"
        return text(value)

    fields = (
        ("last_name", "gender", "parents") if kind is ItemKind.Person else ("married",)
    )
    bond = bond_of(item.get("parents"))
    return Shown(
        coding_id=coding,
        item_id=opinion["item_id"],
        kind=STRUCTURE[kind],
        date="",
        end="",
        prec="",
        cert="",
        who=(
            text(item.get("name")) or "somebody with no name yet"
            if kind is ItemKind.Person
            else couple(
                name_in(people, item.get("person_a"), "someone"),
                name_in(people, item.get("person_b"), "someone"),
            )
        ),
        toward="",
        title="",
        desc="",
        values=[(f, words(f)) for f in fields if words(f)],
        keys=(
            {
                "who": someone(
                    found, coding, [item.get("id")], [text(item.get("name"))]
                ),
                "parents": (
                    pair(bond.get("person_a"), bond.get("person_b")) if bond else "none"
                ),
            }
            if kind is ItemKind.Person
            else {"who": pair(item.get("person_a"), item.get("person_b"))}
        ),
    )


def holds(entry: Shown, field: str) -> bool:
    if field in LINES:
        return bool(getattr(entry, field))
    return any(f == field for f, _ in entry.values)


def same_places(entries: list[Shown]) -> list[Shown]:
    """An entry lacking a place another entry of its kind holds is given it,
    said as not recorded, so the boxes of one kind line up (R-0967); a kind is
    never given a place it cannot hold."""
    out = []
    for entry in entries:
        kin = [e for e in entries if e.kind == entry.kind]
        places = [f for f in PLACES if any(holds(e, f) for e in kin)]
        lines = [f for f in LINES if any(holds(e, f) for e in kin)]
        one = dataclasses.replace(entry, keys=dict(entry.keys))
        for field in lines:
            if not holds(entry, field):
                setattr(one, field, NOT_RECORDED[field])
                one.keys[field] = ""
        given = dict(entry.values)
        one.values = []
        for field in places:
            if field not in given:
                one.keys[field] = ""
            one.values.append((field, given.get(field, NOT_RECORDED.get(field, ""))))
        out.append(one)
    return out


def when(date: str, precision: str) -> str:
    if not date:
        return NO_DATE
    year, month, day = (date.split("-") + ["", ""])[:3]
    if not month or precision == DatePrecision.Year:
        return year
    said = f"{MONTHS[int(month) - 1]} {year}"
    return f"{int(day)} {said}" if precision == DatePrecision.Day and day else said


def written_date(entry: Shown) -> str:
    """The date as the coder wrote it, only as far as they said it; a
    stand-in, which nobody said, as no date (R-0855, R-0956)."""
    if not entry.date or adapter.standin_day(entry.date):
        return NO_DATE
    start = entry.date[:4] if entry.cert in GUESSED else when(entry.date, entry.prec)
    end = when(entry.end, DatePrecision.Year) if entry.end else ""
    return f"{start} to {end}" if end and end != start else start


def value_of(entry: Shown, field: str) -> str:
    if field in ("kind", "who", "toward"):
        return getattr(entry, field)
    if field == "date":
        return written_date(entry)
    return dict(entry.values).get(field, "")


def sameness(entry: Shown) -> str:
    """Two entries read the same when every place holds the same value,
    people compared by who they are; the coders' own words may differ."""
    places = ["kind", "who", "toward", "date", *(f for f, _ in entry.values)]
    return "|".join(
        f"{f}\0{entry.keys[f] if f in entry.keys else value_of(entry, f)}"
        for f in places
    )


def worded(entries: list[Shown]) -> str:
    """A box as the vote's screen words it, one place a line."""
    dated = entries[0].kind not in MANY
    head = (
        [f"{len(entries)} {MANY.get(entries[0].kind, 'events')}"]
        if len(entries) > 1
        else []
    )
    rows = []
    for e in entries:
        kind = [] if len(entries) > 1 and not dated else [e.kind.upper()]
        rows += kind + ([written_date(e)] if dated else [])
        rows.append(f"{e.who} → {e.toward}" if e.toward else e.who)
        rows += [s for _, s in e.values]
        own = [w for w in (e.title, e.desc if e.desc != e.title else "") if w]
        if own:
            rows.append(" · ".join(own))
    return "\n".join(head + rows)
