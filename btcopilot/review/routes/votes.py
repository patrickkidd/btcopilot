"""Votes: one per item per coder, before the meeting. Names are hidden while
people are voting (R-0272); the vote informs, the meeting decides (R-0274)."""

from flask import jsonify, request

from btcopilot.extensions import db
from btcopilot.review import decision
from btcopilot.review.adapter import User
from btcopilot.review.models import Item, Vote, VoteChoice
from btcopilot.review.routes.coders import initials
from btcopilot.review.routes import (
    admin,
    bp,
    checks_ballot,
    coder,
    cut_or_404,
    human_codings,
    item_or_404,
    open_items,
)


def payload(vote: Vote) -> dict:
    return vote.as_dict()


@bp.route("/votes")
def vote_index():
    """A coder reads their own votes on a cut, never anyone else's."""
    user = coder()
    cut = cut_or_404(request.args.get("cut_id", type=int) or 0)
    item_ids = [i.id for i in cut.items]
    if not item_ids:
        return jsonify([])
    found = Vote.query.filter(
        Vote.review_item_id.in_(item_ids), Vote.user_id == user.id
    ).all()
    return jsonify([payload(v) for v in sorted(found, key=lambda v: v.id)])


@bp.route("/items/<int:item_id>/vote", methods=["PUT"])
def vote_put(item_id: int):
    user = coder()
    item = item_or_404(item_id)
    if not _votes_open(item.cut, user):
        raise ValueError("The vote is not open.")
    if item not in open_items(item.cut):
        raise ValueError("that item is not on the ballot")
    body = request.get_json() or {}
    choice = VoteChoice(body.get("choice"))
    if choice is VoteChoice.Change:
        raise ValueError("The ballot takes no opinion of your own: pick the closest option.")
    if choice is VoteChoice.Opinion and not _on_item(item, body.get("value")):
        raise ValueError(
            "The ballot has changed since this page was loaded, and that option is no "
            "longer on this item. Reload the page and vote again."
        )

    vote = Vote.query.filter_by(review_item_id=item.id, user_id=user.id).first()
    if vote is None:
        vote = Vote(review_item_id=item.id, user_id=user.id)
        db.session.add(vote)
    vote.choice = choice
    vote.value = body.get("value")
    vote.reason = body.get("reason")
    db.session.commit()
    return jsonify(payload(vote))


@bp.route("/items/<int:item_id>/vote", methods=["DELETE"])
def vote_delete(item_id: int):
    """A second tap on the pick takes the coder's own vote back (R-0965)."""
    user = coder()
    item = item_or_404(item_id)
    if not _votes_open(item.cut, user):
        raise ValueError("The vote is not open.")
    Vote.query.filter_by(review_item_id=item.id, user_id=user.id).delete()
    db.session.commit()
    return "", 204


def _on_item(item: Item, value) -> bool:
    """Whether a coder's version by that coding is still on the item: a join or
    a split may have moved it since the coder's page was loaded."""
    coding_id = (value or {}).get("coding_id")
    return coding_id in human_codings(item.cut) and any(
        o["coding_id"] == coding_id for o in item.opinions or []
    )


def _votes_open(cut, user) -> bool:
    """Open to every coder from the vote's opening until the cut is ratified,
    and to Patrick alone on the built ballot before that."""
    if cut.ratified_at is not None:
        return False
    return cut.vote_opened_at is not None or checks_ballot(cut, user)


@bp.route("/tallies")
def tally_index():
    """What the meeting screen reads: the counts per choice, and every vote
    with the name of the coder who cast it. The meeting is where names appear
    for the first time (R-0252). `picked_coding_id` leads the option every
    voter picked, on an item that needs no choice of the room (R-1021)."""
    admin()
    cut = cut_or_404(request.args.get("cut_id", type=int) or 0)
    rows = Item.query.filter_by(cut_id=cut.id).all()
    # Initials for everyone, the reader too, as on the versions the coders
    # wrote: the room reads this screen together (R-0342).
    names = {user.id: initials(user) for user in User.query.all()}
    picks = decision.picked(cut)
    return jsonify(
        [
            {
                "review_item_id": item.id,
                "picked_coding_id": picks.get(item.id),
                "counts": _counts(item),
                "votes": [
                    {
                        "user_id": vote.user_id,
                        "name": names.get(vote.user_id, "someone"),
                        "choice": vote.choice.value,
                        "value": vote.value,
                        "reason": vote.reason,
                    }
                    for vote in sorted(item.votes, key=lambda v: v.id)
                ],
            }
            for item in sorted(rows, key=lambda i: i.id)
        ]
    )


def _counts(item: Item) -> dict:
    counts = {choice.value: 0 for choice in VoteChoice}
    for vote in item.votes:
        counts[vote.choice.value] += 1
    return counts
