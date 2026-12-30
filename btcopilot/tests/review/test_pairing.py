"""The ballot by pairing: the pairing job, its fixed check, Patrick's joins and
splits before the vote opens, opening as a second step, and agreement by who
people are. The model is stood in for; the prompt's own eval is live."""

from mock import Mock, patch

from btcopilot import extensions, llmutil, turnlog
from btcopilot.extensions import db
from btcopilot.metered import Metered
from btcopilot.models import Diagram, Observation, ObservationKind, Purpose, User
from btcopilot.review import adapter, pairing, routes, snapshot
from btcopilot.review.routes import items
from btcopilot.review.models import Cut, Item, ReviewStatus, Vote, VoteChoice
from btcopilot.review.models.item import PairingConfidence
from btcopilot.review.pairing import Answer, Entry, Pairing
from btcopilot.schema import ItemKind
from btcopilot.tests.review.conftest import QUEUE, coded, ground_truth, person, shift



def words(kind, item) -> tuple:
    if kind is ItemKind.Person:
        return (kind, item["name"])
    if kind is ItemKind.PairBond:
        return (kind, item["person_a"], item["person_b"])
    return (kind, item.get("description"))


def labelled(cut) -> dict[int, str]:
    """Each coding's label, as the call is given it."""
    codings = snapshot.done_codings(cut)
    return pairing.labels([c.id for c in codings], pairing.voter_ids(cut))


def by_words(cut) -> Answer:
    """The model, stood in for: versions in the same words are one thing."""
    names = labelled(cut)
    groups = {}
    for key, (kind, item, _) in pairing.listed(snapshot.done_codings(cut)).items():
        groups.setdefault(words(kind, item), []).append(Entry(names[key[0]], key[1]))
    return Answer(
        [Pairing(e, "same words", PairingConfidence.Sure) for e in groups.values()]
    )


def build(patrick, cut, answer=None):
    """Patrick asks for the ballot; the job runs where the queue would."""

    def asked(meter, *args, **kwargs):
        return answer or by_words(db.session.get(Cut, cut.id))

    with (
        patch.object(Metered, "structured", asked),
        patch.object(extensions, "celery", QUEUE),
    ):
        return patrick.post("/review/items", json={"cut_id": cut.id})


def open_vote(patrick, cut):
    build(patrick, cut)
    return patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})


def two_codings(test_user, test_user_2, cut):
    """Ann's worry, written by both coders; Ann's move, by one."""
    a = coded(
        test_user,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(10, 1, "worried")]},
    )
    b = coded(
        test_user_2,
        cut,
        {
            "people": [person(5, "Ann")],
            "events": [shift(20, 5, "worried"), shift(21, 5, "moved", "2021-06-01")],
        },
    )
    return a, b


def test_asking_for_the_ballot_builds_the_pairings_on_the_worker(
    patrick, test_user, test_user_2, cut
):
    # R-0961, R-0962, R-0964
    a, b = two_codings(test_user, test_user_2, cut)
    asked = build(patrick, cut)
    assert asked.status_code == 202

    read = patrick.get(f"/review/cuts/{cut.id}").get_json()
    assert read["ballot"] == "built"
    assert read["pairing_agent"]["model"] == pairing.MODEL
    worried = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id)
        if i.item_kind is ItemKind.Event and len(i.opinions) == 2
    )
    assert sorted((o["coding_id"], o["item_id"]) for o in worried.opinions) == [
        (a.id, 10),
        (b.id, 20),
    ]
    assert worried.pairing_reason == "same words"


def test_the_pairing_call_is_fable_on_its_own_purpose(
    patrick, test_user, test_user_2, cut
):
    # R-0961, R-0962
    two_codings(test_user, test_user_2, cut)
    asked = {}

    def structured(meter, prompt, fmt, schema, limit, model=None):
        asked.update(model=model, purpose=meter.purpose, prompt=prompt)
        return by_words(db.session.get(Cut, cut.id))

    with (
        patch.object(Metered, "structured", structured),
        patch.object(extensions, "celery", QUEUE),
    ):
        patrick.post("/review/items", json={"cut_id": cut.id})
    assert asked["model"] == "claude-fable-5-2"
    assert asked["purpose"] is Purpose.Pairing
    assert "turn 0" in asked["prompt"] and '"description": "moved"' in asked["prompt"]


def test_a_coders_version_left_out_fails_the_ballot_and_is_observed(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    a, b = two_codings(test_user, test_user_2, cut)
    names = labelled(cut)
    short = Answer(
        [
            Pairing(
                [Entry(names[a.id], 10), Entry(names[b.id], 20)],
                "same",
                PairingConfidence.Sure,
            )
        ]
    )
    build(patrick, cut, short)

    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "failed"
    seen = Observation.query.filter_by(kind=ObservationKind.PairingCheck).one()
    assert [b.id, 21] in seen.detail["missing"]
    assert seen.diagram_id == cut.diagram_id
    opened = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert opened.status_code == 400


def test_a_pairing_of_a_person_and_an_event_fails_the_check(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    a, b = two_codings(test_user, test_user_2, cut)
    mixed = by_words(cut)
    mixed.pairings[0].entries.append(mixed.pairings[1].entries.pop())
    build(patrick, cut, mixed)

    seen = Observation.query.filter_by(kind=ObservationKind.PairingCheck).one()
    assert seen.detail["mixed"]


def test_the_vote_opens_only_on_built_pairings_and_never_rebuilds_them(
    patrick, test_user, test_user_2, cut
):
    # R-0963
    two_codings(test_user, test_user_2, cut)
    early = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert early.status_code == 400

    build(patrick, cut)
    before = sorted(i.id for i in Item.query.filter_by(cut_id=cut.id))
    opened = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert opened.get_json()["ballot"] == "open"
    assert sorted(i.id for i in Item.query.filter_by(cut_id=cut.id)) == before


def test_a_coding_finished_after_the_pairings_keeps_the_vote_shut(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    coded(test_user, cut, {"people": [person(1, "Ann")]})
    build(patrick, cut)
    coded(test_user_2, cut, {"people": [person(5, "Ann")]})

    opened = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert opened.status_code == 400
    assert db.session.get(Cut, cut.id).vote_opened_at is None


def test_the_ballot_is_never_rebuilt_over_votes(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0963, R-0275
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id)
        if i.status is ReviewStatus.Disputed
    )
    db.session.add(
        Vote(review_item_id=item.id, user_id=coder.user.id, choice=VoteChoice.Drop)
    )
    db.session.commit()

    refused = build(patrick, cut)
    assert refused.status_code == 409
    assert refused.get_data(as_text=True) == "the ballot is open"
    cut_row = db.session.get(Cut, cut.id)
    cut_row.vote_opened_at = None
    db.session.commit()
    refused = build(patrick, cut)
    assert refused.status_code == 409
    assert refused.get_data(as_text=True) == "1 votes stand on this cut's items"
    assert Vote.query.count() == 1


def test_people_are_agreed_by_who_they_are_not_by_their_numbers(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)

    rows = {
        (i.item_kind, len(i.opinions)): i.status
        for i in Item.query.filter_by(cut_id=cut.id)
    }
    assert rows[(ItemKind.Person, 2)] is ReviewStatus.Agreed
    assert rows[(ItemKind.Event, 2)] is ReviewStatus.Agreed
    assert rows[(ItemKind.Event, 1)] is ReviewStatus.Disputed


def test_parents_named_in_either_order_are_the_same_parents(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    a = coded(
        test_user,
        cut,
        {
            "people": [
                person(1, "Wally"),
                person(2, "Louann"),
                dict(person(3, "Kid"), parents=7),
            ],
            "pair_bonds": [{"id": 7, "person_a": 1, "person_b": 2}],
        },
    )
    b = coded(
        test_user_2,
        cut,
        {
            "people": [
                person(4, "Louann"),
                person(5, "Wally"),
                dict(person(6, "Kid"), parents=8),
            ],
            "pair_bonds": [{"id": 8, "person_a": 4, "person_b": 5}],
        },
    )
    n = labelled(cut)
    together = [
        [Entry(n[a.id], 1), Entry(n[b.id], 5)],
        [Entry(n[a.id], 2), Entry(n[b.id], 4)],
        [Entry(n[a.id], 3), Entry(n[b.id], 6)],
        [Entry(n[a.id], 7), Entry(n[b.id], 8)],
    ]
    build(
        patrick,
        cut,
        Answer([Pairing(e, "same", PairingConfidence.Sure) for e in together]),
    )

    assert {i.status for i in Item.query.filter_by(cut_id=cut.id)} == {
        ReviewStatus.Agreed
    }


def test_a_persons_name_is_never_a_difference_but_their_last_name_is(
    patrick, test_user, test_user_2, cut
):
    # R-0968, R-0961
    a = coded(
        test_user,
        cut,
        {
            "people": [
                person(1, "Jim's first wife"),
                person(2, "Emily"),
                dict(person(3, "Ann"), last_name="Hale"),
            ]
        },
    )
    b = coded(
        test_user_2,
        cut,
        {
            "people": [
                person(4, "Julia's mother"),
                person(5, "Patrick's partner"),
                dict(person(6, "Ann"), last_name="Hall"),
            ]
        },
    )
    n = labelled(cut)
    build(
        patrick,
        cut,
        Answer(
            [
                Pairing(
                    [Entry(n[a.id], x), Entry(n[b.id], y)],
                    "same",
                    PairingConfidence.Sure,
                )
                for x, y in [(1, 4), (2, 5), (3, 6)]
            ]
        ),
    )

    status = {
        i.opinions[0]["item_id"]: i.status for i in Item.query.filter_by(cut_id=cut.id)
    }
    assert status == {
        1: ReviewStatus.Agreed,
        2: ReviewStatus.Agreed,
        3: ReviewStatus.Disputed,
    }


def test_the_reason_never_names_a_coding_by_its_label_or_number(
    patrick, test_user, test_user_2, cut
):
    # R-0969
    a, b = two_codings(test_user, test_user_2, cut)
    asked = {}

    def structured(meter, prompt, fmt, schema, limit, model=None):
        asked["prompt"] = prompt
        answer = by_words(db.session.get(Cut, cut.id))
        answer.pairings[0].reason = (
            f"Coder A wrote a separate mother for each child, where coder B and "
            f"Coding {b.id} wrote one first wife"
        )
        return answer

    with (
        patch.object(Metered, "structured", structured),
        patch.object(extensions, "celery", QUEUE),
    ):
        patrick.post("/review/items", json={"cut_id": cut.id})

    assert '"coder": "coder A"' in asked["prompt"]
    assert "coding_id" not in asked["prompt"]
    reasons = {i.pairing_reason for i in Item.query.filter_by(cut_id=cut.id)}
    assert (
        "One coder wrote a separate mother for each child, where one coder and "
        "one coder wrote one first wife"
    ) in reasons


def test_one_coder_with_two_versions_of_one_thing_is_not_agreed(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    coded(
        test_user,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(10, 1, "moved")]},
    )
    coded(
        test_user_2,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [shift(20, 1, "moved"), shift(21, 1, "moved")],
        },
    )
    open_vote(patrick, cut)

    moved = next(i for i in Item.query.filter_by(cut_id=cut.id) if len(i.opinions) == 3)
    assert moved.status is ReviewStatus.Disputed
    row = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    assert next(r for r in row if r["id"] == moved.id)["not_coded"] == 0


def test_patrick_splits_a_version_off_into_its_own_pairing(
    patrick, test_user, test_user_2, cut
):
    # R-0963
    a, b = two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    worried = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id)
        if len(i.opinions) == 2 and i.item_kind is ItemKind.Event
    )

    split = patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 20}]},
    )
    assert split.status_code == 201
    body = split.get_json()
    assert body["deleted"] == []
    assert {r["pairing_reason"] for r in body["items"]} == {pairing.SET_BY_PATRICK}
    assert {r["pairing_confidence"] for r in body["items"]} == {"sure"}
    assert [
        (o["coding_id"], o["item_id"])
        for o in db.session.get(Item, worried.id).opinions
    ] == [(a.id, 10)]


def test_patrick_joins_two_pairings_and_the_emptied_one_goes(
    patrick, test_user, test_user_2, cut
):
    # R-0963
    a, b = two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    rows = Item.query.filter_by(cut_id=cut.id, item_kind=ItemKind.Event).all()
    worried = next(i for i in rows if len(i.opinions) == 2)
    moved = next(i for i in rows if len(i.opinions) == 1)

    joined = patrick.patch(
        f"/review/items/{worried.id}",
        json={
            "opinions": [
                {"coding_id": a.id, "item_id": 10},
                {"coding_id": b.id, "item_id": 20},
                {"coding_id": b.id, "item_id": 21},
            ]
        },
    ).get_json()
    assert joined["deleted"] == [moved.id]
    assert len(db.session.get(Item, worried.id).opinions) == 3


def test_a_join_or_split_of_a_person_with_an_event_is_refused(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    a, b = two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    refused = patrick.post(
        "/review/items",
        json={
            "cut_id": cut.id,
            "opinions": [
                {"coding_id": a.id, "item_id": 1},
                {"coding_id": a.id, "item_id": 10},
            ],
        },
    )
    assert refused.status_code == 400


def test_a_coder_never_reads_the_pairings_before_the_vote(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0961, R-0963
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)

    assert coder.get(f"/review/items?cut_id={cut.id}").get_json() == []
    mine = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    assert all(r["pairing_confidence"] == "sure" for r in mine)

    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    theirs = coder.get(f"/review/items?cut_id={cut.id}").get_json()
    assert theirs and all("pairing_reason" not in r for r in theirs)
    assert all("pairing_confidence" not in r for r in theirs)


def test_each_version_names_who_a_relationship_shift_is_toward(
    patrick, test_user, test_user_2, cut
):
    # R-0965
    toward = dict(
        shift(10, 1, "fought"), relationship="conflict", relationshipTargets=[2]
    )
    coded(
        test_user,
        cut,
        {"people": [person(1, "Ann"), person(2, "Bo")], "events": [toward]},
    )
    coded(
        test_user_2,
        cut,
        {"people": [person(1, "Ann"), person(2, "Bo")], "events": [toward]},
    )
    build(patrick, cut)

    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    fought = next(r for r in rows if r["item_kind"] == "event")
    assert [o["toward_names"] for o in fought["opinions"]] == [["Bo"], ["Bo"]]


def test_a_coder_takes_their_own_vote_back(patrick, coder, test_user, test_user_2, cut):
    # R-0965
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id)
        if i.status is ReviewStatus.Disputed
    )
    patrick.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    coder.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})

    taken = coder.delete(f"/review/items/{item.id}/vote")
    assert taken.status_code == 204
    assert [v.user_id for v in Vote.query.all()] == [patrick.user.id]


def test_no_vote_is_taken_back_while_the_vote_is_shut(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0965
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    item = Item.query.filter_by(cut_id=cut.id).first()
    assert coder.delete(f"/review/items/{item.id}/vote").status_code == 400


def test_a_failed_call_leaves_the_ballot_failed_and_is_never_retried(
    patrick, test_user, test_user_2, cut
):
    # R-0961
    two_codings(test_user, test_user_2, cut)
    calls = []

    def refused(meter, *args, **kwargs):
        calls.append(1)
        raise llmutil.Billed("refused", llmutil.Served("m"), llmutil.Spent())

    with (
        patch.object(Metered, "structured", refused),
        patch.object(extensions, "celery", QUEUE),
    ):
        try:
            patrick.post("/review/items", json={"cut_id": cut.id})
        except llmutil.Billed:
            pass
    assert calls == [1]
    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "failed"


def test_keeping_a_coder_with_two_versions_writes_both(
    patrick, test_user, test_user_2, case, cut
):
    # R-0961, R-0257
    coded(
        test_user,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(10, 1, "moved")]},
    )
    b = coded(
        test_user_2,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [
                dict(shift(20, 1, "moved"), kind="noted", symptom=None),
                shift(21, 1, "moved"),
            ],
        },
    )
    open_vote(patrick, cut)
    both = next(i for i in Item.query.filter_by(cut_id=cut.id) if len(i.opinions) == 3)

    kept = patrick.patch(
        f"/review/items/{both.id}",
        json={"choice": "keep", "value": {"coding_id": b.id}},
    )
    assert kept.status_code == 200
    events = ground_truth(case.id)["events"]
    assert sorted(e["kind"] for e in events) == ["noted", "shift"]


def test_a_job_that_breaks_after_its_call_fails_the_ballot_and_can_build_again(
    patrick, test_user, test_user_2, cut
):
    # R-0961, R-0517
    two_codings(test_user, test_user_2, cut)

    def broke(meter, *args, **kwargs):
        raise KeyError("No price for model claude-fable-5-2")

    with (
        patch.object(Metered, "structured", broke),
        patch.object(extensions, "celery", QUEUE),
    ):
        assert patrick.post("/review/items", json={"cut_id": cut.id}).status_code == 500
    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "failed"
    seen = Observation.query.filter_by(kind=ObservationKind.PairingCheck).one()
    assert "No price" in seen.detail["error"]
    assert build(patrick, cut).status_code == 202
    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "built"


def test_a_job_whose_worker_died_fails_the_ballot_on_the_next_read(
    patrick, test_user, test_user_2, cut
):
    # R-0961, R-0517
    two_codings(test_user, test_user_2, cut)
    with patch.object(extensions, "celery", Mock()):
        assert patrick.post("/review/items", json={"cut_id": cut.id}).status_code == 202
    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "building"

    turnlog.store().holds.clear()
    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "failed"
    seen = Observation.query.filter_by(kind=ObservationKind.PairingCheck).one()
    assert seen.detail["error"] == pairing.LOST
    assert build(patrick, cut).status_code == 202
    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "built"


def test_patrick_votes_on_the_built_ballot_before_any_coder(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0980
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    moved = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id)
        if i.status is ReviewStatus.Disputed
    )
    vote = {"choice": "opinion", "value": {"coding_id": moved.opinions[0]["coding_id"]}}

    assert patrick.put(f"/review/items/{moved.id}/vote", json=vote).status_code == 200
    refused = coder.put(f"/review/items/{moved.id}/vote", json=vote)
    assert refused.status_code == 400
    assert patrick.delete(f"/review/items/{moved.id}/vote").status_code == 204
    patrick.put(f"/review/items/{moved.id}/vote", json=vote)

    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert [(v.user_id, v.review_item_id) for v in Vote.query.all()] == [
        (patrick.user.id, moved.id)
    ]


def test_each_pairing_is_agreed_or_disputed_from_the_build_and_after_a_split_or_join(
    patrick, test_user, test_user_2, cut
):
    # R-0980
    a, b = two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    worried = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id, item_kind=ItemKind.Event)
        if len(i.opinions) == 2
    )
    assert worried.status is ReviewStatus.Agreed

    patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 20}]},
    )
    assert db.session.get(Item, worried.id).status is ReviewStatus.Disputed

    patrick.patch(
        f"/review/items/{worried.id}",
        json={
            "opinions": [
                {"coding_id": a.id, "item_id": 10},
                {"coding_id": b.id, "item_id": 20},
            ]
        },
    )
    assert db.session.get(Item, worried.id).status is ReviewStatus.Agreed


def test_a_join_takes_back_patricks_votes_on_the_pairings_it_changes_only(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0980
    a, b = two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 20}]},
    )
    rows = Item.query.filter_by(cut_id=cut.id, item_kind=ItemKind.Event).all()
    worried = next(i for i in rows if i.opinions[0]["item_id"] == 10)
    moved = next(i for i in rows if i.opinions[0]["item_id"] == 21)
    for item in (worried, moved):
        patrick.put(
            f"/review/items/{item.id}/vote",
            json={
                "choice": "opinion",
                "value": {"coding_id": item.opinions[0]["coding_id"]},
            },
        )

    patrick.patch(
        f"/review/items/{worried.id}",
        json={
            "opinions": [
                {"coding_id": a.id, "item_id": 10},
                {"coding_id": b.id, "item_id": 20},
            ]
        },
    )
    assert [v.review_item_id for v in Vote.query.all()] == [moved.id]


def test_a_coder_never_gets_the_pairing_reason_or_confidence(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0980, R-0254
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    item = Item.query.filter_by(cut_id=cut.id).first()
    assert "pairing_reason" not in items.payload(item, named=False)
    assert "pairing_confidence" not in items.payload(item, named=False)
    assert coder.get(f"/review/items?cut_id={cut.id}").get_json() == []

    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    for reader in (coder, patrick):
        rows = reader.get(f"/review/items?cut_id={cut.id}").get_json()
        assert rows
        assert not any({"pairing_reason", "pairing_confidence"} & set(r) for r in rows)


def test_a_coders_vote_is_in_only_once_every_item_has_a_vote(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0981
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    cut = db.session.get(Cut, cut.id)
    first, *rest = routes.open_items(cut)
    for item in rest:
        coder.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    assert not routes.voted(cut, coder.user)

    coder.put(f"/review/items/{first.id}/vote", json={"choice": "drop"})
    assert routes.voted(cut, coder.user)


def close_vote(patrick, cut):
    return patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": None})


def drop_all(voter, cut):
    for item in routes.open_items(db.session.get(Cut, cut.id)):
        voter.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})


def test_closing_the_vote_again_keeps_every_vote(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0987
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    drop_all(coder, cut)
    drop_all(patrick, cut)
    before = Vote.query.count()

    closed = close_vote(patrick, cut)
    assert closed.status_code == 200
    assert closed.get_json()["vote_opened_at"] is None
    assert Vote.query.count() == before


def test_only_patrick_closes_the_vote_and_only_an_open_one(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0987
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    assert close_vote(coder, cut).status_code != 200
    assert db.session.get(Cut, cut.id).vote_opened_at is not None
    assert close_vote(patrick, cut).status_code == 200
    again = close_vote(patrick, cut)
    assert again.status_code == 400
    assert again.get_data(as_text=True) == "The vote is not open."


def test_while_closed_again_only_patrick_votes_and_reads_the_reasons(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0987, R-0980, R-0254
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    close_vote(patrick, cut)
    item = routes.open_items(db.session.get(Cut, cut.id))[0]

    refused = coder.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    assert refused.status_code == 400
    assert refused.get_data(as_text=True) == "The vote is not open."
    own = patrick.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    assert own.status_code == 200
    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    assert all(r["pairing_reason"] and r["pairing_confidence"] for r in rows)
    assert coder.get(f"/review/items?cut_id={cut.id}").get_json() == []


def three_events(test_user, test_user_2, cut):
    """Ann's worry, written by both coders; a fight by one, a move by the other."""
    a = coded(
        test_user,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [shift(10, 1, "worried"), shift(11, 1, "fought")],
        },
    )
    b = coded(
        test_user_2,
        cut,
        {
            "people": [person(5, "Ann")],
            "events": [shift(20, 5, "worried"), shift(21, 5, "moved", "2021-06-01")],
        },
    )
    return a, b


def event_of(cut, item_id) -> Item:
    return next(
        i
        for i in Item.query.filter_by(cut_id=cut.id, item_kind=ItemKind.Event)
        if item_id in {o["item_id"] for o in i.opinions}
    )


def test_a_split_while_closed_again_takes_back_every_vote_on_what_it_changed_only(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0987, R-0980
    a, b = three_events(test_user, test_user_2, cut)
    build(patrick, cut)
    worried = event_of(cut, 10)
    patrick.patch(
        f"/review/items/{worried.id}",
        json={
            "opinions": [
                {"coding_id": a.id, "item_id": 10},
                {"coding_id": b.id, "item_id": 20},
                {"coding_id": b.id, "item_id": 21},
            ]
        },
    )
    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    drop_all(coder, cut)
    drop_all(patrick, cut)
    kept = {v.id for v in Vote.query.all() if v.review_item_id != worried.id}
    assert kept and len(kept) < Vote.query.count()
    close_vote(patrick, cut)

    split = patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 21}]},
    )
    assert split.status_code == 201
    assert {v.id for v in Vote.query.all()} == kept
    assert db.session.get(Item, worried.id).status is ReviewStatus.Agreed


def test_a_join_while_closed_again_takes_back_the_coders_votes_too(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0987, R-0980
    a, b = three_events(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    drop_all(coder, cut)
    worried, moved, fought = (event_of(cut, n) for n in (10, 21, 11))
    untouched = {v.id for v in Vote.query.filter_by(review_item_id=fought.id)}
    assert untouched
    close_vote(patrick, cut)

    joined = patrick.patch(
        f"/review/items/{worried.id}",
        json={
            "opinions": [
                {"coding_id": a.id, "item_id": 10},
                {"coding_id": b.id, "item_id": 20},
                {"coding_id": b.id, "item_id": 21},
            ]
        },
    )
    assert joined.get_json()["deleted"] == [moved.id]
    assert {v.id for v in Vote.query.all()} == untouched


def test_opening_again_counts_the_votes_that_remain(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0987, R-0981
    a, b = two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    drop_all(coder, cut)
    assert routes.voted(db.session.get(Cut, cut.id), coder.user)
    close_vote(patrick, cut)
    patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 20}]},
    )

    opened = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert opened.status_code == 202
    cut = db.session.get(Cut, cut.id)
    assert routes.unvoted(cut, coder.user.id)[0] == 2
    assert not routes.voted(cut, coder.user)


def test_a_refused_reopening_leaves_the_ballot_built_with_its_votes(
    patrick, coder, test_user, test_user_2, cut, flask_app
):
    # R-0987, R-0961
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    open_vote(patrick, cut)
    drop_all(patrick, cut)
    votes = Vote.query.count()
    close_vote(patrick, cut)
    coded(test_user_2, cut, {"people": [person(5, "Ann")]})

    refused = patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert refused.status_code == 400
    assert refused.get_data(as_text=True) == (
        f"The vote did not open: the coding by {adapter.initials(test_user_2)} was "
        "finished after the ballot was built, so it is not on this ballot."
    )
    cut = db.session.get(Cut, cut.id)
    assert cut.vote_opened_at is None
    assert pairing.ballot(cut) is pairing.Ballot.Built
    assert Vote.query.count() == votes
    assert Observation.query.filter_by(kind=ObservationKind.PairingCheck).count() == 1


MOVED = {
    "kind": "shift",
    "dateTime": "1994-01-01",
    "datePrecision": "year",
    "dateCertainty": "approximate",
    "anxiety": "up",
    "title": "Moved",
}


def seen_by(copies: dict, people: list[Item] = ()) -> pairing.Seen:
    """What the boxes are read against, without a database: each coder's copy
    of the diagram, and the people pairings."""
    return pairing.Seen(
        copies,
        {
            (o["coding_id"], str(o["item_id"])): item.id
            for item in people
            for o in item.opinions
        },
        {item.id: pairing.most_given(item, copies) for item in people},
    )


def drawn(item_id, kind, opinions, copies=None, people=()) -> pairing.Boxes:
    copies = copies or {o[0]: {"people": [], "pair_bonds": []} for o in opinions}
    item = Item(
        id=item_id,
        item_kind=kind,
        opinions=[{"coding_id": c, "item_id": i, "item": v} for c, i, v in opinions],
    )
    own = [item] if kind is ItemKind.Person else []
    return pairing.boxes(item, seen_by(copies, [*people, *own]))


def grouped(boxes: pairing.Boxes) -> list[list[tuple]]:
    return [
        sorted(k for k, letter in boxes.of.items() if letter == box)
        for box in boxes.versions
    ]


def test_the_shuffle_puts_each_box_where_the_page_always_has():
    # R-0996, R-0252
    vectors = {
        1: ([0, 1], [2, 0, 1], [3, 1, 0, 2]),
        234: ([0, 1], [2, 0, 1], [3, 1, 0, 2]),
        249: ([0, 1], [2, 0, 1], [3, 0, 1, 2]),
        256: ([1, 0], [1, 2, 0], [1, 2, 3, 0]),
        279: ([1, 0], [2, 0, 1], [3, 2, 0, 1]),
        1000: ([0, 1], [1, 0, 2], [2, 0, 1, 3]),
    }
    for seed, orders in vectors.items():
        assert tuple(pairing.shuffled(list(range(n)), seed) for n in (2, 3, 4)) == orders


def test_versions_that_read_the_same_share_a_box_whatever_their_words(flask_app):
    # R-0995, R-0965
    noted = {"kind": "noted", "dateTime": "1994-01-01", "datePrecision": "year"}
    boxes = drawn(
        14,
        ItemKind.Event,
        [
            (1, 10, dict(MOVED, title="Moved in")),
            (2, 20, dict(MOVED, title="Into the stepfather's house")),
            (3, 30, MOVED),
            (3, 31, dict(noted, title="Moved")),
        ],
    )
    assert sorted(grouped(boxes)) == [[(1, 10), (2, 20)], [(3, 30), (3, 31)]]
    assert boxes.same[(1, 10)] == boxes.same[(2, 20)] == boxes.same[(3, 30)]
    assert boxes.same[(3, 31)] != boxes.same[(3, 30)]
    assert boxes.left_out is None


def test_the_boxes_are_lettered_in_the_screens_order_and_the_left_out_box_last(
    flask_app,
):
    # R-0996
    copies = {c: {"people": []} for c in (1, 2, 3, 4)}
    boxes = drawn(
        279,
        ItemKind.Event,
        [
            (1, 1, dict(MOVED, anxiety="up")),
            (2, 2, dict(MOVED, anxiety="down")),
            (3, 3, dict(MOVED, anxiety="up")),
        ],
        copies,
    )
    assert list(boxes.versions) == ["A", "B"]
    assert boxes.of == {(3, 3): "A", (1, 1): "A", (2, 2): "B"}
    assert boxes.left_out == "C"


def test_a_noted_event_beside_a_shift_differs_by_its_kind_alone(flask_app):
    # R-0965, R-0967
    month = {"dateTime": "2015-09-01", "datePrecision": "month"}
    boxes = drawn(
        5,
        ItemKind.Event,
        [
            (1, 1, dict(month, kind="noted")),
            (2, 2, dict(month, kind="shift", anxiety="down", functioning="up")),
            (3, 3, dict(month, kind="shift", anxiety="up")),
        ],
    )
    assert len(boxes.versions) == 3
    entries = {e.coding_id: e for es in boxes.versions.values() for e in es}
    assert ("functioning", "no functioning recorded") in entries[3].values
    assert entries[1].values == []


def test_parents_in_either_order_and_names_that_differ_read_the_same(flask_app):
    # R-0995, R-0968
    def record(a, b, louann):
        return {
            "people": [
                {"id": 1, "name": "Wally"},
                {"id": 2, "name": louann},
                {"id": 3, "name": "Kid"},
            ],
            "pair_bonds": [{"id": 7, "person_a": a, "person_b": b}],
        }

    def parent(item_id, person_id, name):
        return Item(
            id=item_id,
            item_kind=ItemKind.Person,
            opinions=[
                {"coding_id": c, "item_id": person_id, "item": {"name": name}}
                for c in (1, 2)
            ],
        )

    kid = {"id": 3, "name": "Kid", "gender": "male", "parents": 7}
    boxes = drawn(
        5,
        ItemKind.Person,
        [(1, 3, kid), (2, 3, dict(kid, name="The boy"))],
        {1: record(1, 2, "Louann"), 2: record(2, 1, "LouAnn")},
        [parent(20, 1, "Wally"), parent(21, 2, "Louann")],
    )
    assert len(boxes.versions) == 1 and boxes.left_out is None


def test_a_gender_some_coders_left_unrecorded_is_its_own_box(flask_app):
    # R-0967, R-0995
    def emily(gender):
        return {"id": 9, "name": "Emily", "gender": gender, "parents": None}

    boxes = drawn(
        8,
        ItemKind.Person,
        [
            (1, 9, emily(None)),
            (2, 9, emily("female")),
            (3, 9, emily(None)),
            (4, 9, emily("female")),
        ],
    )
    assert sorted(grouped(boxes)) == [[(1, 9), (3, 9)], [(2, 9), (4, 9)]]


def test_a_box_is_worded_as_the_screen_shows_it(flask_app):
    # R-0996, R-0992
    copies = {
        1: {"people": [{"id": 1, "name": "Ann"}, {"id": 2, "name": "Bo"}]},
        2: {"people": []},
    }
    left = dict(
        MOVED,
        person=1,
        relationship="defined-self",
        relationshipTargets=[2],
        description="Left home",
    )
    boxes = drawn(3, ItemKind.Event, [(1, 1, left)], copies)
    assert pairing.worded(boxes.versions["A"]) == (
        "SHIFT\n1994\nAnn → Bo\nanxiety ↑\n"
        "relationship · defined self\nMoved · Left home"
    )
    assert boxes.left_out == "B"


def test_an_item_whose_versions_fill_one_box_with_none_left_out_is_agreed(
    patrick, test_user, test_user_2, cut
):
    # R-0995
    worse = dict(shift(10, 1, "worried"), title="Worse")
    bad = dict(shift(20, 5, "worried"), title="Not good")
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [worse]})
    coded(test_user_2, cut, {"people": [person(5, "Ann")], "events": [bad]})
    build(patrick, cut)

    rows = Item.query.filter_by(cut_id=cut.id).all()
    assert {i.status for i in rows} == {ReviewStatus.Agreed}
    read = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    event = next(r for r in read if r["item_kind"] == "event")
    assert [o["box"] for o in event["opinions"]] == ["A", "A"]
    assert len({o["same"] for o in event["opinions"]}) == 1
    assert event["left_out_box"] is None


def test_every_opinion_carries_its_box_and_the_item_its_left_out_box(
    patrick, test_user, test_user_2, cut
):
    # R-0996
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)

    read = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    moved = next(
        r for r in read if r["item_kind"] == "event" and len(r["opinions"]) == 1
    )
    assert moved["opinions"][0]["box"] == "A"
    assert moved["left_out_box"] == "B"
    assert "choices_description" not in moved


def test_real_dates_in_1900_are_dates_and_only_the_stand_in_days_are_none(flask_app):
    # R-0956, R-0995
    said = dict(MOVED, datePrecision="day", dateCertainty="certain")
    apart = drawn(
        3,
        ItemKind.Event,
        [
            (1, 1, dict(said, dateTime="1900-05-12")),
            (2, 2, dict(said, dateTime="1900-09-01")),
            (3, 3, dict(said, dateTime=None)),
        ],
    )
    assert len(apart.versions) == 3
    undated = drawn(
        3,
        ItemKind.Event,
        [
            (at, at, dict(said, dateTime=day))
            for at, day in enumerate(
                (None, "0001-01-01", "1900-01-01", "1970-01-01"), start=1
            )
        ],
    )
    assert len(undated.versions) == 1


def test_a_join_keeps_the_coachs_versions_the_page_never_named(
    patrick, test_user, test_user_2, cut, flask_app
):
    # R-0963, R-0254
    a, b = two_codings(test_user, test_user_2, cut)
    coach = User(username="coach@fd362.invalid", roles="subscriber")
    db.session.add(coach)
    db.session.commit()
    c = coded(
        coach,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [shift(30, 1, "worried"), shift(31, 1, "moved", "2021-06-01")],
        },
        agent={"model": "claude-test", "prompt_version": 3},
    )
    build(patrick, cut)
    worried, moved = event_of(cut, 10), event_of(cut, 21)
    shown = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    named = [
        {"coding_id": o["coding_id"], "item_id": o["item_id"]}
        for row in shown
        if row["id"] in (worried.id, moved.id)
        for o in row["opinions"]
    ]
    assert c.id not in {o["coding_id"] for o in named}

    joined = patrick.patch(f"/review/items/{worried.id}", json={"opinions": named})
    assert joined.status_code == 200
    assert joined.get_json()["deleted"] == [moved.id]
    assert {
        (o["coding_id"], o["item_id"])
        for o in db.session.get(Item, worried.id).opinions
    } == {(a.id, 10), (b.id, 20), (b.id, 21), (c.id, 30), (c.id, 31)}

    split = patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 21}]},
    )
    assert split.status_code == 201
    assert {
        (o["coding_id"], o["item_id"])
        for o in db.session.get(Item, worried.id).opinions
    } == {(a.id, 10), (b.id, 20), (c.id, 30), (c.id, 31)}


def test_a_vote_for_a_version_split_off_the_item_is_refused(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0987, R-0980
    a, b = two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    worried = event_of(cut, 10)
    close_vote(patrick, cut)
    patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 20}]},
    )
    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})

    stale = coder.put(
        f"/review/items/{worried.id}/vote",
        json={"choice": "opinion", "value": {"coding_id": b.id}},
    )
    assert stale.status_code == 400
    assert stale.get_data(as_text=True) == (
        "The ballot has changed since this page was loaded, and that option is no "
        "longer on this item. Reload the page and vote again."
    )
    own = {"choice": "opinion", "value": {"coding_id": a.id}}
    for voter in (coder, patrick):
        assert (
            voter.put(f"/review/items/{worried.id}/vote", json=own).status_code == 200
        )
    assert patrick.get(f"/review/tallies?cut_id={cut.id}").status_code == 200


def test_deciding_a_reopened_item_again_takes_off_what_the_first_decision_wrote(
    patrick, test_user, test_user_2, case, cut
):
    # R-0986, R-0341
    a = coded(
        test_user,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(10, 1, "moved")]},
    )
    b = coded(
        test_user_2,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [
                dict(shift(20, 1, "moved"), kind="noted", symptom=None),
                shift(21, 1, "moved"),
            ],
        },
    )
    open_vote(patrick, cut)
    url = f"/review/items/{event_of(cut, 10).id}"

    def keep(coding):
        return {"choice": "keep", "value": {"coding_id": coding.id}}

    patrick.patch(url, json=keep(b))
    assert len(ground_truth(case.id)["events"]) == 2

    patrick.patch(url, json={"choice": "reopen"})
    assert len(ground_truth(case.id)["events"]) == 1
    patrick.patch(url, json=keep(b))
    assert sorted(e["kind"] for e in ground_truth(case.id)["events"]) == [
        "noted",
        "shift",
    ]

    patrick.patch(url, json={"choice": "reopen"})
    patrick.patch(url, json=keep(a))
    assert [e["kind"] for e in ground_truth(case.id)["events"]] == ["shift"]
