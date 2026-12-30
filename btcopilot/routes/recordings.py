"""A recording sent in the chat. The browser sends the audio here piece by
piece, where it is kept until the message carrying it is sent (R-1022); this
server sends it on to be transcribed and hands the transcript back (R-0348),
with a suggestion of who each speaker is (R-1008); the message that carries
it is sent to /chat like a file's (R-1011, R-1016)."""

import logging
import uuid

import anthropic
from flask import jsonify, request
from werkzeug.exceptions import RequestEntityTooLarge

from btcopilot import auth, speakers, transcription, unsent
from btcopilot.discussions import ensure_own_person
from btcopilot.extensions import db
from btcopilot.llmutil import UNANSWERED, Billed
from btcopilot.models import ObservationKind, UnsentRecording
from btcopilot.routes import asked_diagram, bp, require_write_access, writable_diagram

_log = logging.getLogger(__name__)

READ_BYTES = 64 * 1024


@bp.route("/recordings", methods=["POST"])
def recording_create():
    """A recording kept here from its first second until it is sent (R-1022)."""
    diagram = writable_diagram()
    body = request.get_json(silent=True) or {}
    unknown = set(body) - {"file_name"}
    if unknown:
        raise ValueError(f"Unknown recording field(s): {', '.join(sorted(unknown))}")
    row = unsent.made(auth.current_user().id, diagram, body.get("file_name"))
    return jsonify(unsent.payload(row)), 201


@bp.route("/recordings")
def recording_list():
    """The user's own unsent recordings on the diagram, on every device of
    theirs, expired ones included; a row with no sound is no recording
    (R-1022)."""
    diagram = asked_diagram()
    rows = (
        UnsentRecording.query.filter_by(
            user_id=auth.current_user().id, diagram_id=diagram.id
        )
        .filter(UnsentRecording.bytes > 0)
        .order_by(UnsentRecording.id)
        .all()
    )
    return jsonify([unsent.payload(row) for row in rows])


@bp.route("/recordings/<int:row_id>")
def recording_get(row_id: int):
    return jsonify(unsent.payload(unsent.read(unsent.mine(row_id))))


@bp.route("/recordings/<int:row_id>/parts", methods=["POST"])
def recording_part(row_id: int):
    """A new part, for a recorder that starts again after a crash (R-1057)."""
    row = unsent.mine(row_id, lock=True)
    require_write_access(row.diagram)
    return jsonify(unsent.payload(unsent.parted(row))), 201


def sent_piece() -> bytes:
    """The request's body, never more of it than the largest piece. The token
    check has opened the stream by now, so Flask's own limit comes too late."""
    if (request.content_length or 0) > unsent.PIECE_BYTES:
        raise RequestEntityTooLarge(transcription.TOO_BIG)
    data = bytearray()
    while chunk := request.stream.read(READ_BYTES):
        data += chunk
        if len(data) > unsent.PIECE_BYTES:
            raise RequestEntityTooLarge(transcription.TOO_BIG)
    return bytes(data)


@bp.route("/recordings/<int:row_id>/audio/<int:number>", methods=["PUT"])
def recording_piece(row_id: int, number: int):
    """Piece `number` of the part `?part=` names, in order; a repeat changes
    nothing, and one past the next is a 409 with the row (R-1022)."""
    # a slow upload holds no database connection and no row
    db.session.commit()
    data = sent_piece()
    row = unsent.mine(row_id, lock=True)
    require_write_access(row.diagram)
    if number < 1:
        raise ValueError("Pieces are numbered from 1")
    part = int(request.args.get("part", 1))
    return jsonify(unsent.payload(unsent.appended(row, part, number, data)))


@bp.route("/recordings/<int:row_id>", methods=["PATCH"])
def recording_update(row_id: int):
    row = unsent.mine(row_id, lock=True)
    require_write_access(row.diagram)
    return jsonify(unsent.payload(unsent.changed(row, request.get_json())))


@bp.route("/recordings/<int:row_id>", methods=["DELETE"])
def recording_delete(row_id: int):
    row = unsent.mine(row_id, lock=True)
    require_write_access(row.diagram)
    unsent.removed(row)
    return "", 204


@bp.route("/recordings/voices", methods=["POST"])
def recording_voices():
    """What the person is shown when saying who is who: each voice in the
    transcript with the first thing it said, and who it seems to be, and the
    people in the diagram with no name, whom the page asks a name for. A model
    call that fails is written down, and every voice goes under a stand-in
    name (R-1022, R-1035). The diagram's own person is there first, so no
    speaker added as someone new becomes the one the diagram is about
    (R-0934)."""
    diagram = writable_diagram()
    ensure_own_person(diagram)
    db.session.commit()
    utterances = request.get_json()["utterances"]
    unnamed = speakers.unnamed(diagram.get_diagram_data())
    try:
        return jsonify(
            speakers.suggested(utterances, diagram, auth.current_user())
            | {"unnamed_person_ids": unnamed}
        )
    except (Billed, anthropic.AnthropicError, *UNANSWERED) as failed:
        _log.exception("The speakers of a recording go without a suggestion")
        transcription.recorded(
            diagram.id,
            uuid.uuid4().hex,
            {
                "error": f"{type(failed).__name__}: {failed}",
                "reason": f"speaker suggestion: {type(failed).__name__}",
            },
            ObservationKind.TurnFailed,
        )
        return jsonify(
            voices=speakers.stood_in(
                speakers.first(utterances), {}, diagram.get_diagram_data().people
            ),
            unnamed_person_ids=unnamed,
            names_heard=[],
        )
