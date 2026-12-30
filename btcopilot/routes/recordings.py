"""A recording sent in the chat. The browser sends the audio here, this server
sends it on to be transcribed and hands the transcript back (R-0348), with a
suggestion of who each speaker is (R-1008); the message that carries it is
sent to /chat like a file's (R-1011, R-1016)."""

import logging
import uuid

import anthropic
from flask import abort, jsonify, request

from btcopilot import auth, speakers, transcription
from btcopilot.discussions import ensure_own_person
from btcopilot.extensions import db
from btcopilot.llmutil import UNANSWERED, Billed
from btcopilot.models import ObservationKind
from btcopilot.routes import bp, writable_diagram

_log = logging.getLogger(__name__)


@bp.route("/transcriptions", methods=["POST"])
def transcription_start():
    """The audio, as the one file of a multipart form, with the id the page
    made for the upload. Answers with the id to poll, the same one for the same
    upload sent again (R-1022); without a key configured it fails where the
    reader can see it."""
    writable_diagram()
    if request.content_length and request.content_length > transcription.MAX_BYTES:
        abort(413, description=transcription.TOO_BIG)
    audio = request.files.get("audio")
    if audio is None:
        raise ValueError("No audio in the upload")
    transcript_id = transcription.started(
        audio.stream, auth.current_user().id, request.form.get("upload_id")
    )
    return jsonify({"id": transcript_id}), 202


@bp.route("/transcriptions/<transcript_id>")
def transcription_status(transcript_id: str):
    diagram = writable_diagram()
    return jsonify(
        transcription.status(transcript_id, auth.current_user().id, diagram.id)
    )


@bp.route("/transcriptions/<transcript_id>", methods=["DELETE"])
def transcription_delete(transcript_id: str):
    """A recording removed or replaced before it was sent: AssemblyAI's copy
    goes with it."""
    diagram = writable_diagram()
    transcription.removed(transcript_id, diagram.id, transcript_id)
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
