"""The coding meeting from the command line: what is on the agenda, what has
been coded, a coder's draft cleared to start over, the given facts put on
draft copies, and the switch that stops the app nudging anybody."""

import datetime
import json
import logging
import pathlib
from collections import Counter

import click
from flask import current_app

from btcopilot.admin import setting
from btcopilot.admin.guard import writes
from btcopilot.admin.output import emit, rows_option
from btcopilot.admin.setting import SettingKey
from btcopilot.admin.users import find as find_user
from btcopilot.extensions import db
from btcopilot.models import Diagram, User
from btcopilot.review import adapter, pairing
from btcopilot.review.models import (
    Coding,
    Cut,
    Item,
    Note,
    ReviewStatus,
    Rule,
    Vote,
    VoteChoice,
)
from btcopilot.review.routes.coders import roster, state_of
from btcopilot.review.routes import session_name
from btcopilot.review.routes.cuts import agenda_cuts, payload as cut_payload

log = logging.getLogger(__name__)


def cut_row(cut: Cut) -> dict:
    data = cut_payload(cut)
    return {
        "id": cut.id,
        "session": data["session"],
        "meeting_date": data["meeting_date"],
        "cut_day": data["cut_day"],
        "started": data["started"],
        "vote_open": cut.vote_opened_at is not None,
        "ratified_at": cut.ratified_at,
    }


@click.group()
def review():
    """The coding meeting."""


@review.command("agenda")
@click.option("--meeting-date", help="The meeting's day, as 2026-09-18.")
@rows_option
def review_agenda(meeting_date):
    """What the next meeting has in front of it: the cuts, and the rules
    somebody flagged."""
    cuts = agenda_cuts(meeting_date)
    rows = [dict(cut_row(cut), kind="cut") for cut in cuts]
    for rule in Rule.query.filter(Rule.retired_at.is_(None)).all():
        if rule.open_flags():
            rows.append({"kind": "flagged rule", "id": rule.id, "session": rule.text})
    columns = ["kind", "id", "session", "meeting_date", "started", "vote_open"]
    return columns, rows


@review.command("cuts")
@click.option("--meeting-date", help="Only this meeting's cuts.")
@click.option("--all", "every", is_flag=True, help="Ratified cuts as well.")
@rows_option
def review_cuts(meeting_date, every):
    """The windows of a conversation the room codes."""
    if every:
        cuts = Cut.query.order_by(Cut.id).all()
    else:
        cuts = agenda_cuts(meeting_date)
    return [cut_row(cut) for cut in cuts]


@review.group("codings", invoke_without_command=True)
@click.option("--meeting-date", help="Only this meeting's codings.")
@click.option("--cut", "cut_id", type=int, help="Only this cut's codings.")
@click.option("--json", "as_json", is_flag=True, help="Print JSON, not a table.")
@click.pass_context
def review_codings(context, cut_id, meeting_date, as_json):
    """How far each coder has got on what is on the agenda."""
    if context.invoked_subcommand is not None:
        return
    cuts = [db.session.get(Cut, cut_id)] if cut_id else agenda_cuts(meeting_date)
    if cut_id and cuts[0] is None:
        raise click.ClickException(f"no cut with id {cut_id}")
    rows = []
    for user in roster(cuts):
        done = sum(
            1
            for cut in cuts
            if _coding_done(cut.id, user.id)
        )
        rows.append(
            {
                "coder": user.username,
                "state": state_of(user, cuts).value,
                "cuts_done": f"{done} of {len(cuts)}",
            }
        )
    emit(rows, None, as_json)


@writes
@review_codings.command("reset")
@click.argument("email")
@click.argument("cut_id", type=int)
@click.option(
    "--yes", is_flag=True, help="Reset it; without it, only the preview."
)
@rows_option
def review_codings_reset(email, cut_id, yes):
    """Clear one coder's draft coding of one cut so they can start over: their
    coding copy of the diagram is hidden, their notes to the scribe and the
    coding row are deleted, and the reset is logged. Nothing is written when the
    coding was already submitted, or when that coding copy also serves another
    of the coder's cuts. Without --yes it prints what would change and writes nothing."""
    user = find_user(email)
    coding = Coding.query.filter_by(cut_id=cut_id, user_id=user.id).first()
    if coding is None:
        raise click.ClickException(f"{user.username} has no coding of cut {cut_id}")
    if coding.done_at is not None:
        raise click.ClickException("this coding was submitted; not reset")
    shared = Coding.query.filter(
        Coding.user_id == user.id,
        Coding.diagram_id == coding.diagram_id,
        Coding.id != coding.id,
    ).first()
    if shared is not None:
        raise click.ClickException(
            f"this coder's coding copy is also their coding of cut {shared.cut_id}; not reset"
        )
    diagram = db.session.get(Diagram, coding.diagram_id)
    notes = Note.query.filter_by(coding_id=coding.id)
    count = notes.count()
    rows = [
        {"change": "diagram hidden", "value": diagram.id, "done": yes},
        {"change": "notes deleted", "value": count, "done": yes},
        {"change": "coding deleted", "value": coding.id, "done": yes},
    ]
    if yes:
        diagram.deleted_at = adapter.utcnow()
        notes.delete()
        db.session.delete(coding)
        db.session.commit()
        log.info(
            "admin reset the coding of %s on cut %s: diagram %s hidden, %s notes deleted",
            user.username,
            cut_id,
            diagram.id,
            count,
        )
    return rows


#: What a catch-up adds to a copy, by the kinds of item its deltas make.
ADDS = {
    frozenset({"person", "event"}): "adds person and birth",
    frozenset({"person"}): "adds person",
    frozenset({"event"}): "adds birth",
}


@writes
@review_codings.command("given")
@click.option(
    "--apply/--dry-run",
    default=False,
    help="Write the given facts; the default, --dry-run, lists them and writes nothing.",
)
@rows_option
def review_codings_given(apply):
    """Put the given facts on every draft coding's copy of the diagram that
    lacks them: the person the case belongs to and their birth, from the case's
    own diagram (R-0940). Each copy gets one change, which `diagrams undo`
    takes back. A copy whose person already has a birth, at any precision, is
    kept; a copy on submitted codings only, or hidden, is not touched."""
    drafts = (
        Coding.query.join(Diagram, Coding.diagram_id == Diagram.id)
        .filter(Coding.done_at.is_(None), Diagram.deleted_at.is_(None))
        .order_by(Coding.id.desc())
        .all()
    )
    rows, seen = [], set()
    for coding in drafts:
        if coding.diagram_id in seen:
            continue
        seen.add(coding.diagram_id)
        case = db.session.get(Diagram, coding.cut.diagram_id)
        copy = db.session.get(Diagram, coding.diagram_id)
        person, birth = adapter.subject(case)
        row = {
            "coding": coding.id,
            "coder": db.session.get(User, coding.user_id).username,
            "diagram": copy.id,
            "subject": (person or {}).get("name"),
            "birth": adapter.date_text((birth or {}).get("dateTime")),
            "change": None,
        }
        try:
            deltas = adapter.given_facts(case, copy)
        except ValueError as e:
            rows.append(dict(row, action=f"kept: {e}"))
            continue
        row["action"] = ADDS.get(frozenset(d["item_kind"] for d in deltas), "kept")
        if apply and deltas:
            row["change"] = adapter.give(case, copy, coding.user_id).id
            log.info("admin added the given facts to diagram %s: %s", copy.id, row["action"])
        rows.append(row)
    columns = ["coding", "coder", "diagram", "subject", "birth", "action", "change"]
    return columns, rows


def _coding_done(cut_id: int, user_id: int) -> bool:
    coding = Coding.query.filter_by(cut_id=cut_id, user_id=user_id).first()
    return coding is not None and coding.done_at is not None


@review.group("votes")
def votes():
    """The coders' votes on a cut's ballot."""


@writes
@votes.command("delete")
@click.argument("cut_id", type=int)
@click.option("--yes", is_flag=True, help="Delete them; without it, only the preview.")
@rows_option
def review_votes_delete(cut_id, yes):
    """Delete every vote on one cut's items and un-open its vote, so its
    ballot can be built again; the items stay until the build replaces them.
    Refused once the cut is ratified. Without --yes it prints each coder's
    vote count and changes nothing."""
    cut = db.session.get(Cut, cut_id)
    if cut is None:
        raise click.ClickException(f"no cut with id {cut_id}")
    if cut.ratified_at is not None:
        raise click.ClickException(f"cut {cut_id} was ratified; its votes are kept")
    cast = Vote.query.filter(Vote.review_item_id.in_([i.id for i in cut.items]))
    counts = Counter(v.user_id for v in cast)
    items = len(cut.items)
    rows = [
        {
            "cut": session_name(cut),
            "coder": db.session.get(User, user_id).username,
            "votes": count,
            "items": items,
            "done": yes,
        }
        for user_id, count in sorted(counts.items())
    ]
    if yes:
        cast.delete(synchronize_session=False)
        cut.vote_opened_at = None
        db.session.commit()
        log.info(
            "admin deleted %s votes on cut %s and un-opened its vote",
            sum(counts.values()),
            cut_id,
        )
    return rows


STATUSES = "review-statuses"
APPLIED = ".applied.json"
UNDONE = ".undone.json"
MOVED = "its status or cut moved since the plan"


@review.group("statuses")
def statuses():
    """Recompute whether each item of a ballot not yet open is agreed or
    disputed by the one rule the ballot now uses: agreed when its versions
    read the same on screen and no coder left it out [Oracle: R-0995]. plan,
    apply, undo. Back the database up before apply."""


@statuses.command("plan")
@click.option(
    "--plans",
    type=click.Path(file_okay=False, path_type=pathlib.Path),
    help=f"Where the plan is saved; left out, {STATUSES} in the instance folder.",
)
@click.option("--new", "fresh", is_flag=True, help="Start a new plan, not the unapplied one.")
@rows_option
def statuses_plan(plans, fresh):
    """Every item whose status the rule changes, on every cut whose vote is
    not open and which is not ratified, and the votes on each item going
    agreed, which apply removes with it. Writes nothing to the database."""
    folder = plans or pathlib.Path(current_app.instance_path) / STATUSES
    folder.mkdir(parents=True, exist_ok=True)
    path = None if fresh else unapplied(folder)
    made = (
        json.loads(path.read_text())["made"]
        if path
        else datetime.datetime.now(datetime.UTC).strftime("%Y%m%dT%H%M%S%f")
    )
    path = path or folder / f"statuses-{made}.json"
    changed, cast = [], []
    shut = Cut.query.filter(Cut.vote_opened_at.is_(None), Cut.ratified_at.is_(None))
    for cut in shut.order_by(Cut.id):
        items = Item.query.filter_by(cut_id=cut.id).order_by(Item.id).all()
        found = pairing.seen(cut, items)
        for item in items:
            if item.status not in (ReviewStatus.Agreed, ReviewStatus.Disputed):
                continue
            after = pairing.status(item, found)
            if after is item.status:
                continue
            changed.append(
                {"cut": cut.id, "item": item.id, "before": item.status.value, "after": after.value}
            )
            if after is ReviewStatus.Agreed:
                cast += [vote_row(v) for v in sorted(item.votes, key=lambda v: v.id)]
    path.write_text(
        json.dumps({"made": made, "items": changed, "votes": cast}, indent=2)
    )
    line = f"{summary(changed, cast, planned=True)} in {path}"
    click.get_current_context().call_on_close(lambda: click.echo(line, err=True))
    return ["cut", "item", "before", "after", "plan"], [dict(r, plan=str(path)) for r in changed]


def vote_row(vote: Vote) -> dict:
    return {
        "id": vote.id,
        "item": vote.review_item_id,
        "user_id": vote.user_id,
        "choice": vote.choice.value,
        "value": vote.value,
        "reason": vote.reason,
    }


def summary(
    changed: list[dict], cast: list[dict], left: int = 0, planned: bool = False
) -> str:
    agreed = sum(r["after"] == ReviewStatus.Agreed for r in changed)
    change, remove = ("would change", "would be removed") if planned else ("changed", "removed")
    return (
        f"{counted(len(changed), 'item')} {change} on"
        f" {counted(len({r['cut'] for r in changed}), 'cut')}"
        f" ({agreed} agreed, {len(changed) - agreed} disputed);"
        f" {counted(len(cast), 'vote')} {remove}; {left} left as they were"
    )


def counted(n: int, noun: str) -> str:
    return f"{n} {noun}{'' if n == 1 else 's'}"


def unapplied(folder: pathlib.Path) -> pathlib.Path | None:
    """The newest plan in the folder, when apply has not run it."""
    plans = [p for p in sorted(folder.glob("statuses-*.json")) if p.name.count(".") == 1]
    return plans[-1] if plans and not done_at(plans[-1], APPLIED).exists() else None


def done_at(path: pathlib.Path, mark: str) -> pathlib.Path:
    return path.with_suffix(mark)



@statuses.command("apply")
@click.argument("path", type=click.Path(exists=True, dir_okay=False, path_type=pathlib.Path))
@rows_option
def statuses_apply(path):
    """Write the plan's statuses and remove its votes, once per plan; an item
    whose status or cut moved since the plan is left as it was."""
    if done_at(path, APPLIED).exists():
        raise click.ClickException(f"{path} was applied already; undo it or plan again")
    saved = json.loads(path.read_text())
    rows, written, removed = [], [], []
    for row in saved["items"]:
        item = db.session.get(Item, row["item"])
        if item is None or item.cut_id != row["cut"] or item.status.value != row["before"]:
            rows.append(dict(row, left=MOVED))
            continue
        item.status = ReviewStatus(row["after"])
        gone = [v for v in saved["votes"] if v["item"] == item.id]
        Vote.query.filter(Vote.id.in_([v["id"] for v in gone])).delete(
            synchronize_session=False
        )
        removed += gone
        written.append(row)
        rows.append(dict(row, left=None))
    db.session.commit()
    done_at(path, APPLIED).write_text(
        json.dumps({"items": written, "votes": removed}, indent=2)
    )
    line = summary(written, removed, len(rows) - len(written))
    click.get_current_context().call_on_close(lambda: click.echo(line, err=True))
    log.info("admin applied the review statuses plan %s: %s", path, line)
    return ["cut", "item", "before", "after", "left"], rows


statuses_apply = writes(statuses_apply)


@statuses.command("undo")
@click.argument("path", type=click.Path(exists=True, dir_okay=False, path_type=pathlib.Path))
@rows_option
def statuses_undo(path):
    """Put back every status the plan's apply wrote and every vote it removed,
    with their own ids, once."""
    if not done_at(path, APPLIED).exists():
        raise click.ClickException(f"{path} was never applied")
    if done_at(path, UNDONE).exists():
        raise click.ClickException(f"{path} was undone already")
    done = json.loads(done_at(path, APPLIED).read_text())
    for row in done["items"]:
        db.session.get(Item, row["item"]).status = ReviewStatus(row["before"])
    db.session.add_all(
        Vote(
            id=v["id"],
            review_item_id=v["item"],
            user_id=v["user_id"],
            choice=VoteChoice(v["choice"]),
            value=v["value"],
            reason=v["reason"],
        )
        for v in done["votes"]
    )
    db.session.commit()
    done_at(path, UNDONE).write_text(json.dumps(done, indent=2))
    log.info("admin undid the review statuses plan %s", path)
    return ["cut", "item", "before", "after"], done["items"]


statuses_undo = writes(statuses_undo)


@review.group("nudge")
def nudge():
    """Whether the app may nudge the coders who are not done."""


@writes
@nudge.command("on")
@rows_option
def nudge_on():
    """Let the app nudge coders again."""
    setting.write(SettingKey.NudgesOn, True)
    return [{"nudges": "on"}]


@writes
@nudge.command("off")
@rows_option
def nudge_off():
    """Stop the app nudging anybody."""
    setting.write(SettingKey.NudgesOn, False)
    return [{"nudges": "off"}]


@nudge.command("show")
@rows_option
def nudge_show():
    """Whether nudging is on, and when the agenda was last nudged."""
    last = [cut.nudged_at for cut in agenda_cuts(None) if cut.nudged_at]
    return [
        {
            "nudges": "on" if setting.nudges_on() else "off",
            "last_nudged_at": max(last) if last else None,
        }
    ]
