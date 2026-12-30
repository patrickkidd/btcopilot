import datetime
import json
import logging

from btcopilot import diagramjson
from btcopilot.admin import admin
from btcopilot.extensions import db
from btcopilot.models import Change, Diagram
from btcopilot.review.models import Coding, Cut, Item, Note, ReviewStatus, Vote, VoteChoice
from btcopilot.schema import ItemKind
from btcopilot.tests.review.conftest import coded, person, shift
from btcopilot.tests.review.test_pairing import build


def invoke(flask_app, *args):
    return flask_app.test_cli_runner().invoke(admin, list(args))


def noted(coding: Coding) -> Note:
    note = Note(coding_id=coding.id, statement_id=1, text="Mom died", turn_id="t1")
    db.session.add(note)
    db.session.commit()
    return note


def test_reset_hides_the_copy_and_deletes_the_notes_and_coding_and_nothing_else(
    flask_app, test_user, test_user_2, cut, caplog
):
    # R-0938
    draft = coded(test_user_2, cut, {}, done=False)
    noted(draft)
    other = coded(test_user, cut, {}, done=False)
    noted(other)
    draft_id, copy_id, other_id = draft.id, draft.diagram_id, other.id
    with caplog.at_level(logging.INFO, logger="btcopilot.admin.review"):
        result = invoke(
            flask_app,
            "run", "--", "review", "codings", "reset", test_user_2.username, str(cut.id), "--yes",
        )
    assert result.exit_code == 0, result.output
    assert [(r["change"], r["value"], r["done"]) for r in json.loads(result.output)] == [
        ("diagram hidden", copy_id, True),
        ("notes deleted", 1, True),
        ("coding deleted", draft_id, True),
    ]
    db.session.expire_all()
    assert db.session.get(Diagram, copy_id).deleted_at is not None
    assert db.session.get(Coding, draft_id) is None
    assert Note.query.filter_by(coding_id=draft_id).count() == 0
    assert db.session.get(Coding, other_id) is not None
    assert Note.query.filter_by(coding_id=other_id).count() == 1
    assert db.session.get(Diagram, other.diagram_id).deleted_at is None
    assert db.session.get(Diagram, cut.diagram_id).deleted_at is None
    assert db.session.get(Cut, cut.id) is not None
    assert f"diagram {copy_id} hidden, 1 notes deleted" in caplog.text
    assert test_user_2.username in caplog.text


def test_a_submitted_coding_is_refused_and_nothing_changes(flask_app, test_user_2, cut):
    # R-0938
    done = coded(test_user_2, cut, {}, done=True)
    noted(done)
    result = invoke(
        flask_app, "review", "codings", "reset", test_user_2.username, str(cut.id), "--yes"
    )
    assert result.exit_code == 1
    assert "this coding was submitted; not reset" in result.output
    assert db.session.get(Coding, done.id) is not None
    assert Note.query.filter_by(coding_id=done.id).count() == 1
    assert db.session.get(Diagram, done.diagram_id).deleted_at is None


def test_a_copy_shared_with_another_cut_is_refused(flask_app, test_user, test_user_2, cut):
    # R-0938
    draft = coded(test_user_2, cut, {}, done=False)
    later = Cut(
        diagram_id=cut.diagram_id,
        start_statement_id=cut.end_statement_id,
        end_statement_id=cut.end_statement_id,
        user_id=test_user.id,
        meeting_date=datetime.date(2026, 10, 8),
    )
    db.session.add(later)
    db.session.flush()
    db.session.add(Coding(cut_id=later.id, user_id=test_user_2.id, diagram_id=draft.diagram_id))
    db.session.commit()
    result = invoke(
        flask_app, "review", "codings", "reset", test_user_2.username, str(cut.id), "--yes"
    )
    assert result.exit_code == 1
    assert f"this coder's coding copy is also their coding of cut {later.id}; not reset" in result.output
    assert db.session.get(Coding, draft.id) is not None
    assert db.session.get(Diagram, draft.diagram_id).deleted_at is None


def test_without_yes_the_preview_prints_and_nothing_changes(flask_app, test_user_2, cut):
    # R-0938
    draft = coded(test_user_2, cut, {}, done=False)
    noted(draft)
    result = invoke(
        flask_app, "review", "codings", "reset", test_user_2.username, str(cut.id), "--json"
    )
    assert result.exit_code == 0, result.output
    assert [r["done"] for r in json.loads(result.output)] == [False, False, False]
    guarded = invoke(
        flask_app, "run", "--", "review", "codings", "reset", test_user_2.username, str(cut.id)
    )
    assert guarded.exit_code == 3
    assert guarded.output.startswith("preview: flask admin review codings reset")
    db.session.expire_all()
    assert db.session.get(Coding, draft.id) is not None
    assert Note.query.filter_by(coding_id=draft.id).count() == 1
    assert db.session.get(Diagram, draft.diagram_id).deleted_at is None


def test_an_unknown_email_or_a_coder_with_no_coding_is_named(flask_app, test_user_2, cut):
    # R-0938
    unknown = invoke(flask_app, "review", "codings", "reset", "dev-team@example.com", str(cut.id))
    assert "no account for dev-team@example.com" in unknown.output
    missing = invoke(flask_app, "review", "codings", "reset", test_user_2.username, str(cut.id))
    assert f"{test_user_2.username} has no coding of cut {cut.id}" in missing.output


def test_the_codings_table_still_reads_without_a_subcommand(flask_app, test_user_2, cut):
    # R-0938
    coded(test_user_2, cut, {}, done=True)
    result = invoke(flask_app, "run", "--", "review", "codings", "--cut", str(cut.id))
    assert result.exit_code == 0, result.output
    assert json.loads(result.output)[0]["cuts_done"] == "1 of 1"


ANN = {"id": 1, "name": "Ann", "last_name": "Lee", "gender": "female", "primary": True}
BORN = {"id": 3, "kind": "birth", "child": 1, "dateTime": "1980-05-11", "dateCertainty": "certain"}


def given(flask_app, case, events, *flags):
    case.data = diagramjson.dumps({"people": [ANN], "events": events, "lastItemId": 3})
    db.session.commit()
    result = invoke(flask_app, "review", "codings", "given", "--json", *flags)
    assert result.exit_code == 0, result.output
    return json.loads(result.output)


def test_the_dry_run_lists_what_each_draft_copy_lacks_and_writes_nothing(flask_app, test_user_2, case, cut):
    # R-0940
    draft = coded(test_user_2, cut, {"people": [{"id": 1, "name": "Bob"}]}, done=False)
    before = db.session.get(Diagram, draft.diagram_id).data
    rows = given(flask_app, case, [BORN])
    assert [(r["diagram"], r["subject"], r["birth"], r["action"], r["change"]) for r in rows] == [
        (draft.diagram_id, "Ann", "1980-05-11", "adds person and birth", None)
    ]
    db.session.expire_all()
    assert db.session.get(Diagram, draft.diagram_id).data == before


def test_apply_adds_the_person_and_birth_as_one_change_undo_takes_back(flask_app, test_user_2, case, cut):
    # R-0940
    draft = coded(test_user_2, cut, {"people": [{"id": 1, "name": "Bob"}], "lastItemId": 1}, done=False)
    (row,) = given(flask_app, case, [BORN], "--apply")
    copy = db.session.get(Diagram, draft.diagram_id).get_diagram_data()
    assert [(p["id"], p["name"]) for p in copy.people] == [(1, "Bob"), (2, "Ann")]
    assert [(e["kind"], e["child"], e["dateTime"]) for e in copy.events] == [("birth", 2, "1980-05-11")]
    assert Change.query.filter_by(diagram_id=draft.diagram_id).count() == 1
    undone = invoke(flask_app, "diagrams", "undo", str(draft.diagram_id), str(row["change"]), "--yes")
    assert undone.exit_code == 0, undone.output
    db.session.expire_all()
    assert [p["name"] for p in db.session.get(Diagram, draft.diagram_id).get_diagram_data().people] == ["Bob"]


def test_a_copy_holding_the_person_by_name_gets_only_the_birth(flask_app, test_user_2, case, cut):
    # R-0940
    draft = coded(test_user_2, cut, {"people": [{"id": 5, "name": "Ann", "last_name": "Lee"}]}, done=False)
    (row,) = given(flask_app, case, [BORN], "--apply")
    assert row["action"] == "adds birth"
    copy = db.session.get(Diagram, draft.diagram_id).get_diagram_data()
    assert [(e["kind"], e["child"]) for e in copy.events] == [("birth", 5)]


def test_a_person_with_a_birth_of_any_precision_is_kept(flask_app, test_user_2, case, cut):
    # R-0940
    born = {"id": 2, "kind": "birth", "child": 1, "dateTime": "1979-01-01", "datePrecision": "year"}
    coded(test_user_2, cut, {"people": [dict(ANN, name="Annie")], "events": [born]}, done=False)
    (row,) = given(flask_app, case, [BORN], "--apply")
    assert (row["action"], row["change"]) == ("kept", None)


def test_a_subject_with_no_birth_adds_the_person_alone(flask_app, test_user_2, case, cut):
    # R-0940
    draft = coded(test_user_2, cut, {}, done=False)
    (row,) = given(flask_app, case, [], "--apply")
    assert row["action"] == "adds person"
    copy = db.session.get(Diagram, draft.diagram_id).get_diagram_data()
    assert ([p["name"] for p in copy.people], copy.events) == (["Ann"], [])


def test_submitted_codings_are_not_touched(flask_app, test_user_2, case, cut):
    # R-0940
    done = coded(test_user_2, cut, {}, done=True)
    assert given(flask_app, case, [BORN], "--apply") == []
    assert Change.query.filter_by(diagram_id=done.diagram_id).count() == 0


def voted(cut, *users) -> list[Item]:
    """An open vote with two items, each voted on by every user given."""
    cut.vote_opened_at = datetime.datetime(2026, 10, 28)
    items = [
        Item(cut_id=cut.id, item_kind=ItemKind.Event, opinions=[], status=ReviewStatus.Disputed)
        for _ in range(2)
    ]
    db.session.add_all(items)
    db.session.flush()
    db.session.add_all(
        Vote(review_item_id=item.id, user_id=user.id, choice=VoteChoice.Drop)
        for item in items
        for user in users
    )
    db.session.commit()
    return items


def test_votes_delete_previews_then_deletes_the_votes_and_unopens_the_vote(
    flask_app, test_user, test_user_2, cut
):
    # R-0963, R-0275
    voted(cut, test_user, test_user_2)
    preview = invoke(flask_app, "review", "votes", "delete", str(cut.id), "--json")
    assert preview.exit_code == 0, preview.output
    rows = json.loads(preview.output)
    assert [(r["coder"], r["votes"], r["items"], r["done"]) for r in rows] == [
        (test_user.username, 2, 2, False),
        (test_user_2.username, 2, 2, False),
    ]
    assert Vote.query.count() == 4
    assert db.session.get(Cut, cut.id).vote_opened_at is not None

    done = invoke(flask_app, "run", "--", "review", "votes", "delete", str(cut.id), "--yes")
    assert done.exit_code == 0, done.output
    assert [r["done"] for r in json.loads(done.output)] == [True, True]
    db.session.expire_all()
    assert Vote.query.count() == 0
    assert db.session.get(Cut, cut.id).vote_opened_at is None
    assert Item.query.filter_by(cut_id=cut.id).count() == 2


def test_votes_delete_refuses_a_ratified_cut(flask_app, test_user_2, cut):
    # R-0963, R-0275
    voted(cut, test_user_2)
    cut.ratified_at = datetime.datetime(2026, 11, 1)
    db.session.commit()
    result = invoke(flask_app, "run", "--", "review", "votes", "delete", str(cut.id), "--yes")
    assert result.exit_code != 0
    assert f"cut {cut.id} was ratified" in result.output
    assert Vote.query.count() == 2


def stale(patrick, test_user, test_user_2, cut) -> Item:
    """A built ballot with one item the old rule left disputed though its
    versions read the same on screen, and a vote on it."""
    worse = dict(shift(10, 1, "worried"), title="Worse")
    bad = dict(shift(20, 5, "worried"), title="Not good")
    coded(test_user, cut, {"people": [person(1, "Ann")], "events": [worse]})
    coded(test_user_2, cut, {"people": [person(5, "Ann")], "events": [bad]})
    build(patrick, cut)
    item = Item.query.filter_by(cut_id=cut.id, item_kind=ItemKind.Event).one()
    item.status = ReviewStatus.Disputed
    db.session.add(
        Vote(review_item_id=item.id, user_id=test_user.id, choice=VoteChoice.Drop)
    )
    db.session.commit()
    return item


def statuses(flask_app, *args):
    return invoke(flask_app, "run", "--", "review", "statuses", *args, "--yes")


def plan(flask_app, tmp_path):
    return invoke(flask_app, "review", "statuses", "plan", "--plans", str(tmp_path), "--json")


def first_json(output: str):
    return json.JSONDecoder().raw_decode(output)[0]


def test_statuses_plan_apply_and_undo_bring_a_built_ballot_to_the_one_rule(
    flask_app, patrick, test_user, test_user_2, cut, tmp_path
):
    # R-0995
    item = stale(patrick, test_user, test_user_2, cut)
    vote_id = Vote.query.one().id

    planned = plan(flask_app, tmp_path)
    assert planned.exit_code == 0, planned.output
    rows = first_json(planned.output)
    assert [(r["item"], r["before"], r["after"]) for r in rows] == [
        (item.id, "disputed", "agreed")
    ]
    path = rows[0]["plan"]
    assert (
        "1 item would change on 1 cut (1 agreed, 0 disputed); 1 vote would be "
        f"removed; 0 left as they were in {path}"
    ) in planned.output
    assert db.session.get(Item, item.id).status is ReviewStatus.Disputed

    applied = statuses(flask_app, "apply", path)
    assert applied.exit_code == 0, applied.output
    assert (
        "1 item changed on 1 cut (1 agreed, 0 disputed); 1 vote removed; "
        "0 left as they were"
    ) in applied.output
    db.session.expire_all()
    assert db.session.get(Item, item.id).status is ReviewStatus.Agreed
    assert Vote.query.count() == 0
    assert statuses(flask_app, "apply", path).exit_code != 0

    undone = statuses(flask_app, "undo", path)
    assert undone.exit_code == 0, undone.output
    db.session.expire_all()
    assert db.session.get(Item, item.id).status is ReviewStatus.Disputed
    assert [v.id for v in Vote.query.all()] == [vote_id]


def test_statuses_apply_leaves_an_item_that_moved_since_the_plan(
    flask_app, patrick, test_user, test_user_2, cut, tmp_path
):
    # R-0995
    item = stale(patrick, test_user, test_user_2, cut)
    planned = plan(flask_app, tmp_path)
    path = first_json(planned.output)[0]["plan"]
    db.session.get(Item, item.id).status = ReviewStatus.Agreed
    db.session.commit()

    applied = statuses(flask_app, "apply", path)
    assert applied.exit_code == 0, applied.output
    assert [r["left"] for r in first_json(applied.output)] == [
        "its status or cut moved since the plan"
    ]
    assert Vote.query.count() == 1
