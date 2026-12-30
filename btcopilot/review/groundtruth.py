"""One write into the ground truth diagram of a cut's original diagram.

The meeting never writes the person's own diagram: what it keeps, changes and
every coder agreed on goes into the ground truth diagram under numbers of its
own [Oracle: R-0986]. The coders' copies number independently, so each link an
entry carries (a person's parents, a pair-bond's two people, an event's people)
is read through the ballot: a coder's number names the pairing that holds it,
and that pairing's entry here is `review_items.item_id`.

A link to a pairing not yet decided is not refused: that pairing goes in first
as a stand-in, a coder's version of it under the number it keeps, and the
decision on it later writes over the stand-in. A stand-in person has no
parents until their own decision gives them.
"""

from btcopilot.review import adapter
from btcopilot.review.models import Item
from btcopilot.schema import EventKind, ItemKind

LINKS = {
    ItemKind.Person: {"parents": ItemKind.PairBond},
    ItemKind.PairBond: {"person_a": ItemKind.Person, "person_b": ItemKind.Person},
    ItemKind.Event: {
        "person": ItemKind.Person,
        "spouse": ItemKind.Person,
        "child": ItemKind.Person,
        "relationshipTargets": ItemKind.Person,
        "relationshipTriangles": ItemKind.Person,
    },
}
LISTS = ("relationshipTargets", "relationshipTriangles")
COUPLES = {kind.value for kind in EventKind if kind.isCouple()}
COLLECTION = {
    ItemKind.Person: "people",
    ItemKind.PairBond: "pair_bonds",
    ItemKind.Event: "events",
}


class GroundTruth:
    def __init__(self, cut, diagram, voters: set[int]):
        self.cut = cut
        self.diagram = diagram
        self.data = adapter.record_of(diagram)
        self.next = adapter.next_id(diagram)
        self.voters = voters
        self.deltas: list[dict] = []
        self.fields: dict[tuple[ItemKind, int], set[str]] = {}
        self.holder = {
            (item.item_kind, str(o["coding_id"]), str(o["item_id"])): item
            for item in cut.items
            for o in item.opinions or []
        }

    def take(self) -> int:
        number, self.next = self.next, self.next + 1
        return number

    def decide(self, item: Item, values: list[tuple[int, dict]]):
        """The decision on one pairing: its first entry under the pairing's
        number, any further entry of the same coder's box under new ones, and
        whatever an earlier decision on it added beyond that taken off."""
        self.take_off_extras(item)
        if item.item_id is None:
            item.item_id = str(self.take())
        (coding_id, first), *rest = values
        self.put(item.item_kind, int(item.item_id), coding_id, first)
        for coding_id, value in rest:
            self.put(item.item_kind, self.take(), coding_id, value)

    def take_off_extras(self, item: Item):
        self.deltas += [
            {
                "item_kind": item.item_kind.value,
                "item_id": int(number),
                "field": None,
                "after": None,
            }
            for number in extras(item, self.taken())
        ]

    def taken(self) -> set[str]:
        return {str(i.item_id) for i in self.cut.items if i.item_id is not None}

    def number(self, item: Item) -> int:
        if item.item_id is None:
            item.item_id = str(self.take())
            opinion = next(
                (o for o in item.opinions if o["coding_id"] in self.voters),
                item.opinions[0],
            )
            self.put(
                item.item_kind,
                int(item.item_id),
                opinion["coding_id"],
                opinion["item"],
                stand_in=True,
            )
        return int(item.item_id)

    def couple(self, coding_id: int, person, spouse):
        """A couple event stands on its two people's pair-bond, which goes in
        as a stand-in when nobody has decided it yet."""
        pair = {str(person), str(spouse)}
        bond = next(
            (
                item
                for (kind, coding, _), item in self.holder.items()
                if kind is ItemKind.PairBond
                and coding == str(coding_id)
                and any(
                    o["coding_id"] == coding_id
                    and {str(o["item"].get("person_a")), str(o["item"].get("person_b"))}
                    == pair
                    for o in item.opinions
                )
            ),
            None,
        )
        if bond is not None:
            self.number(bond)

    def link(self, kind: ItemKind, coding_id: int, value) -> int | None:
        if value is None:
            return None
        target = self.holder.get((kind, str(coding_id), str(value)))
        return None if target is None else self.number(target)

    def put(
        self,
        kind: ItemKind,
        number: int,
        coding_id: int,
        value: dict,
        stand_in: bool = False,
    ):
        written = {}
        for field, said in value.items():
            if field == "id":
                continue
            to = LINKS[kind].get(field)
            if to is None:
                written[field] = said
            elif stand_in and kind is ItemKind.Person:
                written[field] = None
            elif field in LISTS:
                found = (self.link(to, coding_id, one) for one in said or [])
                written[field] = [one for one in found if one is not None]
            else:
                written[field] = self.link(to, coding_id, said)
        if kind is ItemKind.Event and value.get("kind") in COUPLES:
            self.couple(coding_id, value.get("person"), value.get("spouse"))
        there = self.find(kind, number) or {}
        stale = (set(there) | self.fields.get((kind, number), set())) - {"id"}
        for field in stale - set(written):
            written[field] = [] if field in LISTS else None
        self.fields[(kind, number)] = set(written)
        self.deltas += [
            {
                "item_kind": kind.value,
                "item_id": number,
                "field": field,
                "after": adapter.to_json(said),
            }
            for field, said in written.items()
        ]

    def find(self, kind: ItemKind, number) -> dict | None:
        return next(
            (
                one
                for one in self.data.get(COLLECTION[kind]) or []
                if str(one.get("id")) == str(number)
            ),
            None,
        )

    def commit(self, user, turn_id: str):
        return adapter.commit(self.diagram.id, self.deltas, user.id, turn_id)


def extras(item: Item, taken: set[str]) -> list[str]:
    """The further entries the decision on this pairing wrote, a coder's box
    holding more than one, which are on the ground truth diagram still."""
    if item.decision_change_id is None:
        return []
    change = adapter.change(item.decision_change_id)
    data = adapter.record_of(adapter.diagram_of(change.diagram_id))
    there = {str(one.get("id")) for one in data.get(COLLECTION[item.item_kind]) or []}
    return sorted(
        {
            str(delta["item_id"])
            for delta in change.deltas
            if delta["item_kind"] == item.item_kind.value
        }
        - taken
        - {str(item.item_id)}
        & there
    )
