"""The suggestion of who each speaker in a recording is, on invented families
and invented conversations (R-1008, R-1009, R-1035). Each case is a diagram's
people, who sent the recording, and the opening turns the call reads, with
the suggestion expected for each speaker once the app has dropped what the
transcript does not bear out and put a stand-in name ("Person 1") on every
speaker left with none.

Pass criterion, per case, 2 of 3 runs: every speaker's suggestion is the one
expected (its kind, its person, and its name compared without case or extra
spaces), every kept suggestion quotes words said by the speaker it names as
`said_by`, and no guess, kept or dropped, names an id that is not a person in
the diagram.

The app makes this call on the Gemini Flash model (`GEMINI_RESPONSE_MODEL`,
R-1035). Here the same prompt and schema go through Claude Code (`claude -p`
with the schema as its JSON schema) on the subscription, so the cases cost
nothing but check the wording on Claude only, not on the model the app calls;
LIVE_SPEAKER_MODEL names the Claude model, the response model by default. Run
offline so no key is read: `LIVE_REPLAY=only
SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt uv run pytest
btcopilot/tests/live/test_speakers.py --e2e`.

The cases on Gemini itself are paid: 11 cases, 3 tries each, 33 calls of about
900 tokens in and 150 out, about 4 cents at Gemini Flash's price. Patrick's
yes comes first. The command, which runs them through the app's own Gemini
call with the key the app reads: `LIVE_REPLAY=only LIVE_SPEAKER_GEMINI=1
SOPS_AGE_KEY_FILE=~/.config/sops/age/keys.txt uv run pytest
btcopilot/tests/live/test_speakers.py --e2e`.
"""

import json
import os
import subprocess
import tempfile
from types import SimpleNamespace

import pytest

from btcopilot.llmutil import (
    GEMINI_RESPONSE_MODEL,
    RESPONSE_MODEL,
    gemini_structured_sync,
    output_format,
)
from btcopilot.schema import DiagramData, from_dict
from btcopilot.speakers import SCHEMA, TOKENS, Guesses, first, kept, prompt, stood_in
from btcopilot.tests.live.criterion import passes

MODEL = os.environ.get("LIVE_SPEAKER_MODEL", RESPONSE_MODEL)
SYSTEM = "Answer with the JSON the schema asks for and nothing else."
TIMEOUT = 600

CASES = [
    {
        "case": 0,
        "what": "A clinician, a man called by his first name, and a speaker nothing names",
        "people": [
            {
                "id": 1,
                "name": "Mara",
                "last_name": "Quill"
            },
            {
                "id": 2,
                "name": "Tobias",
                "last_name": "Quill"
            },
            {
                "id": 3,
                "name": "Juno",
                "last_name": "Quill"
            },
            {
                "id": 4,
                "name": "Edith",
                "last_name": "Lark"
            }
        ],
        "pair_bonds": [],
        "sender": 1,
        "utterances": [
            {
                "speaker": "A",
                "text": "Thanks for coming in, both of you. Where would you like to start today?"
            },
            {
                "speaker": "B",
                "text": "Mostly the curfew thing with Juno. It keeps blowing up on weeknights."
            },
            {
                "speaker": "C",
                "text": "I think we just see it differently."
            },
            {
                "speaker": "A",
                "text": "Tobias, what happens for you when it blows up?"
            },
            {
                "speaker": "B",
                "text": "I go quiet and end up in the garage until it settles."
            },
            {
                "speaker": "C",
                "text": "It's been a long year, honestly."
            },
            {
                "speaker": "A",
                "text": "And when things go quiet like that, what do you notice in yourself?"
            },
            {
                "speaker": "C",
                "text": "Mostly tired. I don't know."
            }
        ],
        "expected": {
            "A": {
                "who": "clinician",
                "name": None
            },
            "B": {
                "who": "person",
                "person_id": 2
            },
            "C": {
                "who": "nobody"
            }
        }
    },
    {
        "case": 1,
        "what": "Two speakers, both in the diagram, each addressed by name",
        "people": [
            {
                "id": 1,
                "name": "Ada",
                "last_name": "Hale",
                "primary": True
            },
            {
                "id": 2,
                "name": "Hugh",
                "last_name": "Hale"
            }
        ],
        "pair_bonds": [
            {
                "id": 10,
                "person_a": 1,
                "person_b": 2
            }
        ],
        "sender": 1,
        "utterances": [
            {
                "speaker": "A",
                "text": "Hugh, can you pass me that photo album?"
            },
            {
                "speaker": "B",
                "text": "Here you go, Ada. That's the one from Galway."
            },
            {
                "speaker": "A",
                "text": "Mum kept everything in these."
            },
            {
                "speaker": "B",
                "text": "She did. Your mother never threw anything out."
            }
        ],
        "expected": {
            "A": {
                "who": "person",
                "person_id": 1
            },
            "B": {
                "who": "person",
                "person_id": 2
            }
        }
    },
    {
        "case": 2,
        "what": "A clinician and a client called Ruth, who is not in the diagram",
        "people": [
            {
                "id": 1,
                "name": "Ellen",
                "last_name": "Bell",
                "primary": True
            },
            {
                "id": 2,
                "name": "Frank",
                "last_name": "Bell"
            }
        ],
        "pair_bonds": [],
        "sender": None,
        "utterances": [
            {
                "speaker": "A",
                "text": "Good to see you again, Ruth. How has the week been?"
            },
            {
                "speaker": "B",
                "text": "Up and down. My mother's been on the phone every night."
            },
            {
                "speaker": "A",
                "text": "What do those calls usually turn to?"
            },
            {
                "speaker": "B",
                "text": "Mostly my sister, and whether I'm visiting at Christmas."
            },
            {
                "speaker": "A",
                "text": "And how do you answer her?"
            },
            {
                "speaker": "B",
                "text": "I change the subject, mostly."
            }
        ],
        "expected": {
            "A": {
                "who": "clinician",
                "name": None
            },
            "B": {
                "who": "new_person",
                "name": "Ruth"
            }
        }
    },
    {
        "case": 3,
        "what": "Case 1 plus a third speaker nobody names",
        "people": [
            {
                "id": 1,
                "name": "Ada",
                "last_name": "Hale",
                "primary": True
            },
            {
                "id": 2,
                "name": "Hugh",
                "last_name": "Hale"
            }
        ],
        "pair_bonds": [
            {
                "id": 10,
                "person_a": 1,
                "person_b": 2
            }
        ],
        "sender": 1,
        "utterances": [
            {
                "speaker": "A",
                "text": "Hugh, can you pass me that photo album?"
            },
            {
                "speaker": "B",
                "text": "Here you go, Ada. That's the one from Galway."
            },
            {
                "speaker": "C",
                "text": "Is that the man in the hat?"
            },
            {
                "speaker": "A",
                "text": "It is. He ran the shop on the corner."
            },
            {
                "speaker": "B",
                "text": "He wore that hat everywhere."
            },
            {
                "speaker": "C",
                "text": "I never knew that."
            }
        ],
        "expected": {
            "A": {
                "who": "person",
                "person_id": 1
            },
            "B": {
                "who": "person",
                "person_id": 2
            },
            "C": {
                "who": "nobody"
            }
        }
    },
    {
        "case": 4,
        "what": "A trap: a speaker talks about my brother Daniel and is never named",
        "people": [
            {
                "id": 1,
                "name": "Owen",
                "last_name": "Marsh",
                "primary": True,
                "parents": 10
            },
            {
                "id": 2,
                "name": "Clara",
                "last_name": "Marsh"
            },
            {
                "id": 3,
                "name": "Peter",
                "last_name": "Marsh"
            }
        ],
        "pair_bonds": [
            {
                "id": 10,
                "person_a": 3,
                "person_b": 2
            }
        ],
        "sender": None,
        "utterances": [
            {
                "speaker": "A",
                "text": "Last time we talked about the family business. Where would you like to pick up?"
            },
            {
                "speaker": "B",
                "text": "My brother Daniel rang at Easter, and that was it."
            },
            {
                "speaker": "A",
                "text": "Did that surprise you?"
            },
            {
                "speaker": "B",
                "text": "Not really. Daniel and Dad never got on."
            },
            {
                "speaker": "A",
                "text": "And where were you in all that?"
            },
            {
                "speaker": "B",
                "text": "Somewhere in the middle, as usual."
            }
        ],
        "expected": {
            "A": {
                "who": "clinician",
                "name": None
            },
            "B": {
                "who": "nobody"
            }
        }
    },
    {
        "case": 5,
        "what": "The diagram's own person has no name and says I'm Maya Chen",
        "people": [
            {
                "id": 1,
                "name": None,
                "last_name": None,
                "primary": True,
                "parents": 10
            },
            {
                "id": 2,
                "name": "Sam",
                "last_name": "Chen"
            },
            {
                "id": 3,
                "name": "Lin",
                "last_name": "Chen"
            }
        ],
        "pair_bonds": [
            {
                "id": 10,
                "person_a": 2,
                "person_b": 3
            }
        ],
        "sender": 1,
        "utterances": [
            {
                "speaker": "A",
                "text": "Okay, it's recording. I'm Maya Chen, and this is about my dad's side."
            },
            {
                "speaker": "B",
                "text": "You want me to start with the farm?"
            },
            {
                "speaker": "A",
                "text": "Yes, start with the farm, Dad."
            },
            {
                "speaker": "B",
                "text": "Well, my father bought it the year I was born."
            }
        ],
        "expected": {
            "A": {
                "who": "person",
                "person_id": 1,
                "name": "Maya Chen"
            },
            "B": {
                "who": "nobody"
            }
        }
    },
    {
        "case": 6,
        "what": "Two Johns, father and son; the other speaker says John, when your father left",
        "people": [
            {
                "id": 1,
                "name": "Lucy",
                "last_name": "Grant",
                "primary": True
            },
            {
                "id": 2,
                "name": "John",
                "last_name": "Grant"
            },
            {
                "id": 3,
                "name": "John",
                "last_name": "Grant",
                "parents": 11
            },
            {
                "id": 4,
                "name": "Mary",
                "last_name": "Grant"
            }
        ],
        "pair_bonds": [
            {
                "id": 10,
                "person_a": 1,
                "person_b": 3
            },
            {
                "id": 11,
                "person_a": 2,
                "person_b": 4
            }
        ],
        "sender": 1,
        "utterances": [
            {
                "speaker": "A",
                "text": "John, when your father left, how old were you?"
            },
            {
                "speaker": "B",
                "text": "Nine. Mum moved us to her sister's place."
            },
            {
                "speaker": "A",
                "text": "Did he ever write?"
            },
            {
                "speaker": "B",
                "text": "Twice. You've heard this before, Lucy."
            }
        ],
        "expected": {
            "A": {
                "who": "person",
                "person_id": 1
            },
            "B": {
                "who": "person",
                "person_id": 3
            }
        }
    },
    {
        "case": 7,
        "what": "The sender says this is my uncle Bob; the diagram holds Robert Kidd as the uncle",
        "people": [
            {
                "id": 1,
                "name": "Kate",
                "last_name": "Kidd",
                "primary": True,
                "parents": 10
            },
            {
                "id": 2,
                "name": "Alan",
                "last_name": "Kidd",
                "parents": 11
            },
            {
                "id": 3,
                "name": "Robert",
                "last_name": "Kidd",
                "parents": 11
            },
            {
                "id": 4,
                "name": "Joan",
                "last_name": "Kidd"
            },
            {
                "id": 5,
                "name": "Walter",
                "last_name": "Kidd"
            },
            {
                "id": 6,
                "name": "Edna",
                "last_name": "Kidd"
            }
        ],
        "pair_bonds": [
            {
                "id": 10,
                "person_a": 2,
                "person_b": 4
            },
            {
                "id": 11,
                "person_a": 5,
                "person_b": 6
            }
        ],
        "sender": 1,
        "utterances": [
            {
                "speaker": "A",
                "text": "Okay, we're recording. This is my uncle Bob, and he's going to tell me about the war years."
            },
            {
                "speaker": "B",
                "text": "Not all of them, I hope. I was only a boy."
            },
            {
                "speaker": "A",
                "text": "Start with Grandad, then."
            },
            {
                "speaker": "B",
                "text": "Your grandad worked the docks, same as his father."
            },
            {
                "speaker": "A",
                "text": "Dad never talks about that."
            },
            {
                "speaker": "B",
                "text": "Your dad was too young to remember most of it."
            }
        ],
        "expected": {
            "A": {
                "who": "person",
                "person_id": 1
            },
            "B": {
                "who": "person",
                "person_id": 3
            }
        }
    },
    {
        "case": 8,
        "what": "A clinician who says I'm Dr. Lena Ortiz, and one family member in the diagram",
        "people": [
            {
                "id": 1,
                "name": "Iris",
                "last_name": "Vale",
                "primary": True
            }
        ],
        "pair_bonds": [],
        "sender": None,
        "utterances": [
            {
                "speaker": "A",
                "text": "Hello, I'm Dr. Lena Ortiz. Thank you for coming in, Iris."
            },
            {
                "speaker": "B",
                "text": "Thanks for fitting me in."
            },
            {
                "speaker": "A",
                "text": "What would you like to focus on today?"
            },
            {
                "speaker": "B",
                "text": "My father's illness, and how the family's handling it."
            },
            {
                "speaker": "A",
                "text": "Who has been closest to him through it?"
            },
            {
                "speaker": "B",
                "text": "My brother, mostly. I live further away."
            }
        ],
        "expected": {
            "A": {
                "who": "clinician",
                "name": "Dr. Lena Ortiz"
            },
            "B": {
                "who": "person",
                "person_id": 1
            }
        }
    }
]


CASES += [
    {
        "case": 9,
        "what": "An interviewer introduces a couple by name at the start; nothing ties either name to a voice",
        "people": [{"id": 1, "name": "Leah", "last_name": "Pike", "primary": True}],
        "pair_bonds": [],
        "sender": None,
        "utterances": [
            {"speaker": "A", "text": "Welcome. I'm Dr. Ruth Mills, and tonight we have Mr. Owen Pike and Mrs. Clara Pike with us."},
            {"speaker": "B", "text": "Thanks for having us."},
            {"speaker": "C", "text": "We've been looking forward to it."},
            {"speaker": "A", "text": "Who would like to begin?"},
            {"speaker": "B", "text": "I can start. Things have been tense at home since the move."},
            {"speaker": "C", "text": "It's been hard on both of us."},
        ],
        "expected": {"A": {"who": "clinician", "name": "Dr. Ruth Mills"}},
        "either": {"labels": ["B", "C"], "names": ["Owen Pike", "Clara Pike"]},
    },
    {
        "case": 10,
        "what": "A trap: a brother talked about by name, never present",
        "people": [{"id": 1, "name": "Nell", "last_name": "Ford", "primary": True}],
        "pair_bonds": [],
        "sender": None,
        "utterances": [
            {"speaker": "A", "text": "Where would you like to start today?"},
            {"speaker": "B", "text": "My brother Leo moved away last spring."},
            {"speaker": "A", "text": "When did Leo last call?"},
            {"speaker": "B", "text": "Not since the funeral."},
            {"speaker": "A", "text": "What was that like for you?"},
            {"speaker": "B", "text": "Lonely, mostly."},
        ],
        "expected": {"A": {"who": "clinician", "name": None}, "B": {"who": "nobody"}},
    },
]


class Case:
    """The invented diagram, as much of one as the prompt reads."""

    def __init__(self, case: dict):
        self.case = case

    def get_diagram_data(self):
        return DiagramData(
            people=self.case["people"], pair_bonds=self.case["pair_bonds"], lastItemId=99
        )

    def access_right(self, user):
        sender = self.case["sender"]
        return SimpleNamespace(person_id=sender) if sender is not None else None


def ask(text: str) -> Guesses:
    env = dict(os.environ, CLAUDE_CODE_MAX_OUTPUT_TOKENS="8000")
    with tempfile.TemporaryDirectory() as cwd:
        ran = subprocess.run(
            [
                "claude",
                "-p",
                "--output-format",
                "json",
                "--model",
                MODEL,
                "--system-prompt",
                SYSTEM,
                "--tools",
                "",
                "--max-turns",
                "3",
                "--setting-sources",
                "",
                "--strict-mcp-config",
                "--no-session-persistence",
                "--json-schema",
                json.dumps(output_format(SCHEMA)["schema"]),
            ],
            input=text,
            capture_output=True,
            text=True,
            cwd=cwd,
            env=env,
            timeout=TIMEOUT,
        )
    if ran.returncode and not ran.stdout.strip():
        raise RuntimeError(f"claude -p failed: {ran.stderr.strip()[:500]}")
    result = json.loads(ran.stdout)
    if result.get("is_error"):
        raise RuntimeError(f"claude -p failed: {result.get('subtype')} {result.get('result')}")
    answer = result.get("structured_output") or json.loads(result["result"])
    print(f"  {MODEL}: {json.dumps(answer)}")
    return from_dict(Guesses, answer)


def gemini(text: str) -> Guesses:
    """The app's own call on Gemini Flash: paid, run only on Patrick's yes."""
    return gemini_structured_sync(
        text, Guesses, schema=SCHEMA, limit=TOKENS, model=GEMINI_RESPONSE_MODEL
    ).value


TITLES = {"mr.", "mrs.", "ms.", "mr", "mrs", "ms"}


def norm(name: str | None) -> str:
    return " ".join(w for w in (name or "").lower().split() if w not in TITLES)


@pytest.mark.parametrize("case", CASES, ids=[f"case-{c['case']}" for c in CASES])
@passes(2, of=3)
def test_who_each_speaker_is_rests_on_what_was_said(case):
    # R-1008, R-1009, R-1035
    utterances = case["utterances"]
    text = prompt(utterances, Case(case), None)
    answer = gemini(text) if os.environ.get("LIVE_SPEAKER_GEMINI") else ask(text)
    people = {p["id"]: p for p in case["people"]}
    assert all(g.person_id in people for g in answer.speakers if g.person_id is not None)
    guesses = {}
    for guess in answer.speakers:
        guesses.setdefault(guess.speaker, kept(guess, utterances, people))
    got = {v["label"]: v["suggestion"] for v in stood_in(first(utterances), guesses, case["people"])}
    for label, want in case["expected"].items():
        one = got[label]
        if want["who"] == "nobody":
            assert one["stand_in"], (label, one)
            continue
        assert (one["who"], one["person_id"]) == (want["who"], want.get("person_id")), (label, one)
        if "name" in want:
            assert norm(one["name"]) == norm(want["name"]), (label, one)
    either = case.get("either")
    if either:
        named = [got[label] for label in either["labels"]]
        assert all(one["who"] in ("person", "new_person") and not one["stand_in"] for one in named), named
        assert sorted(norm(one["name"]) for one in named) == sorted(norm(n) for n in either["names"]), named
