"""The meeting and the result screen: deciding what the vote left open,
ratifying, and what the meeting produced."""

import datetime

import pytest
from mock import patch

from btcopilot.extensions import db
from btcopilot.models import Diagram, User
from btcopilot.review import divergence, export, pairing, ruledraft, snapshot
from btcopilot.review.models import (
    Cut,
    Item,
    ReviewStatus,
    Rule,
    RuleSource,
    Vote,
    VoteChoice,
)
from btcopilot.review.models.item import PairingConfidence
from btcopilot.review.pairing import Answer, Entry, Pairing
from btcopilot.schema import ItemKind
from btcopilot.tests.review.conftest import coded, ground_truth, person, shift
from btcopilot.tests.review.test_pairing import build, open_vote

COACH = {"model": "claude-test", "prompt_version": 3}


@pytest.fixture
def coach_user(flask_app):
    user = User(username="coach@fd362.invalid", roles="subscriber")
    db.session.add(user)
    db.session.commit()
    return user


def three_readings(test_user, test_user_2, coach_user, cut):
    """Two people and the coach, each reading the same two moments: everyone
    has the first, the coach alone dates the second differently."""
    shared = shift(10, 1, "mother got sick")
    apart = dict(shift(11, 1, "father left", "2021-06-01"), title="Father left")
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shared, apart]})
    coded(
        test_user_2,
        cut,
        {"people": [person(1, "Ann")], "events": [dict(shared, id=20), apart]},
    )
    coded(
        coach_user,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [
                dict(shared, id=30),
                dict(apart, id=31, dateTime="2022-01-01", symptom="down"),
            ],
        },
        agent=COACH,
    )


def decide_all(patrick, cut, choice="keep"):
    for item in list(db.session.get(Cut, cut.id).items):
        if item.status is not ReviewStatus.Disputed:
            continue
        patrick.patch(
            f"/review/items/{item.id}",
            json={
                "choice": choice,
                "value": {"coding_id": item.opinions[0]["coding_id"]},
            },
        )


def test_what_only_the_coach_read_differently_is_not_disputed(
    patrick, test_user, test_user_2, coach_user, cut
):
    # R-0254
    """The two people wrote the second moment the same way; only the coach
    dated it otherwise, and that does not put it in front of the room."""
    three_readings(test_user, test_user_2, coach_user, cut)
    open_vote(patrick, cut)

    father = next(
        item
        for item in db.session.get(Cut, cut.id).items
        if any(t["item"].get("description") == "father left" for t in item.opinions)
    )
    assert father.status is ReviewStatus.Agreed


def test_the_meeting_lists_people_as_well_as_events(
    patrick, test_user, test_user_2, cut
):
    # R-0323, R-0326
    """People and bonds are read before the events, on the ballot and in the
    meeting alike (R-0326)."""
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": []})
    coded(test_user_2, cut, {"people": [person(1, "Ann"), person(2, "Bo")]})
    open_vote(patrick, cut)

    kinds = {
        item.item_kind.value
        for item in db.session.get(Cut, cut.id).items
        if item.status is ReviewStatus.Disputed
    }
    assert "person" in kinds


def test_names_are_on_the_meetings_reading_and_not_the_ballots(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0321
    three_opinions = {"people": [person(1, "Ann")], "events": [shift(10, 1, "a shift")]}
    coded(test_user, cut, three_opinions)
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)

    blind = coder.get(f"/review/items?cut_id={cut.id}").get_json()
    assert all("user_id" not in opinion for item in blind for opinion in item["opinions"])
    named = patrick.get(f"/review/items?cut_id={cut.id}&named=true").get_json()
    assert any("user_id" in opinion for item in named for opinion in item["opinions"])


def test_the_kept_version_is_read_back_on_a_later_reading(
    patrick, test_user, test_user_2, cut
):
    # R-0339, R-0341
    """Which coder's version the room kept is on the item itself, so a decided
    item opens with that row lit long after the meeting (R-0339). Writing one
    out or leaving it unresolved keeps nothing lit."""
    three_readings_users(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = next(
        one
        for one in db.session.get(Cut, cut.id).items
        if one.status is ReviewStatus.Disputed and one.item_kind.value == "event"
    )
    coding_id = item.opinions[0]["coding_id"]

    patrick.patch(
        f"/review/items/{item.id}",
        json={"choice": "keep", "value": {"coding_id": coding_id}},
    )
    rows = patrick.get(f"/review/items?cut_id={cut.id}&named=true").get_json()
    read = next(one for one in rows if one["id"] == item.id)
    assert read["kept_coding_id"] == coding_id

    patrick.patch(f"/review/items/{item.id}", json={"choice": "unresolved"})
    assert db.session.get(Item, item.id).kept_coding_id is None


def test_the_kept_version_is_not_on_the_blind_reading(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0272
    three_readings_users(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    blind = coder.get(f"/review/items?cut_id={cut.id}").get_json()
    assert all("kept_coding_id" not in one for one in blind)


def three_readings_users(test_user, test_user_2, cut):
    """Two coders on the same moment, dated differently, so it is disputed."""
    coded(
        test_user,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(10, 1, "a shift", "2021-06-01")]},
    )
    coded(
        test_user_2,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(10, 1, "a shift", "2022-01-01")]},
    )


def test_a_coder_cannot_ask_for_the_names(coder, test_user, test_user_2, cut):
    # R-0272
    coded(test_user, cut, {"people": [person(1, "Ann")]})
    refused = coder.get(f"/review/items?cut_id={cut.id}&named=true")
    assert refused.status_code == 302


def test_the_tally_names_who_voted_which_way(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0252, R-1019
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    item = next(
        i
        for i in db.session.get(Cut, cut.id).items
        if i.status is ReviewStatus.Disputed and i.item_kind.value == "event"
    )
    coder.put(
        f"/review/items/{item.id}/vote",
        json={"choice": "drop", "reason": "Not an event"},
    )

    tally = patrick.get(f"/review/tallies?cut_id={cut.id}").get_json()
    row = next(t for t in tally if t["review_item_id"] == item.id)
    assert row["counts"]["drop"] == 1
    assert row["votes"][0]["name"]
    assert row["votes"][0]["reason"] == "Not an event"


def test_the_admin_has_one_name_on_what_they_wrote_and_what_they_voted(
    patrick, test_user, test_user_2, cut
):
    # R-0342
    three_readings_users(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    rows = patrick.get(f"/review/items?cut_id={cut.id}&named=true").get_json()
    item = next(one for one in rows if one["status"] == "disputed")
    wrote = next(o for o in item["opinions"] if o["user_id"] == patrick.user.id)
    patrick.put(
        f"/review/items/{item['id']}/vote",
        json={"choice": "opinion", "value": {"coding_id": wrote["coding_id"]}},
    )

    tally = patrick.get(f"/review/tallies?cut_id={cut.id}").get_json()
    row = next(t for t in tally if t["review_item_id"] == item["id"])
    assert [vote["name"] for vote in row["votes"]] == [wrote["coder"]]


def test_ratify_waits_until_every_open_item_has_a_choice(
    patrick, test_user, test_user_2, cut
):
    # R-0257
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)

    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert refused.status_code == 400
    assert "still need a choice" in refused.get_data(as_text=True)
    assert db.session.get(Cut, cut.id).ratified_at is None

    decide_all(patrick, cut)
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert db.session.get(Cut, cut.id).ratified_at is not None


def test_an_item_marked_unresolved_is_kept_and_left_out_of_the_record(
    patrick, test_user, test_user_2, cut
):
    # R-0257
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut, choice="unresolved")
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    result = patrick.get(f"/review/result?cut_id={cut.id}").get_json()
    assert result["unresolved"] >= 1
    assert Item.query.filter_by(
        cut_id=cut.id, status=ReviewStatus.Unresolved
    ).count() >= 1


def test_reopening_a_decided_item_puts_it_back_in_front_of_the_room(
    patrick, test_user, test_user_2, cut
):
    # R-0341, R-0257
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    item = db.session.get(Cut, cut.id).items[0]
    patrick.patch(f"/review/items/{item.id}", json={"choice": "reopen"})

    assert db.session.get(Item, item.id).status is ReviewStatus.Disputed
    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert refused.status_code == 400


def test_both_agreement_figures_are_kept(patrick, test_user, test_user_2, cut):
    # R-0250
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    result = patrick.get(f"/review/result?cut_id={cut.id}").get_json()
    assert result["first_pass"]["percent"] < result["after"]["percent"]


def test_what_every_coder_read_the_same_way_is_ratified_too(
    patrick, flask_app, test_user, test_user_2, cut
):
    # R-0250
    """An agreed item is never argued over, so ratifying is what confirms it
    onto the record."""
    same = {"people": [person(1, "Ann")], "events": [shift(10, 1, "a shift")]}
    coded(test_user, cut, same)
    coded(test_user_2, cut, dict(same, events=[dict(same["events"][0], id=20)]))
    open_vote(patrick, cut)
    agreed = [
        item
        for item in db.session.get(Cut, cut.id).items
        if item.status is ReviewStatus.Agreed
    ]
    assert agreed
    assert all(item.item_id is None for item in agreed)

    decide_all(patrick, cut)
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    record = export.ratified_record(db.session.get(Cut, cut.id))
    assert record["people"]
    assert record["events"]


def test_the_result_scores_the_coachs_own_pass(
    patrick, test_user, test_user_2, coach_user, cut
):
    # R-0293
    three_readings(test_user, test_user_2, coach_user, cut)
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    result = patrick.get(f"/review/result?cut_id={cut.id}").get_json()
    assert result["coach"]["agent"] == COACH
    assert result["coach"]["events"] is not None


def test_where_the_coach_differed_is_written_once_at_ratification(
    patrick, test_user, test_user_2, coach_user, cut
):
    # R-0254, R-0869
    three_readings(test_user, test_user_2, coach_user, cut)
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    with patch.object(divergence, "reasons", side_effect=lambda rows, cut, user_id: rows):
        patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    result = patrick.get(f"/review/result?cut_id={cut.id}").get_json()
    assert [
        (row["label"], row["room"], row["coach"]) for row in result["differed"]
    ] == [
        (
            "Ann · Father left · Jun 2021",
            "2021-06-01 · symptom: up",
            "2022-01-01 · symptom: down",
        )
    ]


def test_a_rule_carries_the_decision_it_came_from(
    patrick, test_user, test_user_2, cut
):
    # R-0275
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    with patch.object(ruledraft, "draft", return_value={1: "Date a shift by its start"}):
        patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    rule = Rule.query.filter_by(drafted_by=RuleSource.Ai).one()
    assert rule.source["cut_id"] == cut.id
    assert rule.source["review_item_id"]
    assert rule.ratified_at is not None


def test_changing_an_opinion_rewords_the_same_moment(patrick, test_user, test_user_2, cut):
    # R-0341
    """A change is a rewording, not a second event beside the first: it lands
    on the moment the opinions already name."""
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    item = next(
        i
        for i in db.session.get(Cut, cut.id).items
        if i.status is ReviewStatus.Disputed and i.item_kind.value == "event"
    )
    written = dict(item.opinions[0]["item"], description="what the room said")
    written.pop("id")
    patrick.patch(
        f"/review/items/{item.id}", json={"choice": "change", "value": written}
    )

    number = int(db.session.get(Item, item.id).item_id)
    events = ground_truth(cut.diagram_id)["events"]
    assert [(e["id"], e["description"]) for e in events] == [
        (number, "what the room said")
    ]


def test_a_person_can_be_decided_before_what_they_stand_on_is_ratified(
    patrick, test_user, test_user_2, cut
):
    # R-0322
    """Keeping a person born to a bond the coders all read the same way puts
    that bond on the case first, so the record has what the person needs and
    the room is not refused (R-0326)."""
    shared = {
        "people": [person(1, "Ann"), person(2, "Bo"), person(3, "Cass")],
        "pair_bonds": [{"id": 20, "person_a": 1, "person_b": 2}],
    }
    coded(test_user, cut, shared)
    coded(
        test_user_2,
        cut,
        dict(shared, people=[person(1, "Ann"), person(2, "Bo"), dict(person(3, "Cass"), parents=20)]),
    )
    open_vote(patrick, cut)
    disputed = next(
        i
        for i in db.session.get(Cut, cut.id).items
        if i.status is ReviewStatus.Disputed and i.item_kind.value == "person"
    )
    born = next(
        o for o in disputed.opinions if o["item"].get("parents") is not None
    )

    kept = patrick.patch(
        f"/review/items/{disputed.id}",
        json={"choice": "keep", "value": {"coding_id": born["coding_id"]}},
    )
    assert kept.status_code == 200, kept.get_data(as_text=True)
    bond = next(
        i for i in db.session.get(Cut, cut.id).items if i.item_kind.value == "pair_bond"
    )
    assert bond.item_id is not None


def test_a_decision_the_record_refuses_is_the_rooms_fault(
    patrick, test_user, test_user_2, cut
):
    # R-0453, R-0869
    """A shift with no variable is refused in the record's own words, not as a
    server error."""
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    item = next(
        i
        for i in db.session.get(Cut, cut.id).items
        if i.status is ReviewStatus.Disputed and i.item_kind.value == "event"
    )
    bare = {k: v for k, v in item.opinions[0]["item"].items() if k != "symptom"}
    refused = patrick.patch(
        f"/review/items/{item.id}", json={"choice": "change", "value": bare}
    )
    assert refused.status_code == 400
    assert refused.get_data(as_text=True) == (
        "The shift did not say what moved or which way."
    )


def test_a_cut_that_is_not_ratified_has_no_result(patrick, cut):
    # R-0242
    refused = patrick.get(f"/review/result?cut_id={cut.id}")
    assert refused.status_code == 400


def test_every_contributor_can_read_the_result(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0344
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    assert coder.get(f"/review/result?cut_id={cut.id}").status_code == 200


def test_a_ratified_cut_cannot_be_decided_again(patrick, test_user, test_user_2, cut):
    # R-0312
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    item = db.session.get(Cut, cut.id).items[0]
    refused = patrick.patch(f"/review/items/{item.id}", json={"choice": "unresolved"})
    assert refused.status_code == 400


def family(user, cut, first: int, married, gender="female"):
    """Ann and Bo, a couple, and their child Cass, in a coder's own numbers
    from `first`; the coders differ on Cass's gender and on whether the couple
    married, so every person and the couple are on the ballot."""
    ann, bo, cass, bond = first, first + 1, first + 2, first + 3
    return coded(
        user,
        cut,
        {
            "people": [
                person(ann, "Ann"),
                dict(person(bo, "Bo"), gender="male"),
                dict(person(cass, "Cass"), parents=bond, gender=gender),
            ],
            "pair_bonds": [
                {"id": bond, "person_a": ann, "person_b": bo, "married": married}
            ],
            "events": [shift(first + 4, cass, f"worried {gender}")],
        },
    )


def by_names(cut) -> Answer:
    """The model, stood in for: people by name, couples by their two names,
    events by kind, whatever numbers each coder gave them."""
    codings = snapshot.done_codings(cut)
    names = pairing.labels([c.id for c in codings], pairing.voter_ids(cut))
    versions = pairing.listed(codings)
    who = {
        key: item["name"]
        for key, (kind, item, _) in versions.items()
        if kind is ItemKind.Person
    }
    groups = {}
    for key, (kind, item, _) in versions.items():
        if kind is ItemKind.Person:
            said = item["name"]
        elif kind is ItemKind.PairBond:
            said = tuple(sorted(who[(key[0], item[s])] for s in ("person_a", "person_b")))
        else:
            said = item["kind"]
        groups.setdefault((kind, said), []).append(Entry(names[key[0]], key[1]))
    return Answer(
        [Pairing(e, "same", PairingConfidence.Sure) for e in groups.values()]
    )


def families(patrick, test_user, test_user_2, cut):
    a = family(test_user, cut, 1, True)
    b = family(test_user_2, cut, 50, None, gender="male")
    build(patrick, cut, by_names(db.session.get(Cut, cut.id)))
    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    return a, b


def pairing_of(cut, kind: ItemKind, name: str | None = None) -> Item:
    return next(
        i
        for i in db.session.get(Cut, cut.id).items
        if i.item_kind is kind
        and (name is None or i.opinions[0]["item"].get("name") == name)
    )


def keep(patrick, item: Item, coding) -> int:
    kept = patrick.patch(
        f"/review/items/{item.id}",
        json={"choice": "keep", "value": {"coding_id": coding.id}},
    )
    assert kept.status_code == 200, kept.get_data(as_text=True)
    return int(db.session.get(Item, item.id).item_id)


def test_keeping_in_any_order_links_through_the_ground_truths_own_numbers(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986
    a, b = families(patrick, test_user, test_user_2, cut)
    worry = keep(patrick, pairing_of(cut, ItemKind.Event), b)
    cass = keep(patrick, pairing_of(cut, ItemKind.Person, "Cass"), b)
    bond = keep(patrick, pairing_of(cut, ItemKind.PairBond), a)
    ann = keep(patrick, pairing_of(cut, ItemKind.Person, "Ann"), b)
    bo = keep(patrick, pairing_of(cut, ItemKind.Person, "Bo"), a)

    truth = ground_truth(case.id)
    people = {p["id"]: p for p in truth["people"]}
    assert sorted(p["name"] for p in people.values()) == ["Ann", "Bo", "Cass"]
    assert people[cass]["parents"] == bond
    assert people[cass]["gender"] == "male"
    assert [(pb["person_a"], pb["person_b"], pb["married"]) for pb in truth["pair_bonds"]] == [
        (ann, bo, True)
    ]
    assert [(e["id"], e["person"]) for e in truth["events"]] == [(worry, cass)]


def test_a_parent_left_unresolved_leaves_the_link_empty_at_ratify(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986
    a, b = families(patrick, test_user, test_user_2, cut)
    keep(patrick, pairing_of(cut, ItemKind.Event), a)
    cass = keep(patrick, pairing_of(cut, ItemKind.Person, "Cass"), a)
    patrick.patch(
        f"/review/items/{pairing_of(cut, ItemKind.PairBond).id}",
        json={"choice": "unresolved"},
    )
    keep(patrick, pairing_of(cut, ItemKind.Person, "Ann"), a)
    keep(patrick, pairing_of(cut, ItemKind.Person, "Bo"), a)

    ratified = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert ratified.status_code == 200, ratified.get_data(as_text=True)
    truth = ground_truth(case.id)
    assert truth["pair_bonds"] == []
    assert next(p for p in truth["people"] if p["id"] == cass).get("parents") is None
    assert pairing_of(cut, ItemKind.PairBond).item_id is None
    record = export.ratified_record(db.session.get(Cut, cut.id))
    assert sorted(p["name"] for p in record["people"]) == ["Ann", "Bo", "Cass"]
    assert len(record["events"]) == 1


def test_ratify_is_refused_when_a_kept_event_is_about_someone_left_unresolved(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986
    a, b = families(patrick, test_user, test_user_2, cut)
    keep(patrick, pairing_of(cut, ItemKind.Event), a)
    for name in ("Ann", "Bo"):
        keep(patrick, pairing_of(cut, ItemKind.Person, name), a)
    keep(patrick, pairing_of(cut, ItemKind.PairBond), a)
    patrick.patch(
        f"/review/items/{pairing_of(cut, ItemKind.Person, 'Cass').id}",
        json={"choice": "unresolved"},
    )
    before = ground_truth(case.id)

    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert refused.status_code == 400
    assert refused.get_data(as_text=True) == (
        "The event “worried female” is kept, but Cass on it was left unresolved: "
        "keep Cass, or leave that one unresolved too."
    )
    assert db.session.get(Cut, cut.id).ratified_at is None
    assert ground_truth(case.id) == before


def test_the_meeting_never_writes_the_persons_own_diagram(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986
    db.session.refresh(case)
    stored = case.data
    a, b = families(patrick, test_user, test_user_2, cut)
    for item in list(db.session.get(Cut, cut.id).items):
        if item.status is ReviewStatus.Disputed:
            keep(patrick, item, b)
    ratified = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert ratified.status_code == 200, ratified.get_data(as_text=True)

    db.session.refresh(case)
    assert case.data == stored
    assert len(ground_truth(case.id)["people"]) == 3


def test_the_ground_truth_diagram_is_not_in_the_diagram_list(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986, R-0951
    a, b = families(patrick, test_user, test_user_2, cut)
    keep(patrick, pairing_of(cut, ItemKind.Person, "Ann"), a)
    truth = db.session.get(Diagram, case.id).ground_truth_diagram_id
    assert db.session.get(Diagram, truth).name == "ground truth of Case A"

    listed = patrick.get("/app/diagrams").get_json()
    assert truth not in [d["id"] for d in listed]
    assert case.id in [d["id"] for d in listed]


def test_a_later_cut_writes_into_the_same_ground_truth_diagram(
    patrick, test_user, test_user_2, case, cut, turns
):
    # R-0986
    a, b = families(patrick, test_user, test_user_2, cut)
    keep(patrick, pairing_of(cut, ItemKind.Person, "Ann"), a)
    truth = db.session.get(Diagram, case.id).ground_truth_diagram_id
    later = Cut(
        diagram_id=case.id,
        start_statement_id=turns[2].id,
        end_statement_id=turns[3].id,
        user_id=test_user.id,
    )
    db.session.add(later)
    db.session.commit()
    a2 = family(test_user, later, 1, True)
    family(test_user_2, later, 50, None, gender="male")
    build(patrick, later, by_names(db.session.get(Cut, later.id)))
    patrick.patch(f"/review/cuts/{later.id}", json={"vote_opened_at": True})
    keep(patrick, pairing_of(later, ItemKind.Person, "Ann"), a2)

    assert db.session.get(Diagram, case.id).ground_truth_diagram_id == truth
    names = [p["name"] for p in ground_truth(case.id)["people"]]
    assert names.count("Ann") == 2


def test_a_refused_first_keep_leaves_the_item_open(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986
    a = coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    b = coded(
        test_user_2,
        cut,
        {"people": [person(1, "Ann")], "events": [dict(shift(10, 1, "a"), symptom=None)]},
    )
    open_vote(patrick, cut)
    item = pairing_of(cut, ItemKind.Event)

    refused = patrick.patch(
        f"/review/items/{item.id}",
        json={"choice": "keep", "value": {"coding_id": b.id}},
    )
    assert refused.status_code == 400
    db.session.expire_all()
    row = db.session.get(Item, item.id)
    assert (row.status, row.kept_coding_id, row.item_id) == (
        ReviewStatus.Disputed,
        None,
        None,
    )
    keep(patrick, item, a)
    assert db.session.get(Item, item.id).status is ReviewStatus.Decided


def couples(user, cut, first: int, day: str, married):
    """Ann and Bo's marriage, separation and bonding, in a coder's own numbers,
    the coders apart on the day and on whether they married."""
    ann, bo, bond = first, first + 1, first + 2
    return coded(
        user,
        cut,
        {
            "people": [person(ann, "Ann"), dict(person(bo, "Bo"), gender="male")],
            "pair_bonds": [
                {"id": bond, "person_a": ann, "person_b": bo, "married": married}
            ],
            "events": [
                {"id": first + 3 + n, "kind": kind, "person": ann, "spouse": bo, "dateTime": day}
                for n, kind in enumerate(("married", "separated", "bonded"))
            ],
        },
    )


def test_couple_events_are_kept_before_their_pair_bond(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986
    a = couples(test_user, cut, 1, "1991-06-01", True)
    couples(test_user_2, cut, 50, "1992-06-01", None)
    build(patrick, cut, by_names(db.session.get(Cut, cut.id)))
    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    events = [i for i in db.session.get(Cut, cut.id).items if i.item_kind is ItemKind.Event]
    for item in events:
        keep(patrick, item, a)
    stand_in = ground_truth(case.id)["pair_bonds"]
    assert len(stand_in) == 1

    bond = keep(patrick, pairing_of(cut, ItemKind.PairBond), a)
    truth = ground_truth(case.id)
    assert [(b["id"], b["married"]) for b in truth["pair_bonds"]] == [(bond, True)]
    assert bond == stand_in[0]["id"]
    pair = {bond_of["person_a"] for bond_of in truth["pair_bonds"]} | {
        bond_of["person_b"] for bond_of in truth["pair_bonds"]
    }
    assert all({e["person"], e["spouse"]} == pair for e in truth["events"])


def test_ratify_is_refused_when_a_kept_couple_events_pair_bond_is_unresolved(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986
    a = couples(test_user, cut, 1, "1991-06-01", True)
    couples(test_user_2, cut, 50, "1992-06-01", None)
    build(patrick, cut, by_names(db.session.get(Cut, cut.id)))
    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    for item in list(db.session.get(Cut, cut.id).items):
        if item.status is not ReviewStatus.Disputed:
            continue
        if item.item_kind is ItemKind.PairBond:
            patrick.patch(f"/review/items/{item.id}", json={"choice": "unresolved"})
        else:
            keep(patrick, item, a)

    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert refused.status_code == 400
    assert "the couple Ann and Bo was left unresolved" in refused.get_data(as_text=True)
    assert db.session.get(Cut, cut.id).ratified_at is None


def test_the_vote_is_not_closed_again_once_the_meeting_has_decided(
    patrick, test_user, test_user_2, cut
):
    # R-0987
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut, choice="unresolved")

    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": None})
    assert refused.status_code == 400
    assert refused.get_data(as_text=True) == (
        "The meeting has already decided items on this ballot; reopen them at "
        "the meeting before closing the vote."
    )
    assert db.session.get(Cut, cut.id).vote_opened_at is not None


def test_a_ratified_cut_never_closes_its_vote_again(
    patrick, test_user, test_user_2, cut
):
    # R-0987
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")], "events": []})
    open_vote(patrick, cut)
    decide_all(patrick, cut)
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": None})
    assert refused.status_code == 400
    assert refused.get_data(as_text=True) == (
        "This cut is ratified, so its vote cannot be closed again."
    )


def two_apart(test_user, test_user_2, cut):
    """Ann, whom both coders wrote; her worry, which they read differently;
    her move, which only the second wrote. Both coders' codings are done."""
    first = coded(
        test_user,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(10, 1, "worried")]},
    )
    second = coded(
        test_user_2,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [
                dict(shift(20, 1, "worried"), symptom="down"),
                shift(21, 1, "moved", "2021-06-01"),
            ],
        },
    )
    return first, second


def described(cut, words: str) -> Item:
    return next(
        item
        for item in db.session.get(Cut, cut.id).items
        if item.item_kind is ItemKind.Event
        and item.opinions[0]["item"]["description"] == words
    )


def vote(client, item: Item, coding=None):
    """A vote for that coding's version, or with none to drop the item."""
    said = (
        {"choice": "opinion", "value": {"coding_id": coding.id}}
        if coding
        else {"choice": "drop"}
    )
    assert client.put(f"/review/items/{item.id}/vote", json=said).status_code == 200


def picks(patrick, cut) -> dict[int, int | None]:
    tally = patrick.get(f"/review/tallies?cut_id={cut.id}").get_json()
    return {row["review_item_id"]: row["picked_coding_id"] for row in tally}


def test_an_item_every_voter_picked_the_same_option_on_is_ratified_with_no_choice(
    patrick, coder, test_user, test_user_2, cut
):
    # R-1021
    _, second = two_apart(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    worried, moved = described(cut, "worried"), described(cut, "moved")
    for client in (patrick, coder):
        vote(client, worried, second)
        vote(client, moved)
    assert picks(patrick, cut)[worried.id] == second.id
    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert "1 items still need a choice" in refused.get_data(as_text=True)
    ballot = coder.get(f"/review/items?cut_id={cut.id}").get_json()
    assert next(i for i in ballot if i["id"] == worried.id)["status"] == "disputed"

    patrick.patch(f"/review/items/{moved.id}", json={"choice": "unresolved"})
    done = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert done.status_code == 200
    item = db.session.get(Item, worried.id)
    assert (item.status, item.kept_coding_id) == (ReviewStatus.Agreed, second.id)
    events = export.ratified_record(db.session.get(Cut, cut.id))["events"]
    assert [(one["description"], one["symptom"]) for one in events] == [("worried", "down")]


def test_an_item_needs_a_choice_when_a_vote_is_missing_different_or_a_drop(
    patrick, coder, test_user, test_user_2, cut
):
    # R-1021
    first, second = two_apart(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    worried, moved = described(cut, "worried"), described(cut, "moved")
    vote(patrick, worried, first)
    assert picks(patrick, cut)[worried.id] is None

    vote(coder, worried, second)
    assert picks(patrick, cut)[worried.id] is None

    mine = Vote.query.filter_by(review_item_id=worried.id, user_id=test_user_2.id).one()
    mine.choice, mine.value = VoteChoice.Change, {"title": "worried"}
    db.session.commit()
    assert picks(patrick, cut)[worried.id] is None

    vote(patrick, moved)
    vote(coder, moved)
    assert picks(patrick, cut)[moved.id] is None


def test_the_room_can_still_settle_an_item_every_voter_picked_the_same_option_on(
    patrick, coder, test_user, test_user_2, cut
):
    # R-1021
    first, second = two_apart(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    worried, moved = described(cut, "worried"), described(cut, "moved")
    for client in (patrick, coder):
        vote(client, worried, second)
        vote(client, moved, second)
    patrick.patch(
        f"/review/items/{worried.id}",
        json={"choice": "keep", "value": {"coding_id": first.id}},
    )
    patrick.patch(f"/review/items/{moved.id}", json={"choice": "unresolved"})
    done = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert done.status_code == 200
    assert db.session.get(Item, worried.id).status is ReviewStatus.Decided
    assert db.session.get(Item, moved.id).status is ReviewStatus.Unresolved
    events = export.ratified_record(db.session.get(Cut, cut.id))["events"]
    assert [one["symptom"] for one in events] == ["up"]


def test_a_refused_ratify_leaves_the_vote_as_it_was(
    patrick, coder, test_user, test_user_2, cut
):
    # R-1021, R-0986
    _, second = two_apart(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    worried, moved = described(cut, "worried"), described(cut, "moved")
    for client in (patrick, coder):
        vote(client, worried, second)
        vote(client, moved, second)
    ann = next(
        i for i in db.session.get(Cut, cut.id).items if i.item_kind is ItemKind.Person
    )
    patrick.patch(f"/review/items/{ann.id}", json={"choice": "unresolved"})
    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert refused.status_code == 400
    assert db.session.get(Item, worried.id).status is ReviewStatus.Disputed
    vote(coder, worried)
    assert picks(patrick, cut)[worried.id] is None

    patrick.patch(
        f"/review/items/{ann.id}",
        json={"choice": "keep", "value": {"coding_id": second.id}},
    )
    patrick.patch(f"/review/items/{worried.id}", json={"choice": "unresolved"})
    done = patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert done.status_code == 200
    events = export.ratified_record(db.session.get(Cut, cut.id))["events"]
    assert [one["description"] for one in events] == ["moved"]
