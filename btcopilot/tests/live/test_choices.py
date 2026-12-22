"""The prompt that writes the open vote's text, on an invented cut of the
stand-in family: four items as the open vote shows them, each box worded as the
screen words it and lettered as the server letters it.

The call is the app's own: the choices prompt, sent through gemini_structured
on the writer the app uses, as Metered.structured does for the worker's job.
It is not replayed: the replay store's structured stand-in takes no effort, so
run it on the subscription, which costs nothing:

    BTCOPILOT_MODEL_PROVIDER=subscription LIVE_REPLAY=dump LIVE_REQUESTS=/tmp/x \\
        uv run pytest btcopilot/tests/live/test_choices.py --e2e
"""

import asyncio
import json
import re

from btcopilot import llmutil
from btcopilot.review import adapter, choices, pairing
from btcopilot.review.choices import Answer
from btcopilot.tests.live.criterion import passes

LINES = "\n".join(
    [
        "[line 41] Corinne: My grandfather Errol died in 1989, and my grandmother Odile in March 1998.",
        "[line 42] Coach: What happened after your father left Arizona?",
        "[line 43] Corinne: That winter I just stopped calling home. I didn't talk to anyone in the family for months.",
        "[line 44] Corinne: My brother Theo married Ines the next spring, and I didn't go.",
    ]
)

ITEMS = [
    {
        "id": 1,
        "kind": "event",
        "cited_statement": "[line 43] Corinne: “That winter I just stopped calling home. I didn't talk to anyone in the family for months.”",
        "reason": "Each is Corinne no longer calling home that winter.",
        "options": [
            {
                "letter": "A",
                "shown": "SHIFT\n1998\nCorinne\nrelationship · cutoff\nno functioning recorded\nCut off from the family",
            },
            {
                "letter": "B",
                "shown": "SHIFT\n1998\nCorinne\nno relationship recorded\nfunctioning ↓\nKept to herself",
            },
            {"letter": "C", "shown": "NOTED\n1998\nCorinne\nA quiet winter"},
        ],
    },
    {
        "id": 2,
        "kind": "event",
        "cited_statement": "[line 41] Corinne: “My grandfather Errol died in 1989, and my grandmother Odile in March 1998.”",
        "reason": "Each is the death of Corinne's grandmother Odile.",
        "options": [
            {"letter": "A", "shown": "DEATH\nMar 1998\nOdile"},
            {"letter": "B", "shown": "DEATH\n1998\nOdile"},
            {"letter": "C", "shown": "left out"},
        ],
    },
    {
        "id": 3,
        "kind": "person",
        "cited_statement": "[line 44] Corinne: “My brother Theo married Ines the next spring, and I didn't go.”",
        "reason": "Ines, the woman Theo married.",
        "options": [
            {"letter": "A", "shown": "PERSON\nInes\nfemale\nno parents recorded"},
            {"letter": "B", "shown": "left out"},
        ],
    },
    {
        "id": 4,
        "kind": "event",
        "cited_statement": "[line 44] Corinne: “My brother Theo married Ines the next spring, and I didn't go.”",
        "reason": "Theo and Ines marrying, and Corinne staying away from it.",
        "options": [
            {"letter": "A", "shown": "MARRIED\n1999\nInes & Theo"},
            {"letter": "B", "shown": "MARRIED\nno date yet\nInes & Theo"},
            {
                "letter": "C",
                "shown": "SHIFT\n1999\nCorinne → Theo\nrelationship · distance\nDid not go to the wedding",
            },
        ],
    },
]

# What the open vote's text never says: who coded, any take of the model's,
# or whether the entries are one thing (R-0992, R-0254).
BANNED = re.compile(
    r"\b(coders?|coach|AI|model|recommend\w*|should|agree\w*|same|pair|pairing|opinions?)\b",
    re.IGNORECASE,
)


@passes(1, of=1)
def test_the_open_votes_text_names_each_choice_by_letter_and_takes_no_side():
    # R-0992, R-0996, R-0994, R-1003
    prompt = adapter.prompt_text(
        pairing.NAME_CHOICES,
        lines=LINES,
        items=json.dumps(ITEMS, indent=1, ensure_ascii=False),
    )
    parsed = asyncio.run(
        llmutil.gemini_structured(
            prompt,
            Answer,
            model=choices.WRITER.model,
            schema=choices.SCHEMA,
            limit=choices.LIMIT,
            effort=choices.WRITER.effort,
        )
    )
    for choice in parsed.value.choices:
        print(choice.item_id, choice.text)
    wanted = {item["id"]: [o["letter"] for o in item["options"]] for item in ITEMS}
    assert choices.broken(parsed.value, wanted) == {}
    said = [(c.item_id, BANNED.findall(c.text)) for c in parsed.value.choices]
    assert [s for s in said if s[1]] == []
    told = [c.item_id for c in parsed.value.choices if "statement" in c.text.lower()]
    assert told == []
