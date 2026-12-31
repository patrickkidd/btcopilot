"""The regroup command catches up records whose clusters are behind their
events, without waiting for the person's next turn."""

import datetime
import json

from mock import patch
from sqlalchemy import select
from sqlalchemy import update as sql_update

from btcopilot import clusters, diagramjson, record
from btcopilot.admin import admin
from btcopilot.clusters import ClusterListResponse, ModelCluster, compute_cache_key
from btcopilot.extensions import db
from btcopilot.models import (
    Author,
    Change,
    Diagram,
    ModelCall,
    Observation,
    ObservationKind,
)
from btcopilot.toolbox import ToolName, Toolbox
from btcopilot.schema import (
    Cluster,
    ClusterSource,
    DateCertainty,
    Event,
    EventKind,
    asdict,
    from_dict,
)
from btcopilot.tests.test_clustersync import (  # noqa: F401
    clusters_of,
    family,
    parsed,
    regrouping,
)

GROUPED = ClusterListResponse(
    clusters=[
        ModelCluster(eventIds=[10, 11, 12, 13, 14, 15], name="A hard year", reason="r")
    ]
)


CHANGED = (
    "events or an answer about when the most was going on changed since the last "
    "grouping"
)


def regroup(flask_app, *args) -> list[dict]:
    result = flask_app.test_cli_runner().invoke(
        admin, ["diagrams", "regroup", *args, "--json"]
    )
    assert result.exit_code == 0, result.output
    return json.loads(result.stdout)


def grouped_now(diagram) -> None:
    """The record as it stands after a grouping that found nothing to keep."""
    data = diagram.get_diagram_data()
    data.clusterCacheKey = compute_cache_key(
        [from_dict(Event, e) for e in data.events]
    )
    diagram.set_diagram_data(data)
    db.session.commit()


def test_the_dry_run_lists_records_behind_their_events_and_calls_no_model(
    flask_app, family, test_user_2
):
    # R-0772, R-0844
    deleted(twin(test_user_2, family))
    with patch("btcopilot.metered.gemini_structured_sync") as asked:
        rows = regroup(flask_app)
    assert [(r["diagram"], r["why"], r["groups"]) for r in rows] == [
        (family.id, CHANGED, 0)
    ]
    assert not asked.called
    assert clusters_of(family) == {}


def test_a_record_whose_only_change_is_an_answer_is_listed(flask_app, family):
    # R-0853
    grouped_now(family)
    assert [r["why"] for r in regroup(flask_app)] == ["events and no groups"]
    stored = diagramjson.loads(family.data)
    stored["questions"] = [
        {
            "id": "q1",
            "kind": "fact",
            "text": "When in your life was the most going on?",
            "state": "resolved",
            "outcome": "answered",
            "fact": "most_going_on",
            "item_kind": "person",
            "item_id": 1,
            "answer": {"kind": "statement", "id": 7, "label": "You said, 3 Oct"},
        }
    ]
    family.data = diagramjson.dumps(stored)
    db.session.commit()
    assert [(r["diagram"], r["why"]) for r in regroup(flask_app)] == [
        (family.id, CHANGED)
    ]


def test_a_record_with_events_and_no_groups_is_listed_though_its_events_held(
    flask_app, family
):
    # R-0772, R-0844
    grouped_now(family)
    rows = regroup(flask_app)
    assert [r["why"] for r in rows] == ["events and no groups"]


def test_apply_regroups_as_one_change_that_undo_takes_back(flask_app, family):
    # R-0772, R-0844
    grouped_now(family)
    with patch(
        "btcopilot.metered.gemini_structured_sync", return_value=parsed(GROUPED)
    ):
        rows = regroup(flask_app, "--apply")
    assert [(r["regrouped"], r["failed"]) for r in rows] == [(1, False)]
    assert [c["title"] for c in clusters_of(family).values()] == ["A hard year, 1994"]
    assert ModelCall.query.count() == 1
    assert regroup(flask_app) == []

    undone = flask_app.test_cli_runner().invoke(
        admin, ["diagrams", "undo", str(family.id), str(rows[0]["change"]), "--yes"]
    )
    assert undone.exit_code == 0, undone.output
    assert clusters_of(family) == {}


def test_apply_says_which_records_got_no_answer_and_names_nothing(flask_app, family):
    # R-0517, R-0844
    with patch(
        "btcopilot.metered.gemini_structured_sync",
        side_effect=[TimeoutError(), TimeoutError()],
    ):
        rows = regroup(flask_app, "--apply", "--diagram", str(family.id))
    assert [(r["regrouped"], r["failed"]) for r in rows] == [(0, True)]
    assert clusters_of(family) == {}
    assert Observation.query.filter_by(kind=ObservationKind.ClusterFailed).count() == 1


def test_a_stored_period_set_aside_before_an_answer_that_passes_is_not_failed(
    flask_app, family
):
    # R-0850
    data = family.get_diagram_data()
    data.events += [
        asdict(
            Event(
                id=20 + n,
                kind=EventKind.Shift,
                person=1,
                dateTime=f"1999-0{n + 1}-01",
                dateCertainty=DateCertainty.Certain,
                description=f"calmer {n}",
                anxiety="down",
            )
        )
        for n in range(3)
    ]
    data.clusters = [
        asdict(
            Cluster(
                id="c1",
                title="A calmer year",
                summary="r",
                eventIds=[20, 21, 22],
                source=ClusterSource.Model,
            )
        )
    ]
    family.set_diagram_data(data)
    db.session.commit()
    with patch(
        "btcopilot.metered.gemini_structured_sync", return_value=parsed(GROUPED)
    ):
        rows = regroup(flask_app, "--apply")
    assert [r["failed"] for r in rows] == [False]
    assert clusters_of(family)["c1"]["setAside"]


BY_NAME = "nobody on the case is the person it belongs to: its periods are written about them by name"


def test_by_name_lists_only_the_cases_nobody_on_is_the_person_and_regroups_them(flask_app, family):
    # R-0935, R-0772
    with patch("btcopilot.metered.gemini_structured_sync", return_value=parsed(GROUPED)):
        regroup(flask_app, "--apply")
    owner = family.access_right(family.user)
    owner.person_id = None
    db.session.commit()
    with patch("btcopilot.metered.gemini_structured_sync") as asked:
        rows = regroup(flask_app, "--by-name")
    assert ([(r["diagram"], r["why"]) for r in rows], asked.called) == ([(family.id, BY_NAME)], False)
    with patch("btcopilot.metered.gemini_structured_sync", return_value=parsed(GROUPED)) as asked:
        [done] = regroup(flask_app, "--by-name", "--apply")
    assert 'calling them by their first name' in asked.call_args.args[0]
    undone = flask_app.test_cli_runner().invoke(
        admin, ["diagrams", "undo", str(family.id), str(done["change"]), "--yes"]
    )
    assert undone.exit_code == 0, undone.output
    owner.person_id = 1
    db.session.commit()
    assert regroup(flask_app, "--by-name") == []


def drawn_names(diagram) -> list[str]:
    db.session.expire_all()
    return [c["title"] for c in diagram.get_diagram_data().drawn_clusters()]


YOURS = ClusterListResponse(
    clusters=[ModelCluster(eventIds=[10, 11, 12, 13, 14, 15], name="Your hard year", reason="r")]
)
HERS = ClusterListResponse(
    clusters=[ModelCluster(eventIds=[10, 11, 12, 13, 14, 15], name="Her hard year", reason="r")]
)


def test_a_regroup_by_name_leaves_only_the_new_periods_and_one_undo_brings_back_the_old(
    flask_app, family
):
    # R-0935, R-0850, R-0845
    with patch("btcopilot.metered.gemini_structured_sync", return_value=parsed(YOURS)):
        regroup(flask_app, "--apply")
    assert drawn_names(family) == ["Your hard year, 1994"]
    family.access_right(family.user).person_id = None
    db.session.commit()
    with patch("btcopilot.metered.gemini_structured_sync", return_value=parsed(HERS)):
        [done] = regroup(flask_app, "--by-name", "--apply")
    assert (drawn_names(family), done["regrouped"]) == (["Her hard year, 1994"], 1)
    undone = flask_app.test_cli_runner().invoke(
        admin, ["diagrams", "undo", str(family.id), str(done["change"]), "--yes"]
    )
    assert undone.exit_code == 0, undone.output
    assert drawn_names(family) == ["Your hard year, 1994"]


def test_a_regroup_with_no_gemini_key_says_so_in_one_sentence(flask_app, family, monkeypatch):
    # R-0772
    monkeypatch.setenv("BTCOPILOT_GEMINI_ENDPOINT", "developer")
    monkeypatch.delenv("GOOGLE_GEMINI_API_KEY", raising=False)
    result = flask_app.test_cli_runner().invoke(admin, ["diagrams", "regroup", "--apply"])
    assert result.exit_code != 0
    assert "The Gemini key, GOOGLE_GEMINI_API_KEY, is not set where this runs" in result.output
    assert "Traceback" not in result.output and "KeyError" not in result.output


def landed_elsewhere(diagram_id: int, change) -> None:
    """Another process's write to the diagram, straight to its row, so this
    session's loaded copy of it is now stale."""
    stored = diagramjson.loads(
        db.session.execute(select(Diagram.data).where(Diagram.id == diagram_id)).scalar_one()
    )
    change(stored)
    db.session.execute(
        sql_update(Diagram)
        .where(Diagram.id == diagram_id)
        .values(data=diagramjson.dumps(stored), version=Diagram.version + 1)
        # as from another process: this session's loaded copy stays as it was
        .execution_options(synchronize_session=False)
    )


def test_a_pick_made_while_a_regroup_waits_on_its_model_survives_the_regroup(flask_app, family):
    # R-0933, R-0935
    def mark(stored):
        stored["people"][0]["primary"] = True

    def answer(*args, **kwargs):
        landed_elsewhere(family.id, mark)
        return parsed(GROUPED)

    family.get_diagram_data()
    with patch("btcopilot.metered.gemini_structured_sync", side_effect=answer):
        clusters.sync(family.id, turn_id="r1", user_id=family.user_id, force=True)
    db.session.expire_all()
    data = family.get_diagram_data()
    assert data.people[0].get("primary") is True
    assert [c["title"] for c in data.drawn_clusters()] == ["A hard year, 1994"]


def test_a_coach_write_after_a_persons_edit_landed_keeps_the_edit(flask_app, family):
    # R-0933, R-0084
    tools = Toolbox(family.id, "c1")
    tools.data
    landed_elsewhere(family.id, lambda stored: stored["people"][0].update(name="Renamed"))
    tools.call(ToolName.EditPerson.value, {"name": "Bo", "gender": "male"})
    db.session.expire_all()
    names = [p.get("name") for p in family.get_diagram_data().people]
    assert "Renamed" in names and "Bo" in names


def test_a_write_from_a_stale_loaded_copy_applies_onto_what_landed_meanwhile(flask_app, family):
    # R-0933
    family.get_diagram_data()
    landed_elsewhere(family.id, lambda stored: stored["people"][0].update(primary=True))
    record.apply(
        family.id,
        [{"item_kind": "person", "item_id": 99, "field": "name", "after": "Bo"}],
        author=Author.Coach,
        turn_id="c2",
    )
    db.session.expire_all()
    people = family.get_diagram_data().people
    assert people[0].get("primary") is True
    assert "Bo" in [p.get("name") for p in people]


HARDER = ClusterListResponse(
    clusters=[
        ModelCluster(eventIds=[10, 11, 12, 13, 14, 15], name="A harder year", reason="r")
    ]
)


def twin(user, family) -> Diagram:
    """A second record with the family's events, made after the plan."""
    diagram = Diagram(user_id=user.id, name="Twin", data=diagramjson.dumps({}))
    db.session.add(diagram)
    db.session.commit()
    data = diagram.get_diagram_data()
    source = family.get_diagram_data()
    data.people, data.events, data.lastItemId = source.people, source.events, 15
    diagram.set_diagram_data(data)
    db.session.commit()
    return diagram


def grouped(*diagrams) -> None:
    with patch(
        "btcopilot.metered.gemini_structured_sync", return_value=parsed(GROUPED)
    ):
        for diagram in diagrams:
            clusters.sync(diagram.id, turn_id="t0", user_id=diagram.user_id)
    db.session.commit()


def every(flask_app, tmp_path) -> list[dict]:
    with patch("btcopilot.metered.gemini_structured_sync") as asked:
        rows = regroup(flask_app, "--every", "--plans", str(tmp_path))
    assert not asked.called
    return rows


def titles(diagram) -> list[str]:
    db.session.expire_all()
    return [c["title"] for c in db.session.get(Diagram, diagram.id).get_diagram_data().drawn_clusters()]


def deleted(diagram) -> None:
    diagram.deleted_at = datetime.datetime.utcnow()
    db.session.commit()


def test_every_dry_run_saves_a_plan_of_each_record_with_clusters_and_calls_no_model(
    flask_app, tmp_path, family, test_user_2
):
    # R-0772
    hidden = twin(test_user_2, family)
    grouped(family, hidden)
    deleted(hidden)
    changes = Change.query.count()
    rows = every(flask_app, tmp_path)
    assert [r["diagram"] for r in rows] == [family.id]
    saved = json.loads(open(rows[0]["plan"]).read())
    assert [d["diagram"] for d in saved["diagrams"]] == [family.id]
    assert titles(family) == ["A hard year, 1994"]
    assert Change.query.count() == changes


def test_every_apply_regroups_the_plans_records_once_and_undo_puts_them_back(
    flask_app, tmp_path, family, test_user_2
):
    # R-0772
    hidden = twin(test_user_2, family)
    grouped(family, hidden)
    plan = every(flask_app, tmp_path)[0]["plan"]
    deleted(hidden)
    later = twin(test_user_2, family)
    grouped(later)

    with patch(
        "btcopilot.metered.gemini_structured_sync", return_value=parsed(HARDER)
    ) as asked:
        rows = regroup(flask_app, "--apply", "--plan", plan)
    assert asked.call_count == 1
    assert [(r["diagram"], r["done"], r["skipped"]) for r in rows] == [
        (family.id, True, None),
        (hidden.id, False, "its owner deleted the diagram"),
    ]
    assert rows[0]["failed"] is False
    assert titles(family) == ["A harder year, 1994"]
    assert titles(later) == ["A hard year, 1994"]
    assert titles(hidden) == ["A hard year, 1994"]

    with patch("btcopilot.metered.gemini_structured_sync") as asked:
        again = regroup(flask_app, "--apply", "--plan", plan)
    assert not asked.called
    assert [r["done"] for r in again] == [True, False]

    undone = regroup(flask_app, "--undo", "--plan", plan, "--yes")
    assert undone and all(r["undone"] for r in undone)
    assert titles(family) == ["A hard year, 1994"]
