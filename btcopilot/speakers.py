"""Who each speaker in a recording seems to be, from what was said: one model
call suggests a person in the diagram, the clinician or a new person, with the
name heard and the words it rests on; a suggestion whose words are not in the
transcript, or that names no one in the diagram, is dropped, and every speaker
with none goes under a stand-in name. The person picks, the suggestion only
puts a pick first (R-1008, R-1009, R-1035)."""

import enum
import itertools
import uuid
from dataclasses import dataclass, field

from btcopilot import coverage, prompts, profile
from btcopilot.llmutil import GEMINI_RESPONSE_MODEL
from btcopilot.metered import Metered
from btcopilot.models import Diagram, TokenMeter
from btcopilot.models.modelcall import Purpose
from btcopilot.schema import DiagramData
from btcopilot.transcription import full_name

# Each speaker's opening turns the model reads; who someone is is said early.
FIRST_TURNS = 6
TOKENS = 8000


class Who(enum.StrEnum):
    Person = "person"
    NewPerson = "new_person"
    Clinician = "clinician"
    Nobody = "nobody"


@dataclass
class Guess:
    speaker: str
    who: Who
    person_id: int | None
    because: str
    said_by: str
    name: str | None = None


@dataclass
class Guesses:
    speakers: list[Guess]
    names_heard: list[str] = field(default_factory=list)


SCHEMA = {
    "type": "object",
    "properties": {
        "speakers": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "speaker": {"type": "string"},
                    "who": {"type": "string", "enum": [w.value for w in Who]},
                    "person_id": {"anyOf": [{"type": "integer"}, {"type": "null"}]},
                    "because": {"type": "string"},
                    "said_by": {"type": "string"},
                    "name": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                },
                "required": [
                    "speaker",
                    "who",
                    "person_id",
                    "because",
                    "said_by",
                    "name",
                ],
            },
        },
        "names_heard": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["speakers", "names_heard"],
}


def first(utterances: list[dict]) -> list[dict]:
    """Each voice with the first thing it said, in the order they first speak."""
    found: dict[str, dict] = {}
    for utterance in utterances:
        found.setdefault(
            utterance["speaker"],
            {"label": utterance["speaker"], "said": utterance["text"]},
        )
    return list(found.values())


def opening(utterances: list[dict]) -> list[dict]:
    """The transcript cut to each speaker's first FIRST_TURNS utterances, in
    the order they were said."""
    seen: dict[str, int] = {}
    kept = []
    for utterance in utterances:
        seen[utterance["speaker"]] = seen.get(utterance["speaker"], 0) + 1
        if seen[utterance["speaker"]] <= FIRST_TURNS:
            kept.append(utterance)
    return kept


def prompt(utterances: list[dict], diagram: Diagram, user) -> str:
    """The suggestion call's prompt: the instruction, the diagram's people,
    who the user is in it, and the opening of the transcript."""
    data = diagram.get_diagram_data()
    roles = coverage.roles(data)
    people = "\n".join(
        f"{p['id']}: {full_name(p) or 'no name'}"
        + (f", {roles[p['id']]}" if p["id"] in roles else "")
        for p in data.people
    )
    mine = profile.person_of(user, diagram)
    me = next((p for p in data.people if p["id"] == mine), None)
    sender = (
        f"The user who sent the recording is {me['id']}: {full_name(me)}."
        if me
        else "The user who sent the recording is no one in the diagram."
    )
    lines = "\n".join(f"{u['speaker']}: {u['text']}" for u in opening(utterances))
    return (
        f"{prompts.files().fragment('speakers')}\n\n"
        f"People in the diagram:\n{people or 'none yet'}\n\n"
        f"{sender}\n\n"
        f"Speaker labels: {', '.join(v['label'] for v in first(utterances))}\n\n"
        f"The transcript's opening turns:\n{lines}"
    )


def kept(guess: Guess, utterances: list[dict], people: dict[int, dict]) -> dict | None:
    """A guess the transcript bears out, as the page takes it, or None: a
    name only for a new person, the clinician, or a person the diagram has
    no name for."""
    if guess.who is Who.Nobody:
        return None
    if guess.who is Who.Person and guess.person_id not in people:
        return None
    quoted = guess.because.strip()
    said_by = next(
        (
            u["speaker"]
            for u in sorted(utterances, key=lambda u: u["speaker"] != guess.said_by)
            if quoted and quoted in u["text"]
        ),
        None,
    )
    if said_by is None:
        return None
    name = (guess.name or "").strip() or None
    if guess.who is Who.Person and full_name(people[guess.person_id]).strip():
        name = None
    if guess.who is Who.NewPerson and name is None:
        return None
    return {
        "who": guess.who.value,
        "person_id": guess.person_id if guess.who is Who.Person else None,
        "name": name,
        "because": quoted,
        "said_by": said_by,
        "stand_in": False,
    }


def stood_in(
    voices: list[dict], guesses: dict[str, dict | None], people: list[dict]
) -> list[dict]:
    """Every voice with its suggestion; one with none is a new person under
    "Person 1", "Person 2", in the order they first speak, skipping a number
    a person in the diagram is already named (R-1035)."""
    taken = {full_name(p).strip() for p in people}
    numbers = (f"Person {n}" for n in itertools.count(1) if f"Person {n}" not in taken)
    return [
        dict(
            voice,
            suggestion=guesses.get(voice["label"])
            or {
                "who": Who.NewPerson.value,
                "person_id": None,
                "name": next(numbers),
                "because": None,
                "said_by": None,
                "stand_in": True,
            },
        )
        for voice in voices
    ]


def heard(names: list[str], utterances: list[dict]) -> list[str]:
    """The names the model heard that the transcript says, once each."""
    said = " ".join(u["text"] for u in utterances).casefold()
    stripped = (n.strip() for n in names)
    return list(dict.fromkeys(n for n in stripped if n and n.casefold() in said))


def suggested(utterances: list[dict], diagram: Diagram, user) -> dict:
    """{voices: [{label, said, suggestion}] for every voice, names_heard}. One
    structured call on the Gemini Flash model, charged to the person as a
    file's read is."""
    voices = first(utterances)
    if not voices:
        return {"voices": [], "names_heard": []}
    meter = Metered(user.id, diagram.id, uuid.uuid4().hex, Purpose.Transcribe)
    try:
        answer = meter.structured(
            prompt(utterances, diagram, user),
            Guesses,
            SCHEMA,
            TOKENS,
            model=GEMINI_RESPONSE_MODEL,
        )
    finally:
        TokenMeter.charge(user.id, meter.spent)
    people = diagram.get_diagram_data().people
    found = {p["id"]: p for p in people}
    guesses: dict[str, dict | None] = {}
    for guess in answer.speakers:
        if guess.speaker not in guesses:
            guesses[guess.speaker] = kept(guess, utterances, found)
    return {
        "voices": stood_in(voices, guesses, people),
        "names_heard": heard(answer.names_heard, utterances),
    }


def unnamed(data: DiagramData) -> list[int]:
    """The people the page must ask a name for: no first or last name, or the
    diagram's own person still under the placeholder (R-1035)."""
    own = profile.own(data)
    return [
        p["id"]
        for p in data.people
        if not full_name(p).strip()
        or (
            own is not None
            and p["id"] == own["id"]
            and p.get("name") == profile.PLACEHOLDER_NAME
            and not (p.get("last_name") or "").strip()
        )
    ]
