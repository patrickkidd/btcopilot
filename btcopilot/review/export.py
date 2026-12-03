"""The ground truth the harness reads, written out when a cut is ratified.

One file per cut, beside the export the training app already writes and in the
same shape, so the scorer needs no second reader.
"""

import json
from pathlib import Path

from flask import current_app

from btcopilot.review import adapter
from btcopilot.review.groundtruth import COLLECTION, extras
from btcopilot.review.models import Item, ReviewStatus

FILENAME = "gt_review_cut_{cut_id}.json"


def path_for(cut) -> Path:
    folder = Path(current_app.instance_path)
    folder.mkdir(parents=True, exist_ok=True)
    return folder / FILENAME.format(cut_id=cut.id)


#: What the ratified record is made of: what the room decided, and what every
#: coder had already read the same way. An item left unresolved is kept as data
#: and is not in it (R-0250).
RATIFIED = (ReviewStatus.Decided, ReviewStatus.Agreed)


def ratified_record(cut) -> dict:
    """This cut's entries in the ground truth diagram of its original diagram:
    what the meeting decided and what every coder agreed on, each read by its
    own kind [Oracle: R-0986]."""
    found = {collection: [] for collection in COLLECTION.values()}
    case = adapter.diagram_of(cut.diagram_id)
    if case.ground_truth_diagram_id is None:
        return found
    data = adapter.record_of(adapter.diagram_of(case.ground_truth_diagram_id))
    items = Item.query.filter_by(cut_id=cut.id).all()
    taken = {str(i.item_id) for i in items if i.item_id is not None}
    wanted = {
        (item.item_kind, number)
        for item in items
        if item.status in RATIFIED and item.item_id is not None
        for number in [str(item.item_id), *extras(item, taken)]
    }
    for kind, collection in COLLECTION.items():
        found[collection] = [
            entry
            for entry in data.get(collection) or []
            if (kind, str(entry.get("id"))) in wanted
        ]
    return found


def cases(cut) -> list[dict]:
    statements = adapter.statements_between(
        cut.diagram_id, cut.start_statement_id, cut.end_statement_id
    )
    last = statements[-1] if statements else None
    return [
        {
            "statement_id": last.id if last else None,
            "cut_id": cut.id,
            "statement_text": last.text if last else None,
            "speaker_name": (
                last.speaker.name if last and last.speaker else None
            ),
            "discussion_context": "\n".join(
                f"{s.speaker.name if s.speaker else 'Unknown'}: {s.text}"
                for s in statements
            ),
            "gt_extraction": ratified_record(cut),
        }
    ]


def write(cut) -> Path:
    path = path_for(cut)
    path.write_text(json.dumps(cases(cut), indent=2, default=str))
    return path
