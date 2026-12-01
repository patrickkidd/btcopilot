"""The open vote's text on the choices: opening the vote is a job that writes
it in one model call for every item on the ballot, then opens the vote. The
model and the queue are stood in for; the prompt's own eval is live."""

import json

from mock import Mock, patch

from btcopilot import extensions, llmutil, turnlog
from btcopilot.extensions import db
from btcopilot.metered import Metered
from btcopilot.models import ModelCall, Observation, ObservationKind, Purpose
from btcopilot.review import choices, pairing
from btcopilot.review.choices import Answer, Choice
from btcopilot.review.models import Cut, Item, ReviewStatus
from btcopilot.tests.review.conftest import coded, person, plain, shift
from btcopilot.tests.review.test_pairing import build, two_codings


def opened(patrick, cut):
    return patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})


def answering(answer):
    """The meter of the call, answering `answer` (or a function of the cut)
    and keeping what it was asked."""
    asked = []

    class Meter:
        def __init__(self, user_id, diagram_id, turn_id, purpose):
            self.cut_id = int(turn_id.split("-")[1])

        def structured(self, prompt, *args, **kwargs):
            asked.append(prompt)
            return (
                answer(db.session.get(Cut, self.cut_id)) if callable(answer) else answer
            )

    return Meter, asked


def disputed(cut) -> Item:
    return next(
        i
        for i in Item.query.filter_by(cut_id=cut.id).order_by(Item.id)
        if i.status is ReviewStatus.Disputed
    )


def test_opening_writes_the_text_on_every_item_then_opens_the_vote(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0992, R-0993
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)

    answer = opened(patrick, cut)
    assert answer.status_code == 202
    assert patrick.get(f"/review/cuts/{cut.id}").get_json()["ballot"] == "open"
    rows = coder.get(f"/review/items?cut_id={cut.id}").get_json()
    moved = next(r for r in rows if r["status"] == "disputed")
    assert moved["choices_description"] == "Ann worried. {A} differs, {B} differs."
    assert not {"pairing_reason", "pairing_confidence"} & set(moved)
    agreed = next(r for r in rows if r["status"] == "agreed")
    assert agreed["choices_description"] is None


def test_the_call_is_one_on_its_own_purpose_on_the_writer(
    patrick, test_user, test_user_2, cut
):
    # R-0994, R-0997
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    asked = []

    def answered(prompt, response_format, **kwargs):
        asked.append(kwargs)
        cut_row = db.session.get(Cut, cut.id)
        return llmutil.Parsed(
            plain(cut_row), llmutil.Spent(), llmutil.Served(kwargs["model"])
        )

    with (
        patch.object(choices, "Metered", Metered),
        patch("btcopilot.metered.gemini_structured_sync", answered),
    ):
        assert opened(patrick, cut).status_code == 202
    assert [(a["model"], a["effort"]) for a in asked] == [
        (choices.WRITER.model, choices.WRITER.effort)
    ]
    assert [r.purpose for r in ModelCall.query.all()] == [Purpose.Choices]


def test_the_prompt_gives_each_item_its_cited_line_and_its_boxes_by_letter(
    patrick, test_user, test_user_2, cut
):
    # R-0996, R-0992
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    meter, asked = answering(plain)

    with patch.object(choices, "Metered", meter):
        opened(patrick, cut)
    assert len(asked) == 1
    assert '"letter": "A"' in asked[0] and '"shown": "left out"' in asked[0]
    box = "SHIFT\nJun 2021\nAnn\nsymptom \u2191\nSymptom got worse \u00b7 moved"
    assert json.dumps(box, ensure_ascii=False) in asked[0]
    assert "turn 0" in asked[0]


def test_a_text_that_breaks_the_fixed_check_leaves_the_vote_shut_and_is_observed(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0992, R-0994
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    item = disputed(cut)
    meter, asked = answering(
        Answer([Choice(item.id, "Option 1 is the likely one, {A}.")])
    )

    with patch.object(choices, "Metered", meter):
        assert opened(patrick, cut).status_code == 202
    read = patrick.get(f"/review/cuts/{cut.id}").get_json()
    assert (read["ballot"], read["vote_open_failed"]) == ("built", True)
    assert db.session.get(Cut, cut.id).vote_opened_at is None
    seen = Observation.query.filter_by(kind=ObservationKind.PairingCheck).one()
    assert seen.detail["step"] == "choices"
    assert seen.detail["malformed"] == [item.id]
    assert len(asked) == 1

    assert opened(patrick, cut).status_code == 202
    read = patrick.get(f"/review/cuts/{cut.id}").get_json()
    assert (read["ballot"], read["vote_open_failed"]) == ("open", False)


def test_a_call_that_breaks_gives_the_opening_up_and_is_never_retried(
    patrick, test_user, test_user_2, cut
):
    # R-0994
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    calls = []

    def broke(cut_row):
        calls.append(1)
        raise llmutil.Billed("refused", llmutil.Served("m"), llmutil.Spent())

    meter, _ = answering(broke)
    with patch.object(choices, "Metered", meter):
        assert opened(patrick, cut).status_code == 500
    assert calls == [1]
    read = patrick.get(f"/review/cuts/{cut.id}").get_json()
    assert (read["ballot"], read["vote_open_failed"]) == ("built", True)
    assert "refused" in Observation.query.one().detail["error"]


def test_while_opening_nothing_changes_the_ballot_and_a_lost_worker_fails_once(
    patrick, test_user, test_user_2, cut
):
    # R-0994
    a, b = two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    item = disputed(cut)

    with patch.object(extensions, "celery", Mock()):
        answer = opened(patrick, cut)
    assert answer.status_code == 202
    assert answer.get_json()["ballot"] == "opening"
    assert opened(patrick, cut).status_code == 409
    assert build(patrick, cut).status_code == 409
    vote = patrick.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    assert vote.status_code == 400
    split = patrick.post(
        "/review/items",
        json={"cut_id": cut.id, "opinions": [{"coding_id": b.id, "item_id": 20}]},
    )
    assert split.status_code == 400

    turnlog.store().holds.clear()
    read = patrick.get(f"/review/cuts/{cut.id}").get_json()
    assert (read["ballot"], read["vote_open_failed"]) == ("built", True)
    patrick.get(f"/review/cuts/{cut.id}")
    seen = Observation.query.filter_by(kind=ObservationKind.PairingCheck).one()
    assert seen.detail["error"] == pairing.LOST_OPENING


def test_closing_the_vote_takes_its_texts_away(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0993
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    opened(patrick, cut)

    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": None})
    assert {i.choices_description for i in Item.query.filter_by(cut_id=cut.id)} == {
        None
    }
    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    assert all("choices_description" not in r for r in rows)


def test_a_ballot_with_nothing_disputed_opens_with_no_call(
    patrick, test_user, test_user_2, cut
):
    # R-0994, R-0995
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "a")]})
    coded(
        test_user_2, cut, {"people": [person(5, "Ann")], "events": [shift(20, 5, "a")]}
    )
    build(patrick, cut)
    meter, asked = answering(plain)

    with patch.object(choices, "Metered", meter):
        opened(patrick, cut)
    assert asked == []
    assert db.session.get(Cut, cut.id).vote_opened_at is not None


def test_the_fixed_check_holds_each_text_to_two_sentences_naming_its_letters():
    # R-0992, R-0996
    wanted = {1: ["A", "B"], 2: ["A", "B", "C"]}

    def found(*texts):
        return choices.problems(Answer([Choice(i, t) for i, t in texts]), wanted)

    good = "Ann moved. {A} is a shift in 1994, {B} is left out."
    assert found((1, good), (2, "It names Ann. {A} one, {B} two, {C} left out.")) == {}
    assert found((1, good)) == {"missing": [2]}
    assert found((1, good), (2, good), (9, good))["unknown"] == [9]
    assert found((1, good), (1, good), (2, good))["repeated"] == [1]
    for bad in (
        "{A} is a shift, {B} is left out.",
        "Ann moved. {B} is left out, {A} is a shift.",
        "Ann moved. {A} is a shift. {B} is left out.",
        "Ann moved. {A} is a shift, {B} is {left} out.",
        "Ann moved. {A} is a shift, {A} again, {B} is left out.",
    ):
        assert found(
            (1, bad), (2, "It names Ann. {A} one, {B} two, {C} left out.")
        ) == {"malformed": [1]}
