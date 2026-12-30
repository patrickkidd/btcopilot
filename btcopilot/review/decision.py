"""Writing what the room decided into the ground truth diagram.

One pairing of the ballot becomes one entry of the ground truth diagram of the
cut's original diagram, whether the room chose between the opinions or every
coder had already read it the same way; the person's own diagram is never
written [Oracle: R-0986]. Ratifying confirms the agreed ones, which is why they
are collapsed on the meeting screen rather than argued over (R-0257, R-0274).
Decisions are taken in any order: what an entry links to and nobody has
decided yet goes in as a stand-in, and at ratify a stand-in left unresolved
goes and the links to it are emptied.
"""

from btcopilot.extensions import db
from btcopilot.review import adapter, pairing, snapshot
from btcopilot.review.export import RATIFIED
from btcopilot.review.groundtruth import COUPLES, LINKS, LISTS, GroundTruth, extras
from btcopilot.review.models import Item, ReviewStatus, VoteChoice
from btcopilot.schema import ItemKind

#: The links an entry cannot stand without, so a ratify that would empty one
#: is refused rather than leave the entry half there.
NEEDED = {
    ItemKind.PairBond: ("person_a", "person_b"),
    ItemKind.Event: ("person", "child"),
}


def values_of(item: Item, given) -> list[tuple[int, dict]]:
    """What the meeting decided on, each with the coding whose numbers its
    links are in: a coder's version picked by its coding, every entry that
    coder has in the pairing (a move and the shift with it are one thing
    written twice), or a written-out item of its own, whose links are in the
    numbers of the first coder's version, the one the change was edited from."""
    if isinstance(given, dict) and "coding_id" in given:
        found = [
            (opinion["coding_id"], opinion["item"])
            for opinion in item.opinions or []
            if opinion.get("coding_id") == given["coding_id"]
        ]
        if not found:
            raise ValueError("That coder has no version on this item.")
        return found
    if isinstance(given, dict) and given:
        return [(_edited_from(item), given)]
    opinions = item.opinions or []
    if len(opinions) != 1:
        raise ValueError("Say which version to keep, or write one out.")
    return [(opinions[0]["coding_id"], opinions[0]["item"])]


def _edited_from(item: Item) -> int:
    voters = _voters(item.cut)
    return next(
        (o["coding_id"] for o in item.opinions or [] if o["coding_id"] in voters),
        item.opinions[0]["coding_id"],
    )


def _voters(cut) -> set[int]:
    return {c.id for c in snapshot.voters(cut)}


def write(item: Item, values: list[tuple[int, dict]], user):
    """The room's decision on one item, into the ground truth diagram. What the
    room already read the same way goes in first."""
    confirm_agreed(item.cut, user)
    return _write(item, values, user)


def _write(item: Item, values: list[tuple[int, dict]], user):
    cut = item.cut
    truth = GroundTruth(cut, _diagram(cut, user), _voters(cut))
    truth.decide(item, values)
    try:
        change = truth.commit(user, f"review-decision-{item.id}")
    except adapter.Invalid:
        # the numbers this write handed out are not kept either
        db.session.rollback()
        raise
    item.decision_change_id = change.id
    return change


def reopen(item: Item, user):
    """The entries a decision added beyond the pairing's own come off here, while
    the item still names the change that wrote them; its own entry stays until
    the next decision writes over it [Oracle: R-0986]."""
    if item.decision_change_id is None:
        return
    truth = GroundTruth(item.cut, _diagram(item.cut, user), _voters(item.cut))
    truth.take_off_extras(item)
    if truth.deltas:
        truth.commit(user, f"review-reopen-{item.id}")
    item.decision_change_id = None


def _diagram(cut, user):
    return adapter.ground_truth(adapter.diagram_of(cut.diagram_id), user)


def confirm_agreed(cut, user) -> list[Item]:
    """Every item the coders already read the same way, written as it stands.
    The room chooses nothing here: ratifying is the confirming."""
    voters = _voters(cut)
    found = [
        item
        for item in sorted(cut.items, key=lambda i: i.id)
        if item.status is ReviewStatus.Agreed and item.decision_change_id is None
    ]
    for item in found:
        # Agreed means every coder wrote it the same way, so any opinion is it.
        opinion = next(o for o in item.opinions if o["coding_id"] in voters)
        _write(item, [(opinion["coding_id"], opinion["item"])], user)
    db.session.flush()
    return found


def picked(cut) -> dict[int, int]:
    """The disputed items every coder voted the same option on, each with the
    coding whose wording leads that option on the ballot. They need no choice
    of the room [Oracle: R-1021]."""
    users = {c.user_id for c in snapshot.voters(cut)}
    found = pairing.seen(cut, cut.items)
    picks = {}
    for item in cut.items:
        if item.status is not ReviewStatus.Disputed:
            continue
        votes = [v for v in item.votes if v.choice is not VoteChoice.Change]
        if (
            not votes
            or not users <= {v.user_id for v in votes}
            or any(v.choice is not VoteChoice.Opinion for v in votes)
        ):
            continue
        letters = {key[0]: box for key, box in pairing.boxes(item, found).of.items()}
        chosen = {letters[v.value["coding_id"]] for v in votes}
        if len(chosen) == 1:
            picks[item.id] = next(
                o["coding_id"]
                for o in item.opinions
                if letters.get(o["coding_id"]) in chosen
            )
    return picks


def confirm_picked(cut, user) -> None:
    """The option every voter picked, written as an agreed item is. Every write
    commits, so no item is called agreed until all are in, and a ratify refused
    after that leaves them to the vote."""
    picks = picked(cut)
    items = [item for item in sorted(cut.items, key=lambda i: i.id) if item.id in picks]
    for item in items:
        _write(item, values_of(item, {"coding_id": picks[item.id]}), user)
    for item in items:
        item.status = ReviewStatus.Agreed
        item.kept_coding_id = picks[item.id]
    db.session.flush()


def ratify(cut, user):
    """The ground truth of a cut made whole: the agreed items and
    those every voter picked the same option on in, and every
    stand-in or entry of a pairing left unresolved taken out, with the links to
    it emptied. Refused, with nothing written, when a kept entry cannot stand
    without one of them."""
    confirm_agreed(cut, user)
    confirm_picked(cut, user)
    gone = [i for i in cut.items if i.item_id is not None and i.status not in RATIFIED]
    if not gone:
        return
    truth = GroundTruth(cut, _diagram(cut, user), _voters(cut))
    numbers = {(i.item_kind, str(i.item_id)) for i in gone}
    couples = {
        frozenset(map(str, (bond.get("person_a"), bond.get("person_b")))): bond
        for i in gone
        if i.item_kind is ItemKind.PairBond
        and (bond := truth.find(ItemKind.PairBond, i.item_id)) is not None
    }
    for kind, entry in _kept(cut, truth):
        pair = frozenset(map(str, (entry.get("person"), entry.get("spouse"))))
        if kind is ItemKind.Event and entry.get("kind") in COUPLES and pair in couples:
            db.session.rollback()
            raise ValueError(_couple_refusal(truth, entry, couples[pair]))
        for field, to in LINKS[kind].items():
            said = entry.get(field)
            if field in LISTS:
                left = [one for one in said or [] if (to, str(one)) not in numbers]
                if left != (said or []):
                    truth.deltas.append(_set(kind, entry, field, left))
            elif said is not None and (to, str(said)) in numbers:
                if field in NEEDED.get(kind, ()) or (
                    field == "spouse" and entry.get("kind") in COUPLES
                ):
                    db.session.rollback()
                    raise ValueError(_refusal(truth, kind, entry, to, said))
                truth.deltas.append(_set(kind, entry, field, None))
    taken = truth.taken()
    out = {
        (item.item_kind, number)
        for item in gone
        for number in [str(item.item_id), *extras(item, taken)]
    }
    # Events, then pair-bonds, then people: a person taken out takes their
    # events and pair-bonds with them, which must not be taken out twice.
    truth.deltas += [
        {"item_kind": kind.value, "item_id": int(number), "field": None, "after": None}
        for kind, number in sorted(out)
    ]
    for item in gone:
        item.item_id = None
    truth.commit(user, f"review-ratify-{cut.id}")


def _kept(cut, truth: GroundTruth) -> list[tuple[ItemKind, dict]]:
    found = []
    for item in cut.items:
        if item.status not in RATIFIED or item.item_id is None:
            continue
        for number in [item.item_id, *extras(item, truth.taken())]:
            entry = truth.find(item.item_kind, number)
            if entry is not None:
                found.append((item.item_kind, entry))
    return found


def _set(kind: ItemKind, entry: dict, field: str, after) -> dict:
    return {
        "item_kind": kind.value,
        "item_id": entry["id"],
        "field": field,
        "after": adapter.to_json(after),
    }


def _refusal(truth: GroundTruth, kind: ItemKind, entry: dict, to, said) -> str:
    who = (truth.find(to, said) or {}).get("name") or "someone"
    if kind is ItemKind.PairBond:
        names = [
            (truth.find(ItemKind.Person, entry.get(side)) or {}).get("name")
            or "someone"
            for side in ("person_a", "person_b")
        ]
        what = f"The couple {' and '.join(names)}"
    else:
        what = f"The event “{_label(entry)}”"
    return (
        f"{what} is kept, but {who} on it was left unresolved: keep {who}, "
        "or leave that one unresolved too."
    )


def _couple_refusal(truth: GroundTruth, event: dict, bond: dict) -> str:
    names = " and ".join(
        (truth.find(ItemKind.Person, bond.get(side)) or {}).get("name") or "someone"
        for side in ("person_a", "person_b")
    )
    return (
        f"The event “{_label(event)}” is kept, but the couple {names} was left "
        "unresolved: keep that couple, or leave that one unresolved too."
    )


def _label(event: dict) -> str:
    return event.get("description") or event.get("title") or str(event.get("kind"))
