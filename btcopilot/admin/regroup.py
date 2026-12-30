"""Regrouping the records whose clusters are behind their events or the
person's answers to when the most was going on, so a fix to the grouping
reaches them without waiting for the person's next turn [Oracle: R-0772,
R-0844, R-0853]; and, after the cluster model changes, every record with the
app's clusters, through the plan, apply and undo of the FD-381 catch-up."""

import datetime
import enum
import pathlib

import click

from btcopilot import clusters, profile
from btcopilot.admin import fd381catchup
from btcopilot.admin.diagrams import find
from btcopilot.admin.guard import writes
from btcopilot.admin.output import rows_option
from btcopilot.extensions import db
from btcopilot.llmutil import MissingKey
from btcopilot.models import Diagram, Observation, ObservationKind
from btcopilot.schema import ClusterSource

TURN = "regroup:{}:{}"
EVERY_TURN = "regroup-every:{}:{}"
PLANS = "regroup-plans"
PLANNED = ["diagram", "owner", "regroup_why", "estimate_usd", "plan"]


class Why(enum.StrEnum):
    Changed = (
        "events or an answer about when the most was going on changed since the last "
        "grouping"
    )
    Ungrouped = "events and no groups"
    ByName = "nobody on the case is the person it belongs to: its periods are written about them by name"


def why(diagram: Diagram) -> Why | None:
    data = diagram.get_diagram_data()
    if not clusters.candidates(data) and not clusters.told_ids(diagram.id, data):
        return None
    if clusters.behind(diagram, data):
        return Why.Changed
    if not data.clusters:
        return Why.Ungrouped
    return None


def every(diagram: Diagram) -> bool:
    """A record a new cluster model groups anew: it has the app's clusters
    and events or answers that send the grouping call."""
    data = diagram.get_diagram_data()
    return any(
        c.get("source") == ClusterSource.Model for c in data.drawn_clusters()
    ) and bool(clusters.candidates(data) or clusters.told_ids(diagram.id, data))


def entry(diagram: Diagram, cost: float | None) -> dict:
    return {
        "diagram": diagram.id,
        "owner": fd381catchup.owner_of(diagram),
        "regroup": True,
        "regroup_why": fd381catchup.RegroupWhy.Model.value,
        "mark": False,
        "mark_why": None,
        "estimate_usd": cost,
    }


def kept(diagrams: list[Diagram]) -> list[Diagram]:
    """Those their owner has not deleted; a deleted one is only hidden, and a
    regroup would pay to change what nobody sees."""
    return [diagram for diagram in diagrams if diagram.deleted_at is None]


def applied(path: pathlib.Path, diagram_id: int | None) -> tuple[list[dict], list[str]]:
    """The plan written, without the diagrams deleted since it was made."""
    entries = fd381catchup.touched(fd381catchup.loaded(path), diagram_id)
    rows, lines = [], []
    for diagram in kept([find(entry["diagram"]) for entry in entries]):
        done, lines = fd381catchup.applied(path, diagram.id, None)
        rows += done
    return rows, lines


def planned(diagram_id: int | None, plans: pathlib.Path | None) -> list[dict]:
    found = (
        [find(diagram_id)]
        if diagram_id
        else Diagram.query.filter(Diagram.scratch.is_(False)).order_by(Diagram.id).all()
    )
    measured = fd381catchup.per_call()
    cost = float(measured.cost_usd) if measured else None
    made = fd381catchup.stamp()
    rows = [entry(diagram, cost) for diagram in kept(found) if every(diagram)]
    path = fd381catchup.save(
        rows,
        made,
        datetime.datetime.now(datetime.UTC),
        cost,
        plans or fd381catchup.instance(PLANS),
        "regroup-every",
        EVERY_TURN,
    )
    click.echo(f"saved {path}", err=True)
    click.echo(fd381catchup.estimated(rows, measured), err=True)
    return [{**row, "plan": str(path)} for row in rows]


@click.command("regroup")
@click.option("--diagram", "diagram_id", type=int, help="Only this record.")
@click.option(
    "--apply/--dry-run",
    default=False,
    help="Regroup the records listed; the default, --dry-run, lists them and makes "
    "no model call.",
)
@click.option(
    "--by-name",
    is_flag=True,
    help="Only the records nobody on is the person they belong to, whose periods "
    "are now written about that person by name, never to \"you\" [Oracle: R-0935].",
)
@click.option(
    "--every",
    is_flag=True,
    help="Every record with the app's clusters, as after a change of the cluster "
    "model: the dry run saves a plan and makes no model call.",
)
@click.option(
    "--plan",
    "path",
    type=click.Path(exists=True, dir_okay=False, path_type=pathlib.Path),
    help="With --apply or --undo: the plan file a dry run with --every saved.",
)
@click.option(
    "--plans",
    type=click.Path(file_okay=False, path_type=pathlib.Path),
    help=f"Where --every saves its plan; left out, {PLANS} in the instance folder.",
)
@click.option("--undo", is_flag=True, help="Take back what --apply --plan wrote.")
@click.option("--yes", is_flag=True, help="With --undo: take it back, not only preview.")
@rows_option
def regroup(diagram_id, apply, by_name, every, path, plans, undo, yes):
    """Regroup each record whose events, or the person's answers to when the
    most was going on, changed since its last grouping, or that has events to
    group and no groups. The dry run lists them and makes no model call;
    --apply makes the grouping calls a turn makes, one or two per record, each
    in the model-calls ledger, and writes each record's new grouping as one
    change row that `diagrams undo` takes back: the app's periods as the answer
    returns them, the ones it leaves out set aside, and the periods the person
    named written as theirs. Before the call, a stored period of the app's
    that fails a check is set aside. A record whose answers are both refused
    keeps the stored periods that pass, sets aside the app's that fail, names
    nothing after its years, is not regrouped by a turn until its events or
    answers change, and `failed` says so.

    After the cluster model changes, --every takes every record with the
    app's clusters and events to group: its dry run saves a plan, prints the
    estimate from the last grouping call in the ledger and makes no call;
    --apply --plan regroups exactly the plan's records through the same
    clusters.sync a turn runs, one or two calls each, skipping one already
    regrouped under the plan, so a run cut short is finished by running it
    again; --undo --plan --yes takes the plan's change rows back."""
    if undo:
        if not path:
            raise click.ClickException("--undo takes the plan: give --plan")
        return fd381catchup.UNDONE, fd381catchup.undone(path, diagram_id, yes)
    if path:
        if not apply:
            raise click.ClickException("--plan is written with --apply or taken back with --undo")
        rows, lines = applied(path, diagram_id)
        for line in lines:
            click.echo(line, err=True)
        return fd381catchup.APPLIED, rows
    if every:
        if apply:
            raise click.ClickException("--every --apply writes a saved plan: give --plan")
        return PLANNED, planned(diagram_id, plans)
    columns = ["diagram", "why", "groups", "regrouped", "change", "failed"]
    found = [find(diagram_id)] if diagram_id else Diagram.query.order_by(Diagram.id).all()
    stamp = datetime.datetime.now(datetime.UTC).strftime("%Y%m%dT%H%M%S")
    rows = []
    for diagram in kept(found):
        if by_name:
            data = diagram.get_diagram_data()
            if diagram.scratch or profile.named(diagram, data) is None or not data.clusters:
                continue
            reason = Why.ByName
        else:
            reason = why(diagram)
        if reason is None:
            continue
        row = {
            "diagram": diagram.id,
            "why": reason.value,
            # the clusters the page draws; one set aside stays stored, hidden
            "groups": len(diagram.get_diagram_data().drawn_clusters()),
            "regrouped": None,
            "change": None,
            "failed": None,
        }
        if apply:
            turn_id = TURN.format(diagram.id, stamp)
            try:
                done = clusters.sync(
                    diagram.id,
                    turn_id=turn_id,
                    user_id=diagram.user_id,
                    force=True,
                    fresh=True,
                )
            except MissingKey as missing:
                db.session.rollback()
                raise click.ClickException(str(missing))
            db.session.commit()
            row["regrouped"] = len(diagram.get_diagram_data().drawn_clusters())
            row["change"] = done.change.id if done else None
            row["failed"] = any(
                "setAside" not in o.detail
                for o in Observation.query.filter_by(
                    turn_id=turn_id, kind=ObservationKind.ClusterFailed
                )
            )
        rows.append(row)
    return columns, rows


regroup = writes(regroup)
