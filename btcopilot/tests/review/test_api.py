import datetime
import re

from btcopilot import diagramjson
from btcopilot.admin import setting
from btcopilot.admin.setting import SettingKey
from btcopilot.extensions import db
from btcopilot.models import (
    Author,
    Change,
    Diagram,
    Discussion,
    ModelCall,
    Purpose,
    Speaker,
    SpeakerType,
    Statement,
    TurnEvent,
)
from mock import patch

from btcopilot.review import adapter, divergence, export, ruledraft, snapshot
from btcopilot.review.adapter import initials
from btcopilot.models import User
from btcopilot.review.freeze import frozen
from btcopilot.review.models import Coding, Cut, Item, Note, ReviewStatus, Rule, RuleSource
from btcopilot.tests.conftest import Model, said
from btcopilot.tests.review.conftest import coded, person, shift
from btcopilot.tests.review.test_pairing import build, open_vote

# The real drafter, from before the autouse fixture stands it down.
DRAFT = ruledraft.draft


def test_cut_starts_after_the_previous_one(patrick, session, turns, cut):
    # R-0296
    made = patrick.post(
        "/review/cuts",
        json={"end_statement_id": turns[3].id},
    )
    assert made.status_code == 201
    assert made.get_json()["start_statement_id"] == turns[2].id


def test_first_cut_starts_at_the_first_turn(patrick, session, turns):
    # R-0296
    made = patrick.post(
        "/review/cuts",
        json={"end_statement_id": turns[1].id},
    )
    assert made.get_json()["start_statement_id"] == turns[0].id


def test_a_cut_runs_across_sittings_of_one_thread(patrick, test_user, session, turns):
    # R-0296
    later = Discussion(user_id=test_user.id, diagram_id=session.diagram_id)
    db.session.add(later)
    db.session.flush()
    line = Statement(discussion_id=later.id, text="next day", order=0)
    db.session.add(line)
    db.session.commit()

    made = patrick.post(
        "/review/cuts",
        json={"start_statement_id": turns[2].id, "end_statement_id": line.id},
    ).get_json()
    assert (made["diagram_id"], made["sitting_id"]) == (session.diagram_id, session.id)
    assert made["end_order"] == len(turns) + 1
    assert made["owner"] == (test_user.full_name().strip() or test_user.username)
    read = patrick.get(f"/review/turns?discussion_id={later.id}").get_json()
    assert [s["id"] for s in read["sittings"]] == [session.id, later.id]
    assert read["on_agenda"]["start_statement_id"] == turns[2].id


def test_an_overlapping_window_is_refused(patrick, session, turns, cut):
    # R-0296
    made = patrick.post(
        "/review/cuts",
        json={
            "start_statement_id": turns[1].id,
            "end_statement_id": turns[3].id,
        },
    )
    assert made.status_code == 400
    assert f"overlaps cut {cut.id}" in made.get_data(as_text=True)


def test_a_coder_cannot_open_the_vote(coder, cut):
    # R-0346
    """A refused role lands on the login page, which is how this app says no."""
    refused = coder.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert refused.status_code == 302
    assert db.session.get(Cut, cut.id).vote_opened_at is None


def test_coding_reuses_the_coders_record_from_the_last_cut(
    coder, test_user_2, session, turns, cut
):
    # R-0267
    first = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    later = Cut(
        diagram_id=session.diagram_id,
        start_statement_id=turns[2].id,
        end_statement_id=turns[3].id,
        user_id=test_user_2.id,
    )
    db.session.add(later)
    db.session.commit()

    second = coder.post("/review/codings", json={"cut_id": later.id}).get_json()
    assert second["diagram_id"] == first["diagram_id"]


ANN = {"id": 1, "name": "Ann", "last_name": "Lee", "gender": "female", "primary": True}
BORN = {"id": 3, "kind": "birth", "child": 1, "dateTime": "1980-05-11", "dateCertainty": "certain"}


def given_case(case, events):
    case.data = diagramjson.dumps(
        {
            "people": [ANN, {"id": 2, "name": "Bob", "gender": "male"}],
            "events": events + [shift(4, 1, "could not sleep")],
            "lastItemId": 4,
        }
    )
    db.session.commit()


def test_a_new_coding_copy_starts_with_the_subject_and_their_birth(coder, case, cut):
    # R-0940
    given_case(case, [BORN])
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    data = adapter.record_of(adapter.diagram_of(coding["diagram_id"]))
    assert data["people"] == [{"id": 1, "name": "Ann", "last_name": "Lee", "gender": "female", "primary": True}]
    assert [
        (e["kind"], e["child"], adapter.date_text(e["dateTime"]), e["dateCertainty"], e["datePrecision"])
        for e in data["events"]
    ] == [("birth", 1, "1980-05-11", "certain", "day")]
    assert data.get("pair_bonds", []) == []


def test_a_given_birth_keeps_the_precision_the_case_states(coder, case, cut):
    # R-0940
    given_case(case, [dict(BORN, dateTime="1980-05-01", datePrecision="month")])
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    data = adapter.record_of(adapter.diagram_of(coding["diagram_id"]))
    assert [e["datePrecision"] for e in data["events"]] == ["month"]


def test_a_subject_with_no_birth_starts_the_copy_with_the_person_alone(coder, case, cut):
    # R-0940
    given_case(case, [])
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    data = adapter.record_of(adapter.diagram_of(coding["diagram_id"]))
    assert [p["name"] for p in data["people"]] == ["Ann"]
    assert data.get("events", []) == []


def test_a_copy_carried_forward_gets_no_given_facts(coder, test_user_2, case, session, turns, cut):
    # R-0267, R-0940
    given_case(case, [BORN])
    earlier = coded(test_user_2, cut, {"people": [person(1, "Marcus")]}, done=True)
    later = Cut(
        diagram_id=session.diagram_id,
        start_statement_id=turns[2].id,
        end_statement_id=turns[3].id,
        user_id=test_user_2.id,
    )
    db.session.add(later)
    db.session.commit()
    coding = coder.post("/review/codings", json={"cut_id": later.id}).get_json()
    assert coding["diagram_id"] == earlier.diagram_id
    data = adapter.record_of(adapter.diagram_of(coding["diagram_id"]))
    assert ([p["name"] for p in data["people"]], data.get("events", [])) == (["Marcus"], [])


def test_done_freezes_the_coders_record(coder, cut):
    # R-0271
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    assert not frozen(coding["diagram_id"])

    coder.patch(f"/review/codings/{coding['id']}", json={"done_at": True})
    assert frozen(coding["diagram_id"])


def test_an_edit_after_submitting_is_refused_in_plain_words(coder, cut):
    # R-0271, R-0869
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    coder.patch(f"/review/codings/{coding['id']}", json={"done_at": True})
    refused = coder.post(
        f"/app/people?diagram_id={coding['diagram_id']}", json={"name": "Bo"}
    )
    assert refused.status_code == 409
    assert refused.get_data(as_text=True) == (
        "This coding is submitted, so it can no longer be changed."
    )


def test_the_coding_task_counts_new_lines_without_numbering_them(coder, cut):
    # R-0869
    detail = coder.get("/review/tasks").get_json()["task"]["detail"]
    assert re.fullmatch(r"\d+ new lines? · about \d+ min", detail)


def test_a_coder_sees_no_one_elses_coding_until_their_own_is_done(
    coder, test_user, test_user_2, cut
):
    # R-0242
    coded(test_user, cut, {"people": [person(1, "Ann")]})
    mine = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    assert len(coder.get(f"/review/codings?cut_id={cut.id}").get_json()) == 1

    coder.patch(f"/review/codings/{mine['id']}", json={"done_at": True})
    assert len(coder.get(f"/review/codings?cut_id={cut.id}").get_json()) == 2


def test_names_are_hidden_on_codings_until_ratification(coder, test_user, cut):
    # R-0272
    coded(test_user, cut, {"people": [person(1, "Ann")]})
    mine = coder.post("/review/codings", json={"cut_id": cut.id}).get_json()
    coder.patch(f"/review/codings/{mine['id']}", json={"done_at": True})

    listed = coder.get(f"/review/codings?cut_id={cut.id}").get_json()
    assert all("user_id" not in row for row in listed)


def two_codings(test_user, test_user_2, cut):
    """Both coders wrote down the same shift; only one wrote the second."""
    shared = shift(10, 1, "mother got sick")
    a = coded(
        test_user,
        cut,
        {"people": [person(1, "Ann")], "events": [shared]},
    )
    b = coded(
        test_user_2,
        cut,
        {
            "people": [person(1, "Ann")],
            "events": [dict(shared, id=20), shift(21, 1, "father left", "2021-06-01")],
        },
    )
    return a, b


def decide_everything(patrick, cut):
    """Every open item given a choice, which is what the ratify button waits
    for."""
    for item in list(cut.items):
        if item.status is not ReviewStatus.Disputed:
            continue
        patrick.patch(
            f"/review/items/{item.id}",
            json={
                "choice": "keep",
                "value": {"coding_id": item.opinions[0]["coding_id"]},
            },
        )


def disputed_event(cut) -> Item:
    """What a ballot screen is about: one disputed event of the cut."""
    return next(
        i
        for i in Item.query.filter_by(cut_id=cut.id, item_kind="event").all()
        if i.status is ReviewStatus.Disputed
    )


def test_snapshot_marks_the_shared_event_agreed_and_the_lone_one_disputed(
    patrick, test_user, test_user_2, cut
):
    # R-0242, R-0250
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)

    events = Item.query.filter_by(cut_id=cut.id, item_kind="event").all()
    statuses = sorted(i.status for i in events)
    assert statuses == [ReviewStatus.Agreed, ReviewStatus.Disputed]
    assert len(next(i for i in events if i.status is ReviewStatus.Agreed).opinions) == 2


def test_agreement_lands_on_the_cut(patrick, test_user, test_user_2, cut):
    # R-0242
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)

    agreement = db.session.get(Cut, cut.id).agreement["first_pass"]
    assert agreement["codings"] == 2
    assert agreement["by_status"]["disputed"] >= 1


def test_one_vote_per_coder_per_item(patrick, coder, test_user, test_user_2, cut):
    # R-0341
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = disputed_event(cut)

    coder.put(f"/review/items/{item.id}/vote", json={"choice": "opinion"})
    coder.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    votes = coder.get(f"/review/votes?cut_id={cut.id}").get_json()
    assert len(votes) == 1
    assert votes[0]["choice"] == "drop"


def test_a_vote_written_as_ones_own_opinion_is_refused(
    patrick, coder, test_user, test_user_2, cut
):
    # R-1004
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = disputed_event(cut)

    refused = coder.put(
        f"/review/items/{item.id}/vote",
        json={"choice": "change", "value": {"kind": "shift"}},
    )
    assert refused.status_code == 400
    assert coder.get(f"/review/votes?cut_id={cut.id}").get_json() == []


def test_a_coder_reads_only_their_own_votes(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0252
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = disputed_event(cut)
    patrick.put(
        f"/review/items/{item.id}/vote",
        json={
            "choice": "opinion",
            "value": {"coding_id": item.opinions[0]["coding_id"]},
        },
    )

    assert coder.get(f"/review/votes?cut_id={cut.id}").get_json() == []
    tallies = patrick.get(f"/review/tallies?cut_id={cut.id}").get_json()
    counted = next(t for t in tallies if t["review_item_id"] == item.id)
    assert counted["counts"]["opinion"] == 1


def test_decision_writes_a_change_on_the_case_record(
    patrick, test_user, test_user_2, case, cut
):
    # R-0275, R-0262
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id, item_kind="event").all()
        if i.status is ReviewStatus.Agreed
    )

    decided = patrick.patch(
        f"/review/items/{item.id}",
        json={"choice": "keep", "value": {"coding_id": item.opinions[0]["coding_id"]}},
    )
    assert decided.status_code == 200

    row = db.session.get(Item, item.id)
    assert row.status is ReviewStatus.Decided
    assert row.item_id is not None
    change = db.session.get(Change, row.decision_change_id)
    assert change.author is Author.Review
    assert change.diagram_id == db.session.get(Diagram, case.id).ground_truth_diagram_id


def test_ratifying_writes_the_ground_truth_export(
    patrick, flask_app, test_user, test_user_2, cut
):
    # R-0293
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    agreed = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id, item_kind="event").all()
        if i.status is ReviewStatus.Agreed
    )
    patrick.patch(
        f"/review/items/{agreed.id}",
        json={
            "choice": "keep",
            "value": {"coding_id": agreed.opinions[0]["coding_id"]},
        },
    )
    decide_everything(patrick, db.session.get(Cut, cut.id))
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})

    written = export.path_for(db.session.get(Cut, cut.id))
    assert written.exists()
    cases = export.cases(db.session.get(Cut, cut.id))
    assert cases[0]["gt_extraction"]["events"]


def test_ratifying_asks_the_coach_for_a_first_draft_of_the_rules(
    patrick, no_coach, test_user, test_user_2, cut
):
    # R-0313
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    decide_everything(patrick, db.session.get(Cut, cut.id))
    patrick.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert no_coach.called


def test_the_coachs_draft_lands_as_ai_rules(patrick, test_user, test_user_2, cut):
    # R-0259
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = Item.query.filter_by(cut_id=cut.id, item_kind="event").first()
    item.status = ReviewStatus.Decided
    db.session.commit()

    with patch.object(
        ruledraft, "draft", return_value={1: "Date a shift by its start"}
    ):
        ruledraft.draft_for(db.session.get(Cut, cut.id), patrick.user.id)
    db.session.commit()
    drafted = Rule.query.filter_by(drafted_by=RuleSource.Ai).all()
    assert [r.text for r in drafted] == ["Date a shift by its start"]


def test_the_rule_draft_is_charged_to_the_admin_who_ratified(
    patrick, test_user, test_user_2, cut
):
    # R-0259, R-0388
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = Item.query.filter_by(cut_id=cut.id, item_kind="event").first()
    item.status = ReviewStatus.Decided
    db.session.commit()

    with (
        patch.object(ruledraft, "draft", DRAFT),
        patch.object(adapter, "coach_model", return_value=Model(said("[1] A rule"))),
    ):
        ruledraft.draft_for(db.session.get(Cut, cut.id), patrick.user.id)
    rows = ModelCall.query.filter_by(purpose=Purpose.Ratify).all()
    assert [(r.user_id, r.diagram_id, r.turn_id) for r in rows] == [
        (patrick.user.id, None, f"ratify:{cut.id}")
    ]


def test_the_divergence_reasons_are_charged_to_the_admin_who_ratified(patrick, cut):
    # R-0254, R-0388
    found = [{"label": "a move", "room": "1971", "coach": "1972", "reason": None}]
    with patch.object(adapter, "coach_model", return_value=Model(said("[1] Misheard"))):
        divergence.reasons(found, cut, patrick.user.id)
    assert found[0]["reason"] == "Misheard"
    rows = ModelCall.query.filter_by(purpose=Purpose.Ratify).all()
    assert [(r.user_id, r.diagram_id) for r in rows] == [(patrick.user.id, None)]


def test_patrick_flags_a_rule_and_the_same_tap_takes_the_flag_off(patrick):
    # R-0346
    made = patrick.post("/review/rules", json={"text": "Date a shift by when it began"})
    rule_id = made.get_json()["id"]

    on = patrick.patch(
        f"/review/rules/{rule_id}", json={"flag": True, "reason": "unclear"}
    )
    assert on.get_json()["flagged"] is True
    assert db.session.get(Rule, rule_id).open_flags()

    off = patrick.patch(f"/review/rules/{rule_id}", json={"flag": False})
    assert off.get_json()["flagged"] is False
    assert not db.session.get(Rule, rule_id).open_flags()


def test_a_coder_reads_the_rules_but_cannot_flag_one(patrick, coder):
    # R-0346
    rule_id = patrick.post("/review/rules", json={"text": "A rule"}).get_json()["id"]

    assert coder.get("/review/rules").status_code == 200
    refused = coder.patch(f"/review/rules/{rule_id}", json={"flag": True})
    assert refused.status_code in (302, 403)
    assert not db.session.get(Rule, rule_id).open_flags()


def test_only_patrick_runs_the_agenda(patrick, coder, session, turns, cut):
    # R-0346
    put = coder.post(
        "/review/cuts",
        json={"end_statement_id": turns[3].id},
    )
    assert put.status_code in (302, 403)

    moved = coder.patch(f"/review/cuts/{cut.id}", json={"meeting_date": "2026-11-05"})
    assert moved.status_code in (302, 403)

    opened = coder.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert opened.status_code in (302, 403)

    ratified = coder.patch(f"/review/cuts/{cut.id}", json={"ratified_at": True})
    assert ratified.status_code in (302, 403)

    nudged = coder.post("/review/nudges", json={"cut_id": cut.id})
    assert nudged.status_code in (302, 403)

    taken = coder.delete(f"/review/cuts/{cut.id}")
    assert taken.status_code in (302, 403)
    assert db.session.get(Cut, cut.id) is not None


def test_only_patrick_decides_an_item(patrick, coder, test_user, test_user_2, cut):
    # R-0346
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = Item.query.filter_by(cut_id=cut.id).first()

    refused = coder.patch(f"/review/items/{item.id}", json={"choice": "unresolved"})
    assert refused.status_code in (302, 403)


def test_the_agenda_gathers_what_the_meeting_must_take_up(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0312
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    item = Item.query.filter_by(cut_id=cut.id).first()
    patrick.patch(f"/review/items/{item.id}", json={"choice": "unresolved"})
    rule = coder.post("/review/rules", json={"text": "A rule to look at"}).get_json()
    patrick.patch(f"/review/rules/{rule['id']}", json={"flag": True})
    agenda = patrick.get("/review/agenda").get_json()
    assert [r["id"] for r in agenda["flagged_rules"]] == [rule["id"]]
    assert "unresolved_items" not in agenda
    assert "unfinished_codings" not in agenda


def test_the_coachs_replay_is_a_coding_with_its_model(patrick, test_user, cut):
    # R-0242
    coding = Coding(
        cut_id=cut.id,
        user_id=test_user.id,
        diagram_id=test_user.free_diagram_id,
        agent={"model": "claude-sonnet-5", "prompt_version": "7"},
        done_at=datetime.datetime.utcnow(),
    )
    db.session.add(coding)
    db.session.commit()

    assert snapshot.done_codings(db.session.get(Cut, cut.id)) == [coding]
    assert coding.agent["model"] == "claude-sonnet-5"


def test_the_agenda_says_what_each_coder_is_doing(patrick, coder, cut, test_user_2):
    # R-0258
    """Patrick has not started; the other coder has a coding under way."""
    coder.post("/review/codings", json={"cut_id": cut.id})
    rows = patrick.get("/review/coders").get_json()
    by_id = {row["user_id"]: row for row in rows}
    assert by_id[patrick.user.id]["state"] == "not started"
    assert by_id[test_user_2.id]["state"] == "coding"
    assert by_id[patrick.user.id]["name"] == "you"


def test_a_coder_who_pressed_done_reads_as_done(patrick, test_user_2, cut):
    # R-0258
    coded(test_user_2, cut, {})
    rows = patrick.get("/review/coders").get_json()
    assert {r["user_id"]: r["state"] for r in rows}[test_user_2.id] == "done"
    assert not any(row["closed_out"] for row in rows)


def test_the_meeting_page_reads_who_submitted_each_cut_apart(
    patrick, test_user_2, session, turns, cut
):
    # R-0258
    later = patrick.post(
        "/review/cuts",
        json={"end_statement_id": turns[3].id},
    ).get_json()
    coded(test_user_2, cut, {})
    one = patrick.get(f"/review/coders?cut_id={cut.id}").get_json()
    assert {r["user_id"]: r["state"] for r in one}[test_user_2.id] == "done"
    other = patrick.get(f"/review/coders?cut_id={later['id']}").get_json()
    assert "done" not in {r["state"] for r in other}


def test_the_coach_is_not_one_of_the_coders_the_agenda_waits_on(
    patrick, test_user_2, cut
):
    # R-0311
    coded(test_user_2, cut, {}, agent={"model": "claude-sonnet-5"})
    rows = patrick.get("/review/coders").get_json()
    assert test_user_2.id not in [row["user_id"] for row in rows]


def test_taking_a_conversation_off_the_agenda(patrick, cut):
    # R-0346, R-0870
    kept = patrick.delete(f"/review/cuts/{cut.id}")
    assert kept.status_code == 400
    assert kept.get_data(as_text=True) == (
        "This cut has a meeting date, so it cannot be deleted. Clear the date first."
    )
    assert db.session.get(Cut, cut.id) is not None

    patrick.patch(f"/review/cuts/{cut.id}", json={"meeting_date": None})
    gone = patrick.delete(f"/review/cuts/{cut.id}")
    assert gone.status_code == 200
    assert db.session.get(Cut, cut.id) is None


def test_a_cut_cannot_be_placed_before_the_last_ratified_one(
    patrick, session, turns, cut
):
    # R-0296
    cut.ratified_at = datetime.datetime.utcnow()
    db.session.commit()
    refused = patrick.post(
        "/review/cuts",
        json={"end_statement_id": turns[0].id},
    )
    assert refused.status_code == 400
    assert "already ratified" in refused.get_data(as_text=True)


def test_a_nudge_reaches_everyone_not_done(patrick, coder, test_user_2, cut):
    # R-0463
    coder.post("/review/codings", json={"cut_id": cut.id})
    with patch("btcopilot.review.routes.nudges.send_nudge") as sent:
        made = patrick.post("/review/nudges", json={})
    assert made.status_code == 201
    assert made.get_json()["nudged"] == [patrick.user.id, test_user_2.id]
    assert sent.call_count == 2
    assert db.session.get(Cut, cut.id).nudged_at is not None


def test_the_turns_of_a_session_carry_the_ratified_line(patrick, session, turns, cut):
    # R-0271
    cut.ratified_at = datetime.datetime.utcnow()
    db.session.commit()
    read = patrick.get(f"/review/turns?discussion_id={session.id}").get_json()
    assert len(read["turns"]) == len(turns)
    assert read["agreed"]["statement_id"] == turns[1].id
    assert read["on_agenda"] is None


def test_a_coder_cannot_read_a_session_whole(coder, session):
    # R-0080
    refused = coder.get(f"/review/turns?discussion_id={session.id}")
    assert refused.status_code == 302


def wrote_from(
    coding, item_id: int, statement_id: int, user_id: int, kind: str = "event"
):
    """The coder's record stamped with the turn one item was written from."""
    db.session.add(
        Change(
            diagram_id=coding.diagram_id,
            statement_id=statement_id,
            turn_id=f"turn-{statement_id}",
            user_id=user_id,
            author=Author.Review,
            deltas=[
                {
                    "item_kind": kind,
                    "item_id": str(item_id),
                    "field": "description",
                    "after": "said so",
                }
            ],
        )
    )
    db.session.commit()


def test_the_ballot_carries_the_turn_and_the_person_of_each_opinion(
    patrick, test_user, test_user_2, cut, turns
):
    # R-0337
    first, _ = two_codings(test_user, test_user_2, cut)
    wrote_from(first, 10, turns[1].id, test_user.id)
    open_vote(patrick, cut)

    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    agreed = next(
        r for r in rows if r["item_kind"] == "event" and r["status"] == "agreed"
    )
    assert agreed["coders"] == 2
    assert agreed["not_coded"] == 0
    assert agreed["opinions"][0]["person_name"] == "Ann"
    assert agreed["opinions"][0]["statement_id"] == turns[1].id
    assert agreed["line"]["text"] == "turn 1"
    assert [one["name"] for one in agreed["people"]] == ["Ann"]


def test_each_version_of_a_person_carries_the_line_its_coder_wrote_it_from(
    patrick, test_user, test_user_2, cut, turns
):
    # R-0337, R-0326
    first, second = two_codings(test_user, test_user_2, cut)
    wrote_from(first, 1, turns[0].id, test_user.id, kind="person")
    wrote_from(second, 1, turns[1].id, test_user_2.id, kind="person")
    open_vote(patrick, cut)

    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    ann = next(r for r in rows if r["item_kind"] == "person")
    assert [one["line"]["text"] for one in ann["opinions"]] == ["turn 0", "turn 1"]


def test_each_line_carries_its_number_among_the_cuts_own_lines_though_statement_ids_skip(
    patrick, test_user, test_user_2, cut, session, turns
):
    # R-0974
    elsewhere = Diagram(user_id=test_user.id, name="Case B", data=diagramjson.dumps({}))
    db.session.add(elsewhere)
    db.session.commit()
    aside = Discussion(user_id=test_user.id, diagram_id=elsewhere.id)
    db.session.add(aside)
    db.session.commit()
    for order in range(5):
        db.session.add(Statement(discussion_id=aside.id, text="aside", order=order))
        db.session.commit()
    last = Statement(
        discussion_id=session.id,
        speaker_id=turns[0].speaker_id,
        text="turn 4",
        order=4,
    )
    db.session.add(last)
    db.session.commit()
    cut.end_statement_id = last.id
    db.session.commit()
    first, second = two_codings(test_user, test_user_2, cut)
    wrote_from(first, 10, turns[3].id, test_user.id)
    wrote_from(second, 20, last.id, test_user_2.id)
    open_vote(patrick, cut)

    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    shared = next(r for r in rows if r["item_kind"] == "event" and len(r["opinions"]) == 2)
    assert last.id - turns[3].id > 1
    assert sorted(one["line"]["number"] for one in shared["opinions"]) == [4, 5]
    assert {r["lines"] for r in rows} == {5}


def test_an_item_one_coder_left_out_says_how_many_left_it_out(
    patrick, test_user, test_user_2, cut
):
    # R-0315
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)

    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    lone = next(
        r for r in rows if r["item_kind"] == "event" and r["status"] == "disputed"
    )
    assert lone["not_coded"] == 1


def test_no_name_reaches_the_ballot(patrick, test_user, test_user_2, cut):
    # R-0272, R-0252
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)

    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    assert all("user_id" not in row for row in rows)
    assert all("user_id" not in opinion for row in rows for opinion in row["opinions"])


def test_the_coachs_own_reading_is_not_on_the_ballot(
    patrick, test_user, test_user_2, cut
):
    # R-0254
    two_codings(test_user, test_user_2, cut)
    robot = User(username="coach@example.com", roles="subscriber")
    db.session.add(robot)
    db.session.commit()
    coach = coded(robot, cut, {"people": [person(1, "Ann")], "events": []})
    coach.agent = {"model": "a model", "prompt_version": 1}
    db.session.commit()
    open_vote(patrick, cut)

    rows = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    shared = next(
        r for r in rows if r["item_kind"] == "event" and len(r["opinions"]) > 1
    )
    assert shared["coders"] == 2
    assert len(shared["opinions"]) == 2
    assert shared["not_coded"] == 0


def test_an_agreed_item_cannot_be_voted_on(patrick, test_user, test_user_2, cut):
    # R-0257
    two_codings(test_user, test_user_2, cut)
    open_vote(patrick, cut)
    agreed = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id, item_kind="event").all()
        if i.status is ReviewStatus.Agreed
    )

    refused = patrick.put(f"/review/items/{agreed.id}/vote", json={"choice": "opinion"})
    assert refused.status_code == 400
    assert "not on the ballot" in refused.get_data(as_text=True)


def test_a_disputed_person_can_be_voted_on(patrick, test_user, test_user_2, cut):
    # R-0323, R-0326
    """People and bonds are on the ballot, read before the events, because an
    event about somebody nobody has agreed on yet cannot be settled (R-0326)."""
    coded(test_user, cut, {"people": [person(1, "Ann")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann"), person(2, "Lee")]})
    open_vote(patrick, cut)
    disputed = next(
        i
        for i in Item.query.filter_by(cut_id=cut.id, item_kind="person").all()
        if i.status is ReviewStatus.Disputed
    )

    cast = patrick.put(f"/review/items/{disputed.id}/vote", json={"choice": "drop"})
    assert cast.status_code == 200


def test_the_vote_task_goes_when_every_disputed_event_has_a_vote(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0265
    two_codings(test_user, test_user_2, cut)
    coder.post("/review/codings", json={"cut_id": cut.id})
    mine = Coding.query.filter_by(cut_id=cut.id, user_id=coder.user.id).first()
    mine.done_at = datetime.datetime.utcnow()
    db.session.commit()
    open_vote(patrick, cut)

    card = coder.get("/review/tasks").get_json()["task"]
    assert card["kind"] == "vote"
    assert card["ready"]

    for item in Item.query.filter_by(cut_id=cut.id, item_kind="event").all():
        if item.status is ReviewStatus.Disputed:
            coder.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    assert coder.get("/review/tasks").get_json()["task"] is None


def test_the_coders_own_vote_is_said_in_plain_words_until_it_is_in(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0965
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [shift(10, 1, "mother got sick")]})
    coded(
        test_user_2,
        cut,
        {"people": [person(1, "Ann")], "events": [shift(21, 1, "father left", "2021-06-01")]},
    )
    coder.post("/review/codings", json={"cut_id": cut.id})
    mine = Coding.query.filter_by(cut_id=cut.id, user_id=coder.user.id).first()
    mine.done_at = datetime.datetime.utcnow()
    db.session.commit()
    open_vote(patrick, cut)
    disputed = [
        item
        for item in Item.query.filter_by(cut_id=cut.id).all()
        if item.status is ReviewStatus.Disputed
    ]
    coder.put(f"/review/items/{disputed[0].id}/vote", json={"choice": "drop"})

    card = coder.get("/review/tasks").get_json()["task"]
    left = len(disputed) - 1
    assert card["detail"].startswith(f"{left} of {len(disputed)} pairings still open")

    for item in disputed[1:]:
        coder.put(f"/review/items/{item.id}/vote", json={"choice": "drop"})
    found = coder.get("/review/tasks").get_json()
    assert found["task"] is None
    assert "your vote is in" in found["done"][0]["detail"]


def test_only_an_auditor_reaches_the_coding_work(subscriber, cut):
    # R-0311
    """A professional licence or a plain subscription is not a coding role
    (R-0311)."""
    refused = subscriber.get("/review/tasks")
    assert refused.status_code == 302


def test_an_auditor_reaches_the_coding_work(coder, cut):
    # R-0311
    assert coder.get("/review/tasks").status_code == 200


def test_a_coder_without_a_name_is_still_shown_as_initials(flask_app):
    # R-0342
    named = User(username="s.a@example.com", first_name="Sam", last_name="Ang")
    assert initials(named) == "S.A."
    assert initials(User(username="ballot1@fd362-fixture.invalid")) == "B1."
    assert initials(User(username="ballot3@fd362-fixture.invalid")) == "B3."
    assert initials(User(username="patrickkidd+beta@gmail.com")) == "P.B."


def ended(turn_id: str, session, end: str) -> None:
    """A turn that made one tool call and then ended as `end` says."""
    for seq, kind in enumerate(("tool_call", end), start=1):
        db.session.add(
            TurnEvent(
                turn_id=turn_id,
                discussion_id=session.id,
                seq=seq,
                kind=kind,
                payload={"type": kind, "name": "add_person", "args": {}},
            )
        )


def test_words_whose_turn_failed_and_were_sent_again_are_listed_as_stored(
    coder, session, turns, cut
):
    # R-0978
    turns[0].text, turns[0].turn_id = "Add my father", "first"
    turns[1].text, turns[1].turn_id = "Add my father", "again"
    ended("first", session, "failed")
    db.session.commit()
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).json
    thread = coder.get(f"/review/codings/{coding['id']}/thread").json
    assert [turn["id"] for turn in thread["turns"]] == [turns[0].id, turns[1].id]


def test_two_coders_of_one_cut_see_the_same_lines_in_the_same_order(
    patrick, coder, session, turns, cut
):
    # R-0978
    turns[1].text, turns[1].turn_id = "Add my father", "first"
    turns[2].text, turns[2].turn_id = "Add my father", "again"
    ended("first", session, "failed")
    cut.end_statement_id = turns[3].id
    db.session.commit()
    mine = coder.post("/review/codings", json={"cut_id": cut.id}).json
    db.session.add(
        Note(
            coding_id=mine["id"],
            statement_id=turns[1].id,
            text="A father",
            turn_id="scribe-1",
        )
    )
    db.session.commit()
    theirs = patrick.post("/review/codings", json={"cut_id": cut.id}).json
    seen = [
        [
            (t["id"], t["order"], t["text"])
            for t in client.get(f"/review/codings/{c['id']}/thread").json["turns"]
        ]
        for client, c in ((coder, mine), (patrick, theirs))
    ]
    assert seen[0] == seen[1]
    assert [one[0] for one in seen[0]] == [t.id for t in turns]


def test_words_the_coach_answered_and_were_sent_again_are_listed_twice(
    coder, session, turns, cut
):
    # R-0978
    coach = Speaker(discussion_id=session.id, name="Coach", type=SpeakerType.Expert)
    db.session.add(coach)
    db.session.flush()
    turns[0].text, turns[0].turn_id = "Add my father", "first"
    turns[1].text, turns[1].turn_id, turns[1].speaker_id = "Done.", "first", coach.id
    turns[2].text, turns[2].turn_id = "Add my father", "again"
    cut.end_statement_id = turns[2].id
    ended("first", session, "done")
    db.session.commit()
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).json
    thread = coder.get(f"/review/codings/{coding['id']}/thread").json
    assert [turn["id"] for turn in thread["turns"]] == [t.id for t in turns[:3]]


def test_words_sent_again_stay_where_the_coder_already_wrote_from_them(
    coder, session, turns, cut
):
    # R-0978, R-0270
    turns[0].text, turns[0].turn_id = "Add my father", "first"
    turns[1].text, turns[1].turn_id = "Add my father", "again"
    ended("first", session, "failed")
    db.session.commit()
    coding = coder.post("/review/codings", json={"cut_id": cut.id}).json
    db.session.add(
        Note(
            coding_id=coding["id"],
            statement_id=turns[0].id,
            text="A father",
            turn_id="scribe-1",
        )
    )
    db.session.commit()
    thread = coder.get(f"/review/codings/{coding['id']}/thread").json
    assert [turn["id"] for turn in thread["turns"]] == [turns[0].id, turns[1].id]
    assert [s["text"] for s in thread["turns"][0]["said"]] == ["A father"]


def test_words_sent_again_stay_when_the_last_agreed_line_is_on_them(
    test_user, coder, session, turns, cut
):
    # R-0978, R-0267
    turns[1].text, turns[1].turn_id = "Add my father", "first"
    turns[2].text, turns[2].turn_id = "Add my father", "again"
    ended("first", session, "failed")
    cut.ratified_at = datetime.datetime(2026, 10, 1)
    later = Cut(
        diagram_id=session.diagram_id,
        start_statement_id=turns[2].id,
        end_statement_id=turns[3].id,
        user_id=test_user.id,
        meeting_date=datetime.date(2026, 10, 8),
    )
    db.session.add(later)
    db.session.commit()
    coding = coder.post("/review/codings", json={"cut_id": later.id}).json
    thread = coder.get(f"/review/codings/{coding['id']}/thread").json
    assert [turn["id"] for turn in thread["turns"]] == [t.id for t in turns]
    assert thread["agreed"]["order"] == 2


def test_the_conversation_behind_the_i_is_only_what_the_person_and_the_coach_said(
    patrick, coder, test_user, test_user_2, cut, session, turns
):
    # R-0977, R-0975
    first, second = two_codings(test_user, test_user_2, cut)
    wrote_from(first, 10, turns[1].id, test_user.id)
    coach = Speaker(discussion_id=session.id, name="Coach", type=SpeakerType.Expert)
    db.session.add(coach)
    db.session.flush()
    turns[1].speaker_id = coach.id
    for coding in (first, second):
        db.session.add(
            Note(
                coding_id=coding.id,
                statement_id=turns[0].id,
                text="Ann's mother got sick, scribe please add",
                turn_id=f"scribe-{coding.id}",
            )
        )
    db.session.commit()
    open_vote(patrick, cut)

    lines = coder.get(f"/review/cuts/{cut.id}/lines").get_json()
    assert lines["count"] == 2
    assert lines["lines"] == [
        {"id": turns[0].id, "number": 1, "who": "Client", "client": True, "recorded": False, "text": "turn 0"},
        {"id": turns[1].id, "number": 2, "who": "Coach", "client": False, "recorded": False, "text": "turn 1"},
    ]
    assert "scribe" not in str(lines)


def test_the_conversation_behind_the_i_is_patricks_before_the_vote_and_a_coders_after_it(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0977, R-0963, R-0242
    two_codings(test_user, test_user_2, cut)
    build(patrick, cut)
    assert patrick.get(f"/review/cuts/{cut.id}/lines").status_code == 200
    assert coder.get(f"/review/cuts/{cut.id}/lines").status_code == 302
    patrick.patch(f"/review/cuts/{cut.id}", json={"vote_opened_at": True})
    assert coder.get(f"/review/cuts/{cut.id}/lines").status_code == 200


def test_the_conversation_behind_the_i_is_refused_to_anyone_not_a_coder(
    patrick, subscriber, test_user, cut
):
    # R-0977, R-0311
    coded(test_user, cut, {"people": [person(1, "Ann")]})
    open_vote(patrick, cut)
    assert subscriber.get(f"/review/cuts/{cut.id}/lines").status_code == 302


def test_the_conversation_behind_the_i_is_refused_to_a_coder_not_yet_done(
    patrick, coder, test_user, test_user_2, cut
):
    # R-0977, R-0242
    coded(test_user, cut, {"people": [person(1, "Ann")]})
    coded(test_user_2, cut, {"people": [person(1, "Ann")]}, done=False)
    open_vote(patrick, cut)
    assert coder.get(f"/review/cuts/{cut.id}/lines").status_code == 302


def test_the_conversation_behind_the_i_keeps_a_failed_first_copy_and_its_resent_twin(
    patrick, test_user, test_user_2, session, turns, cut
):
    # R-0977, R-0978
    turns[0].text, turns[0].turn_id = "Add my father", "first"
    turns[1].text, turns[1].turn_id = "Add my father", "again"
    ended("first", session, "failed")
    db.session.commit()
    first, _ = two_codings(test_user, test_user_2, cut)
    wrote_from(first, 10, turns[0].id, test_user.id)
    open_vote(patrick, cut)

    lines = patrick.get(f"/review/cuts/{cut.id}/lines").get_json()
    assert [(one["id"], one["number"]) for one in lines["lines"]] == [
        (turns[0].id, 1),
        (turns[1].id, 2),
    ]
    assert lines["count"] == 2


def test_every_line_the_ballot_points_at_is_in_the_conversation_behind_the_i(
    patrick, test_user, test_user_2, session, turns, cut
):
    # R-0977
    turns[0].text, turns[0].turn_id = "Add my father", "first"
    turns[1].text, turns[1].turn_id = "Add my father", "again"
    ended("first", session, "failed")
    db.session.commit()
    first, second = two_codings(test_user, test_user_2, cut)
    wrote_from(first, 10, turns[0].id, test_user.id)
    wrote_from(second, 21, turns[1].id, test_user_2.id)
    open_vote(patrick, cut)

    items = patrick.get(f"/review/items?cut_id={cut.id}").get_json()
    lines = patrick.get(f"/review/cuts/{cut.id}/lines").get_json()
    pointed = {
        (one["line"]["statement_id"], one["line"]["number"])
        for item in items
        for one in [item, *item["opinions"]]
        if one.get("line")
    }
    assert pointed
    assert pointed <= {(one["id"], one["number"]) for one in lines["lines"]}
    assert {item["lines"] for item in items} == {lines["count"]}
