"""The coach's tools: read the record, change it, show it.

Three kinds, and the record is the only truth under all of them. A READ answers
from stored data. An EDIT is applied the moment it is called, through
`record.apply`, so the picture and the list move while the coach is still
talking. A SHOW names record ids and a view kind, and every id must resolve or
the call fails with words the model can act on [Oracle: R-0075].
"""

import datetime
import enum
import logging
import re

from sqlalchemy import or_

import btcopilot
from btcopilot import clock, clusters, coverage, diagramjson, place, proactive, profile, prompts, record, views
from btcopilot.models import Author, Change, Discussion, ReportKind, Statement
from btcopilot.recordtext import (
    bond_line,
    change_line,
    date_text,
    event_line,
    on_map,
    person_line,
    note_line,
    question_order,
    version_line,
)
from btcopilot.extensions import db
from btcopilot.models import Diagram, User
from btcopilot.schema import (
    MIN_CLUSTER_EVENTS,
    CaseReportCard,
    ClusterSource,
    DateCertainty,
    ITEM_COLLECTIONS,
    DiagramData,
    EventKind,
    EvidenceKind,
    Fact,
    FactState,
    ItemKind,
    NotedFact,
    PersonKind,
    QuestionKind,
    QuestionOutcome,
    QuestionState,
    RelationshipKind,
    VariableShift,
    DATE_FORMS,
    stated_date,
)

_log = logging.getLogger(__name__)

SHIFTS = ("anxiety", "symptom", "functioning")


class ToolName(enum.StrEnum):
    ReadPeople = "read_people"
    ReadEvents = "read_events"
    ReadChanges = "read_changes"
    EditPerson = "edit_person"
    EditPairBond = "edit_pair_bond"
    EditEvent = "edit_event"
    EditCluster = "edit_cluster"
    Remove = "remove"
    MergePeople = "merge_people"
    Undo = "undo"
    Show = "show"
    AddQuestion = "add_question"
    SetQuestion = "set_question"
    ReadQuestions = "read_questions"
    AddImpression = "add_impression"
    SetImpression = "set_impression"
    ReadImpressions = "read_impressions"
    CoachNotes = "coach_notes"
    SearchChat = "search_chat"
    FollowUp = "follow_up"
    Navigate = "navigate"
    Report = "report"


class Register(enum.StrEnum):
    Coaching = "coaching"
    Correction = "record correction"
    AppHelp = "app help"
    Evaluation = "evaluation"


class ReadField(enum.StrEnum):
    Words = "words"
    Notes = "notes"
    Location = "location"


class Variable(enum.StrEnum):
    Symptom = "symptom"
    Anxiety = "anxiety"
    Functioning = "functioning"
    Relationship = "relationship"
    Nothing = "none"


READS = (
    ToolName.ReadPeople,
    ToolName.ReadEvents,
    ToolName.ReadChanges,
    ToolName.ReadQuestions,
    ToolName.ReadImpressions,
)

# Tools that change nothing, whose answers are not kept with the turn: the
# record may have moved since, and the chat can be searched again.
LOOKUPS = (*READS, ToolName.SearchChat)

CHANGES_SHOWN = 10
SEARCH_SHOWN = 8
# How much of a long message a search hit shows, around where it matched.
SEARCH_CUT = 300

# The kinds of thing a remove call can name. A question is closed instead.
#: The items drawn on the diagram, where setting a value already held is no change.
DRAWN = (ItemKind.Person, ItemKind.PairBond, ItemKind.Event)
REMOVABLE = {kind.value: kind for kind in ITEM_COLLECTIONS if kind is not ItemKind.Question}

# The tools that can change something already in the record.
CHANGES = (
    ToolName.EditPerson,
    ToolName.EditPairBond,
    ToolName.EditEvent,
    ToolName.EditCluster,
    ToolName.Remove,
    ToolName.MergePeople,
    ToolName.SetQuestion,
    ToolName.SetImpression,
)
# The changes that only ever touch what is already there, so always name a version.
EXISTING = (ToolName.Remove, ToolName.MergePeople)

EDITS = (
    ToolName.EditPerson,
    ToolName.EditPairBond,
    ToolName.EditEvent,
    ToolName.EditCluster,
    ToolName.Remove,
    ToolName.Undo,
)


def _enum_value(value):
    return getattr(value, "value", value)


def _values(cls) -> list[str]:
    return [member.value for member in cls]


def _enum_param(cls, description: str) -> dict:
    return {"type": "string", "enum": _values(cls), "description": description}


# The event fields an edit may empty, by the name the tool gives them. Kind
# stays; an event nothing places in time has no date (R-0956).
CLEARABLE = {
    "date": "dateTime",
    "date_certainty": "dateCertainty",
    "date_evidence": "dateEvidence",
    "end_date": "endDateTime",
    "description": "description",
    "notes": "notes",
    "location": "location",
    "item": "item",
    "person": "person",
    "spouse": "spouse",
    "child": "child",
    "anxiety": "anxiety",
    "symptom": "symptom",
    "functioning": "functioning",
    "relationship": "relationship",
    "relationship_targets": "relationshipTargets",
    "relationship_triangles": "relationshipTriangles",
}

CERTAINTY = (
    "certain only for the day or close to it; approximate for a month, a season, "
    "a year, an age or a range of about two years or less; unknown only for a "
    "guess with nothing to anchor it"
)

# The number of children the person said, given when how many children a couple
# had is closed as answered; the tool adds a child named only as the couple's
# child for each one counted but not yet in the record (R-0325; Patrick, 2026-10-07).
COUNT = {
    "type": "integer",
    "description": (
        "Required with answered on how many children: the number the person said, "
        "0 when none or when they cannot have any. A child counted but not yet in the "
        "record is added as the couple's child with no name of their own; nobody is "
        "removed."
    ),
}
NO_COUNT = "It did not say how many children were counted."
ASKED_IN = {
    "type": "integer",
    "description": (
        "Only when told to: the number of the coach message in a past session "
        "that said it."
    ),
}


# The cards the coach writes; the choice card is part of own_part (R-0850).
CARDS = tuple(card for card in CaseReportCard if card is not CaseReportCard.Choice)


def _card_param(cards, means: str, clear: bool = False) -> dict:
    values = [card.value for card in cards]
    if clear:
        return {"type": ["string", "null"], "enum": [*values, None], "description": means}
    return {"type": "string", "enum": values, "description": means}


VERSION = {
    "type": "integer",
    "description": (
        "The record version your last look at this item showed: the number at "
        "the end of every read, or on the map. Needed to change or remove "
        "something already in the record; not needed to add."
    ),
}


def report_schema() -> dict:
    """The report tool, which the coach and the scribe offer alike (R-0056,
    R-0946)."""
    return {
        "name": ToolName.Report.value,
        "description": (
            "Offer to send what the person said about the app, or what you "
            "misread, to the people who make it: the app asks them whether "
            "to send it, and nothing is sent unless they say so.\n\n"
            + prompts.files().fragment("report")
        ),
        "input_schema": {
            "type": "object",
            "properties": {
                "kind": {
                    "type": "string",
                    "enum": [kind.value for kind in ReportKind],
                    "description": (
                        "bug: the app or you behaved wrongly as they "
                        "experienced it; feedback: a wish or a dislike about "
                        "the app."
                    ),
                },
                "words": {
                    "type": "string",
                    "description": (
                        "The person's own words, as they said them; for a "
                        "bug about your own misreading, yours."
                    ),
                },
            },
            "required": ["kind", "words"],
        },
    }


def schemas(coder: bool = False) -> list[dict]:
    """The coach's tool schemas; a coder's navigate also lists the coder's
    screens (R-0626). What a field means clinically comes from
    `prompts.tool_meanings()`, which fdserver overrides (R-0305); everything
    here is the shape of the value, not what it means to a clinician."""
    means = prompts.tool_meanings()
    return [
        {
            "name": ToolName.ReadPeople.value,
            "description": "Everyone in the record, with their ids, names and parents.",
            "input_schema": {"type": "object", "properties": {}},
        },
        {
            "name": ToolName.ReadEvents.value,
            "description": (
                "Events in the record, in date order. Narrow by ids, a date span, "
                "one person, or one cluster; with no filter it returns everything."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "ids": {"type": "array", "items": {"type": "integer"}},
                    "start": {"type": "string", "description": "YYYY-MM-DD"},
                    "end": {"type": "string", "description": "YYYY-MM-DD"},
                    "person": {"type": "integer"},
                    "cluster": {"type": "string"},
                    "fields": {
                        "type": "array",
                        "items": {"type": "string", "enum": _values(ReadField)},
                        "description": means[prompts.ToolText.Fields],
                    },
                },
            },
        },
        {
            "name": ToolName.ReadChanges.value,
            "description": (
                "The latest changes to the record, newest first: the version each "
                "made, who made it, and what it set."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "limit": {
                        "type": "integer",
                        "description": f"How many; {CHANGES_SHOWN} if left out.",
                    },
                },
            },
        },
        {
            "name": ToolName.EditPerson.value,
            "description": (
                "Add a person, or change one. Give id to change an existing person; "
                "leave it out to add one."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {"type": "integer"},
                    "version": VERSION,
                    "name": {"type": "string"},
                    "last_name": {"type": "string"},
                    "gender": {"type": "string", "enum": _values(PersonKind)},
                    "parents": {
                        "type": "integer",
                        "description": means[prompts.ToolText.Parents],
                    },
                },
            },
        },
        {
            "name": ToolName.EditPairBond.value,
            "description": "Add or change the bond between two people.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {"type": "integer"},
                    "version": VERSION,
                    "person_a": {
                        "type": "integer",
                        "description": means[prompts.ToolText.PersonA],
                    },
                    "person_b": {
                        "type": "integer",
                        "description": means[prompts.ToolText.PersonB],
                    },
                    "married": {"type": "boolean"},
                },
            },
        },
        {
            "name": ToolName.EditEvent.value,
            "description": (
                "Add an event, or change one. Give id to change an existing event; "
                "leave it out to add one. Only a shift carries a variable or a "
                "relationship, and a noted event or a shift always has a title and "
                "says in its description what happened. No one is both a target "
                "and a third person of one move."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {"type": "integer"},
                    "version": VERSION,
                    "kind": _enum_param(EventKind, means[prompts.ToolText.EventKind]),
                    "date": {
                        "type": "string",
                        "description": (
                            f"Only as far as the person said it: {DATE_FORMS}. "
                            "Left out when nothing at all was said about when."
                        ),
                    },
                    "date_evidence": {
                        "type": "string",
                        "description": (
                            "The person's own words about when, verbatim: 'around "
                            "high school', 'after Mema died'. Never your own "
                            "working-out."
                        ),
                    },
                    "end_date": {
                        "type": "string",
                        "description": means[prompts.ToolText.EndDate],
                    },
                    "date_certainty": _enum_param(
                        DateCertainty,
                        f"How sure the date is: {CERTAINTY}. Needed with any date "
                        "given; left out on another change it stays as it is.",
                    ),
                    "title": {
                        "type": "string",
                        "description": means[prompts.ToolText.Title],
                    },
                    "description": {
                        "type": "string",
                        "description": means[prompts.ToolText.Description],
                    },
                    "notes": {
                        "type": "string",
                        "description": means[prompts.ToolText.Notes],
                    },
                    "location": {
                        "type": "string",
                        "description": means[prompts.ToolText.Location],
                    },
                    "item": _enum_param(NotedFact, means[prompts.ToolText.Item]),
                    "person": {
                        "type": "integer",
                        "description": means[prompts.ToolText.Person],
                    },
                    "spouse": {
                        "type": "integer",
                        "description": means[prompts.ToolText.Spouse],
                    },
                    "child": {
                        "type": "integer",
                        "description": means[prompts.ToolText.Child],
                    },
                    "anxiety": _enum_param(
                        VariableShift, means[prompts.ToolText.Anxiety]
                    ),
                    "symptom": _enum_param(
                        VariableShift, means[prompts.ToolText.Symptom]
                    ),
                    "functioning": _enum_param(
                        VariableShift, means[prompts.ToolText.Functioning]
                    ),
                    "relationship": _enum_param(
                        RelationshipKind, means[prompts.ToolText.Relationship]
                    ),
                    "relationship_targets": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": means[prompts.ToolText.RelationshipTargets],
                    },
                    "relationship_triangles": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": means[prompts.ToolText.RelationshipTriangles],
                    },
                    "clear": {
                        "type": "array",
                        "items": {"type": "string", "enum": list(CLEARABLE)},
                        "description": (
                            "Fields to empty on an existing event when what is "
                            "there is wrong. Clearing relationship needs its targets "
                            "and triangles cleared too."
                        ),
                    },
                },
            },
        },
        {
            "name": ToolName.EditCluster.value,
            "description": (
                "Group events into a named cluster, or rename one. A cluster holds "
                f"at least {MIN_CLUSTER_EVENTS} events. You may group and name; you "
                "may never name an event that is not in the record."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "version": VERSION,
                    "name": {"type": "string"},
                    "summary": {"type": "string"},
                    "reason": {
                        "type": "string",
                        "description": "One sentence: why these events belong together.",
                    },
                    "event_ids": {"type": "array", "items": {"type": "integer"}},
                },
            },
        },
        {
            "name": ToolName.Remove.value,
            "description": "Remove one item from the record.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "item_kind": {"type": "string", "enum": _values(ItemKind)},
                    "item_id": {"type": "string"},
                    "version": VERSION,
                },
                "required": ["item_kind", "item_id", "version"],
            },
        },
        {
            "name": ToolName.MergePeople.value,
            "description": (
                "Join two people who are one person into one, as one change that "
                "undo puts back whole. Returns what moved over and what was dropped."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "keep": {"type": "integer", "description": means[prompts.ToolText.Keep]},
                    "drop": {"type": "integer", "description": means[prompts.ToolText.Drop]},
                    "version": VERSION,
                    "name": {
                        "type": "string",
                        "description": "The kept person's name after, when it changes.",
                    },
                    "take": {
                        "type": "object",
                        "properties": {
                            fact: _enum_param(record.Side, "Whose it is.")
                            for fact in _values(record.Kept)
                        },
                        "description": means[prompts.ToolText.Take],
                    },
                },
                "required": ["keep", "drop", "version"],
            },
        },
        {
            "name": ToolName.Undo.value,
            "description": (
                "Put back what the last turn changed. Use it when the user says to "
                "undo, or that you got it wrong and should reverse it."
            ),
            "input_schema": {"type": "object", "properties": {}},
        },
        {
            "name": ToolName.AddQuestion.value,
            "description": (
                "Keep a question in the record: asked when you ask it in this "
                "reply, held when you keep it to ask later, resolved when the "
                "person has just answered it unasked, so it is never asked. A todo "
                "is kept only when the person says they will find something out or "
                "do something themselves, held, in their words, resting on the "
                "message you are answering."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string",
                        "description": "The question word for word, as the person reads it.",
                    },
                    "kind": {
                        "type": "string",
                        "enum": [
                            QuestionKind.Thought.value,
                            QuestionKind.Fact.value,
                            QuestionKind.Todo.value,
                        ],
                        "description": (
                            "Food for thought, a fact to find, or the person's own todo."
                        ),
                    },
                    "state": {
                        "type": "string",
                        "enum": [
                            QuestionState.Held.value,
                            QuestionState.Asked.value,
                            QuestionState.Resolved.value,
                        ],
                        "description": (
                            "resolved only for a fact question that names its fact "
                            "and its person or couple, with outcome."
                        ),
                    },
                    "outcome": {
                        "type": "string",
                        "enum": [QuestionOutcome.Answered.value, QuestionOutcome.Unknown.value],
                        "description": (
                            "With resolved: answered when the person said it, unknown "
                            "when they said nobody can tell them. A fact they say they "
                            "will find out or ask someone for is kept asked, not closed."
                        ),
                    },
                    "answer": {
                        "type": "integer",
                        "description": means[prompts.ToolText.Answer],
                    },
                    "count": COUNT,
                    "item_kind": {
                        "type": "string",
                        "enum": [kind.value for kind in record.QUESTION_LINKS],
                        "description": "What the question is about, with item_id; or neither.",
                    },
                    "item_id": {"type": "string"},
                    "fact": {
                        "type": "string",
                        "enum": _values(Fact),
                        "description": means[prompts.ToolText.Fact],
                    },
                    "asked_in": ASKED_IN,
                    "case_report_card": _card_param(
                        record.QUESTION_CARDS, means[prompts.ToolText.CaseReportCard]
                    ),
                },
                "required": ["text", "kind", "state"],
            },
        },
        {
            "name": ToolName.SetQuestion.value,
            "description": (
                "Mark a kept question asked, close it saying how it ended, or put "
                "it on a case report card or take it off one."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "version": VERSION,
                    "state": {
                        "type": "string",
                        "enum": [QuestionState.Asked.value, QuestionState.Resolved.value],
                    },
                    "outcome": {
                        "type": "string",
                        "enum": [o.value for o in record.QUESTION.ours],
                        "description": (
                            "How it ended; only with resolved. unknown is for a fact "
                            "nobody can tell the person; one they say they will find out "
                            "or ask someone for stays asked."
                        ),
                    },
                    "answer": {
                        "type": "integer",
                        "description": means[prompts.ToolText.Answer],
                    },
                    "count": COUNT,
                    "case_report_card": _card_param(
                        record.QUESTION_CARDS,
                        means[prompts.ToolText.CaseReportCard],
                        clear=True,
                    ),
                    "raised_in": {
                        "type": "integer",
                        "description": (
                            "Asking again a question the person passed over twice: their "
                            "message that brought its topic back up."
                        ),
                    },
                },
                "required": ["id", "version"],
            },
        },
        {
            "name": ToolName.ReadQuestions.value,
            "description": (
                "The questions kept in the record: the open ones and the ones the "
                "person declined; with closed, every closed one and how it ended."
            ),
            "input_schema": {
                "type": "object",
                "properties": {"closed": {"type": "boolean"}},
            },
        },
        {
            "name": ToolName.AddImpression.value,
            "description": (
                "Keep an impression in the record: raised when you say it in this "
                "reply, held when you keep it for later. Raise it before you say it."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string",
                        "description": (
                            "The words the reply will say: what came first and how "
                            "close in time, never that one thing caused another."
                        ),
                    },
                    "evidence": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "kind": {"type": "string", "enum": _values(EvidenceKind)},
                                "id": {"type": "string"},
                            },
                            "required": ["kind", "id"],
                        },
                        "description": "What it rests on: at least one.",
                    },
                    "state": {
                        "type": "string",
                        "enum": [QuestionState.Held.value, QuestionState.Raised.value],
                    },
                    "asked_in": ASKED_IN,
                    "case_report_card": _card_param(
                        CARDS, means[prompts.ToolText.CaseReportCard]
                    ),
                },
                "required": ["text", "evidence", "state"],
            },
        },
        {
            "name": ToolName.SetImpression.value,
            "description": (
                "Raise a kept impression, close one (revised when you raise new "
                "words for it, let go when you drop it), or put it on a case "
                "report card or take it off one."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "version": VERSION,
                    "state": {
                        "type": "string",
                        "enum": [QuestionState.Raised.value, QuestionState.Resolved.value],
                    },
                    "outcome": {
                        "type": "string",
                        "enum": [o.value for o in record.IMPRESSION.ours],
                        "description": "How it ended; only with resolved.",
                    },
                    "case_report_card": _card_param(
                        CARDS, means[prompts.ToolText.CaseReportCard], clear=True
                    ),
                },
                "required": ["id", "version"],
            },
        },
        {
            "name": ToolName.ReadImpressions.value,
            "description": (
                "The impressions kept in the record: raised, held, and the ones the "
                "person said don't fit; with closed, every closed one and how it ended."
            ),
            "input_schema": {
                "type": "object",
                "properties": {"closed": {"type": "boolean"}},
            },
        },
        {
            "name": ToolName.Show.value,
            "description": (
                "Aim the picture at something in the record. Every id must be one "
                "the record holds."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": _values(views.ViewKind)},
                    "persons": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "triangle: exactly three people.",
                    },
                    "start": {"type": "string", "description": "span: YYYY-MM-DD"},
                    "end": {"type": "string", "description": "span: YYYY-MM-DD"},
                    "event_a": {"type": "integer", "description": "compare: one event."},
                    "event_b": {"type": "integer", "description": "compare: the other."},
                    "events": {
                        "type": "array",
                        "items": {"type": "integer"},
                        "description": "sequence: the events in the order to step.",
                    },
                    "cluster": {"type": "string", "description": "cluster: its id."},
                },
                "required": ["kind"],
            },
        },
        {
            "name": ToolName.SearchChat.value,
            "description": (
                "Search what the person and you have said in every one of their "
                "sessions on this family, newest first: by words, by a person in "
                "the record, or by the days it was said. Each hit is the message's "
                "id, the day, who said it, and its words cut short around the "
                "match.\n\n"
                + prompts.files().fragment("search_chat")
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "words": {
                        "type": "string",
                        "description": (
                            "Words the message must all use; each matches the "
                            "start of a word."
                        ),
                    },
                    "person": {
                        "type": "integer",
                        "description": "A person's id: messages using their first name.",
                    },
                    "start": {"type": "string", "description": "Said on or after: YYYY-MM-DD"},
                    "end": {"type": "string", "description": "Said on or before: YYYY-MM-DD"},
                },
            },
        },
        {
            "name": ToolName.FollowUp.value,
            "description": (
                "Ask the person something on a later day: on that day your "
                "question is written into their chat and they are told of it.\n\n"
                + prompts.files().fragment("follow_up")
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "when": {"type": "string", "description": "The day: YYYY-MM-DD, after today."},
                    "question": {"type": "string"},
                },
                "required": ["when", "question"],
            },
        },
        {
            "name": ToolName.Navigate.value,
            "description": (
                "Move the person's app to a place in it while you speak: a screen, "
                "a list, a setting, or something in the record. Your reply carries "
                "a button that goes there again.\n\n"
                + prompts.files().fragment("navigate")
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "address": {
                        "type": "string",
                        "description": (
                            "The place, one of: "
                            + ", ".join(
                                place.APP + p.value
                                for p in place.Place
                                if coder or p not in place.CODER
                            )
                            + ". :n is a number, :key a cluster's id, :day a "
                            "meeting's YYYY-MM-DD."
                        ),
                    },
                },
                "required": ["address"],
            },
        },
        report_schema(),
        {
            "name": ToolName.CoachNotes.value,
            "description": (
                "Your own notes for this turn, a short phrase each. They change "
                "nothing in the record and the person never sees them; next turn "
                "you read them back."
            ),
            "input_schema": {
                "type": "object",
                "properties": {
                    "register": _enum_param(
                        Register,
                        "What kind of talk this turn is, judged by the question your "
                        "reply asks. Coaching is the default: the ongoing conversation "
                        "about the person's dilemma, feelings, patterns and what they "
                        "will do. Evaluation is the exception: the question asks for a "
                        "missing basic fact about the family, such as a person's name "
                        "or age, a date, a place, a marriage, a death or a move, even "
                        "when it also asks how things were. A question with no such "
                        "fact in it is coaching, including how something felt or what "
                        "happened next in the person's life, even when it names a "
                        "family member or a year.",
                    ),
                    "lane": {"type": "string"},
                    "why": {"type": "string", "description": "Why this question now."},
                    "holding": {
                        "type": "string",
                        "description": "What you noticed and are holding for later.",
                    },
                    "plateau": {
                        "type": "object",
                        "properties": {
                            "reached": {"type": "boolean"},
                            "biggest_gap": {"type": "string"},
                        },
                        "required": ["reached", "biggest_gap"],
                    },
                    "hunch": {
                        "type": "string",
                        "description": 'A link you are testing but have not said, or "none yet".',
                    },
                    "person": {"type": "string", "description": "How the person seems."},
                    "variable": _enum_param(Variable, "The variable this turn is on."),
                    "corrected": {
                        "type": "string",
                        "description": (
                            "Only when the person's newest message tells you that you "
                            "got them wrong: you assumed, misheard, or put words or "
                            "feelings into what they said. What they corrected, in a "
                            "short phrase. Leave it out otherwise."
                        ),
                    },
                },
                "required": [
                    "register",
                    "lane",
                    "why",
                    "holding",
                    "plateau",
                    "hunch",
                    "person",
                    "variable",
                ],
            },
        },
    ]


def said_label(statement: Statement) -> str:
    """A message as an impression shows it rests on it: who said it and when."""
    who = (
        "You"
        if statement.speaker_id == statement.discussion.chat_user_speaker_id
        else "The coach"
    )
    day = clock.day(statement.created_at, statement.discussion.user.timezone)
    return f"{who} said, {day.day} {day:%b}"


def said_in(*where):
    """The person's and the coach's words in the sessions `where` picks, never
    a recording's lines (R-1017)."""
    return Statement.query.join(Statement.discussion).filter(
        *where,
        Discussion.coached,
        Statement.text.isnot(None),
        Statement.text != "",
        or_(
            Statement.speaker_id == Discussion.chat_user_speaker_id,
            Statement.speaker_id == Discussion.chat_ai_speaker_id,
        ),
    )


def said_on(diagram_id: int, user_id: int):
    """The person's and the coach's words in any of that user's sessions on one
    family. Another user's sessions on the same family are theirs alone."""
    return said_in(Discussion.diagram_id == diagram_id, Discussion.user_id == user_id)


def said_before(said: Statement):
    """The words before these, on the family they were said about."""
    family = said.discussion
    return said_on(family.diagram_id, family.user_id).filter(
        Statement.created_at < said.created_at
    )


def _starts(terms: list[str]) -> list[re.Pattern]:
    return [re.compile(rf"\b{re.escape(term)}", re.I) for term in terms]


def said_with(found, terms: list[str]) -> list[Statement]:
    """What in `found` carries every one of the words at the start of a word,
    newest first."""
    starts = _starts(terms)
    found = found.filter(
        *(Statement.text.icontains(term, autoescape=True) for term in terms)
    )
    return [
        s
        for s in found.order_by(Statement.created_at.desc(), Statement.id.desc())
        if all(start.search(s.text) for start in starts)
    ]


def said_about(found, names: list[str] | None, words: tuple[str, ...]) -> list[Statement]:
    """What in `found` carries one of the words and, when names are given, one
    of the names too, each at the start of a word, newest first."""
    groups = [words] if names is None else [words, names]
    for group in groups:
        found = found.filter(
            or_(*(Statement.text.icontains(term, autoescape=True) for term in group))
        )
    starts = [_starts(group) for group in groups]
    return [
        s
        for s in found.order_by(Statement.created_at.desc(), Statement.id.desc())
        if all(any(start.search(s.text) for start in group) for group in starts)
    ]


def excerpt(text: str, terms: list[str], cut: int = SEARCH_CUT) -> str:
    """Words a search found, cut around the first match when they run long."""
    if len(text) <= cut:
        return text
    at = min((m.start() for s in _starts(terms) if (m := s.search(text))), default=0)
    begin = max(0, at - cut // 3)
    after = "…" if begin + cut < len(text) else ""
    return ("…" if begin else "") + text[begin : begin + cut] + after


def _day(value: str) -> datetime.date:
    try:
        return datetime.date.fromisoformat(str(value))
    except ValueError:
        raise ToolError(
            f"{value} is not a date: use YYYY-MM-DD", "A date could not be read."
        )


def _hit(statement: Statement, terms: list[str]) -> str:
    """One message a search found: its id, the day, who said it, and its
    words."""
    who = (
        "coach"
        if statement.speaker_id == statement.discussion.chat_ai_speaker_id
        else "user"
    )
    day = statement.created_at.date().isoformat()
    return f"{statement.id} {day} {who}: {excerpt(statement.text, terms)}"


# The person saying a fact is theirs to find, not unknown: "I'll ask my mom",
# "let me find out", "I'd have to look it up". A fact question closed as unknown
# while the message being answered says so is refused and stays asked, and
# what they said they would do is their todo (Patrick, 2026-10-07; R-0803).
FIND_OUT = re.compile(
    r"\b(?:i(?:['’]ll|['’]d|['’]m going to| will| can| could| should| need to|"
    r" have to| ought to|['’]ll have to|['’]d have to| am going to| plan to| want to)"
    r"|let me|gonna)\s+(?:try (?:to|and)\s+)?(?:ask|find out|look(?: it| that| this)? (?:up|into)|"
    r"look through|check|dig|go through)\b",
    re.I,
)
FINDING_OUT = "It was about to close a question the person said they would find the answer to."

# What brought the person in rests on their own message, and that note closes
# the item on the coach's list (R-0852).
BROUGHT = (
    f"{CaseReportCard.WhatBrought.value} rests on the person's own message: give one "
    "of their messages as a statement"
)
BROUGHT_PLAIN = "What brought the person in has to rest on a statement they made."


class ToolError(Exception):
    """A tool call the record refused. The model reads the reason and retries;
    `plain` says why to the person reading the thread, with no ids."""

    def __init__(self, reason: str, plain: str):
        super().__init__(reason)
        self.plain = plain


def choice(cls, value, noun: str):
    """One of a tool's closed set of values, or a refusal naming the set."""
    try:
        return cls(value)
    except ValueError:
        raise ToolError(
            f"{value!r} is not one of the {noun}: {', '.join(_values(cls))}",
            f"It asked for {value!r}, which is not one of the {noun}.",
        )


SMALL_CLUSTER = f"A cluster needs at least {MIN_CLUSTER_EVENTS} events."
GONE = record.GONE


class Toolbox:
    """One turn's tools, bound to the diagram they read and write."""

    def __init__(
        self,
        diagram_id: int,
        turn_id: str,
        *,
        user_id: int | None = None,
        session_id: int | None = None,
        author: Author = Author.Coach,
        statement_id: int | None = None,
        said: Statement | None = None,
        zone: str | None = None,
        repoint: bool = False,
    ):
        self.diagram_id = diagram_id
        self.turn_id = turn_id
        self.user_id = user_id
        self.session_id = session_id
        self.author = author
        self.statement_id = statement_id
        # The words the turn answers: the chat search reads what was said
        # before them, on the family they were said about.
        self.said = said
        # The person's IANA zone, for the day a question is asked on and the
        # follow-up check: the one the page sent, else the one kept on their
        # row; None is UTC.
        kept = db.session.get(User, user_id).timezone if user_id is not None else None
        self.zone = zone or kept
        # A changed parent moves the child and the birth in the one write, so
        # neither is refused for disagreeing with the other (R-0886).
        self.repoint = repoint
        self.deltas: list[dict] = []
        self.views: list[dict] = []
        # The record versions this turn's own writes made, undo included.
        self.versions: set[int] = set()

    @property
    def viewer(self) -> int | None:
        """Who the user this turn answers is on the case, or None."""
        if self.user_id is None:
            return None
        return profile.person_of(db.session.get(User, self.user_id), self.diagram)

    @property
    def coder(self) -> bool:
        """Admin counts: `has_role` gives an admin every role."""
        return self.user_id is not None and db.session.get(
            User, self.user_id
        ).has_role(btcopilot.ROLE_AUDITOR)

    @property
    def diagram(self) -> Diagram:
        """Read again from the database every time: another writer may have
        committed since this turn last looked."""
        diagram = db.session.get(Diagram, self.diagram_id)
        db.session.refresh(diagram)
        return diagram

    @property
    def data(self) -> DiagramData:
        return self.diagram.get_diagram_data()

    def call(self, name: str, args: dict) -> tuple[str, dict | None]:
        """Run one tool. Returns what the model reads and what the page sees.
        A change to something already in the record names the version it was
        based on, and is refused if anyone else has written since."""
        try:
            tool = ToolName(name)
        except ValueError:
            raise ToolError(f"There is no tool called {name}", "There is no such tool.")
        if tool in CHANGES and (tool in EXISTING or args.get("id") is not None):
            self._fresh(args.get("version"))
        text, event = getattr(self, f"_{tool.value}")(args)
        if tool in READS:
            text = f"{text}\n\n{version_line(self.diagram.version)}"
        return text, event

    def _fresh(self, version) -> None:
        if version is None:
            raise ToolError(
                "Say which record version you are changing: the number at the end "
                "of your last read, or on the map",
                "It did not say which version of the diagram it had read.",
            )
        now = self.diagram.version
        own = self.versions | {
            row.version
            for row in Change.query.filter(
                Change.diagram_id == self.diagram_id,
                Change.turn_id == self.turn_id,
                Change.version > int(version),
            )
        }
        if set(range(int(version) + 1, now + 1)) - own:
            raise ToolError(
                f"The record has changed since version {version}; it is at {now} "
                "now. Read what you are changing again, then change it with the "
                "new version",
                "The diagram had changed since it was read; read it again.",
            )

    def _coach_notes(self, args: dict) -> tuple[str, None]:
        schema = next(s for s in schemas() if s["name"] == ToolName.CoachNotes)["input_schema"]
        missing = [field for field in schema["required"] if field not in args]
        if not missing and not isinstance(args["plateau"], dict):
            missing = ["plateau"]
        elif not missing:
            missing = [
                f"plateau.{field}"
                for field in schema["properties"]["plateau"]["required"]
                if field not in args["plateau"]
            ]
        if missing:
            raise ToolError(
                f"Your notes lack {', '.join(missing)}; write them all again",
                "Its notes were missing a field.",
            )
        return "Kept.", None

    def _search_chat(self, args: dict) -> tuple[str, None]:
        terms = (args.get("words") or "").split()
        if args.get("person") is not None:
            person = self._find_person(args["person"])
            if not person.get("name"):
                raise ToolError(
                    f"Person {args['person']} has no name to search for",
                    "It searched the chat for someone with no name.",
                )
            terms.append(person["name"])
        if not (terms or args.get("start") or args.get("end")):
            raise ToolError(
                "Search by words, a person, or the days it was said",
                "It searched the chat for nothing.",
            )
        found = said_before(self.said)
        if args.get("start"):
            found = found.filter(Statement.created_at >= _day(args["start"]))
        if args.get("end"):
            found = found.filter(
                Statement.created_at < _day(args["end"]) + datetime.timedelta(days=1)
            )
        hits = said_with(found, terms)
        lines = [_hit(s, terms) for s in hits[:SEARCH_SHOWN]]
        if len(hits) > SEARCH_SHOWN:
            more = len(hits) - SEARCH_SHOWN
            lines.append(f"{more} older ones matched too; narrow the days to see them.")
        return "\n".join(lines) or "Nothing said matches.", None

    # ── READ ────────────────────────────────────────────────────────────────

    def _follow_up(self, args: dict) -> tuple[str, None]:
        when = _day(args["when"])
        if when <= clock.today(self.zone):
            raise ToolError(
                f"{when} is not after today; give a later day",
                "It set a question to ask later for a day already here.",
            )
        question = args["question"].strip()
        if not question.endswith("?"):
            raise ToolError(
                "Word it as the question you will ask", "It set a follow-up with no question."
            )
        # A shadow turn's record is thrown away, and so is what it would ask.
        if not self.diagram.scratch:
            proactive.ask_later(self.user_id, self.diagram_id, when, question, self.zone)
        return f"You will ask on {when}.", None

    def _read_people(self, args: dict) -> tuple[str, None]:
        rows = [p for p in self.data.people if isinstance(p, dict) and p.get("id")]
        return ("\n".join(person_line(p) for p in rows) or "No one yet.", None)

    def _read_events(self, args: dict) -> tuple[str, dict]:
        data = self.data
        events = [e for e in data.events if isinstance(e, dict) and e.get("id")]
        if args.get("ids") is not None:
            wanted = {self._event(data, e) for e in args["ids"]}
            events = [e for e in events if e["id"] in wanted]
        if args.get("cluster"):
            cluster = self._cluster(data, args["cluster"])
            wanted = set(cluster.get("eventIds") or [])
            events = [e for e in events if e["id"] in wanted]
        if args.get("person") is not None:
            events = [e for e in events if record.involves(e, args["person"])]
        if args.get("start"):
            events = [
                e for e in events if (date_text(e.get("dateTime")) or "") >= args["start"]
            ]
        if args.get("end"):
            events = [
                e for e in events if (date_text(e.get("dateTime")) or "") <= args["end"]
            ]
        events.sort(key=lambda e: (date_text(e.get("dateTime")) or "", e["id"]))
        fields = {choice(ReadField, f, "fields") for f in args.get("fields") or []}
        words = self._words({e["id"] for e in events}) if ReadField.Words in fields else {}
        lines = []
        for e in events:
            line = event_line(e)
            if ReadField.Location in fields and e.get("location"):
                line += f' location="{e["location"]}"'
            lines.append(line)
            if e["id"] in words:
                lines.append(f"  words: {words[e['id']]}")
            if ReadField.Notes in fields and e.get("notes"):
                lines.append(f"  notes: {e['notes']}")
        return ("\n".join(lines) or "No events.", {"read": [e["id"] for e in events]})

    def _words(self, event_ids: set[int]) -> dict[int, str]:
        """What this user said in the turn that first wrote each event; another
        user's sessions on the family are theirs alone, as in said_on."""
        turns = {}
        rows = Change.query.filter_by(diagram_id=self.diagram_id).order_by(Change.id)
        for row in rows:
            for delta in row.deltas:
                event = delta["item_id"]
                if delta["item_kind"] == ItemKind.Event.value and int(event) in event_ids:
                    turns.setdefault(int(event), row.turn_id)
        said = {
            s.turn_id: s.text
            for s in Statement.query.join(Statement.discussion).filter(
                Discussion.coached,
                Statement.turn_id.in_(set(turns.values())),
                Statement.speaker_id == Discussion.chat_user_speaker_id,
                Discussion.user_id == self.user_id,
            )
        }
        return {event: said[turn] for event, turn in turns.items() if turn in said}

    def _read_questions(self, args: dict) -> tuple[str, None]:
        return self._read_notes_of((record.QUESTION, record.TODO), args), None

    def _read_impressions(self, args: dict) -> tuple[str, None]:
        return self._read_notes_of((record.IMPRESSION,), args), None

    def _read_notes_of(self, rules, args: dict) -> str:
        shown = [
            q
            for q in self.data.questions
            if record.note(q) in rules and (args.get("closed") or on_map(q))
        ]
        lines = [note_line(q) for q in sorted(shown, key=question_order)]
        return "\n".join(lines) or f"No {rules[0].noun}s."

    def _read_changes(self, args: dict) -> tuple[str, None]:
        rows = (
            Change.query.filter_by(diagram_id=self.diagram_id)
            .order_by(Change.id.desc())
            .limit(int(args.get("limit") or CHANGES_SHOWN))
        )
        return ("\n".join(change_line(r) for r in rows) or "No changes yet.", None)

    # ── EDIT ────────────────────────────────────────────────────────────────

    def _edit_person(self, args: dict) -> tuple[str, dict]:
        fields = {}
        for key in ("name", "last_name", "parents"):
            if args.get(key) is not None:
                fields[key] = args[key]
        if args.get("gender"):
            fields["gender"] = choice(PersonKind, args["gender"], "genders").value
        extra = []
        if self.repoint and args.get("id") is not None and "parents" in fields:
            extra = self._births_to(args["id"], fields["parents"])
        return self._write(ItemKind.Person, args.get("id"), fields, extra=extra)

    def _births_to(self, person_id, bond_id) -> list[dict]:
        """The person's birth, naming the two sides of the bond they are now
        born to."""
        bond = next(
            (b for b in self.data.pair_bonds if str(b["id"]) == str(bond_id)), None
        )
        if bond is None:
            return []
        sides = {"person": bond["person_a"], "spouse": bond["person_b"]}
        return [
            {"item_kind": ItemKind.Event.value, "item_id": event["id"], "field": key, "after": value}
            for event in self.data.events
            if _enum_value(event.get("kind")) == EventKind.Birth.value
            and str(event.get("child")) == str(person_id)
            for key, value in sides.items()
            if str(event.get(key)) != str(value)
        ]

    def _edit_pair_bond(self, args: dict) -> tuple[str, dict]:
        data = self.data
        fields = {}
        for key in ("person_a", "person_b"):
            if args.get(key) is not None:
                fields[key] = self._person(data, args[key])
        if args.get("married") is not None:
            fields["married"] = bool(args["married"])
        if args.get("id") is None and len(fields.keys() & {"person_a", "person_b"}) == 1:
            known = fields.get("person_a", fields.get("person_b"))
            missing = "person_b" if "person_a" in fields else "person_a"
            fields[missing] = self._generic(known, prompts.Role.Partner)
        return self._write(ItemKind.PairBond, args.get("id"), fields)

    #: The parent a birth names second, worked out from the one it names first.
    OTHER_PARENT = {
        PersonKind.Male.value: prompts.Role.Mother,
        PersonKind.Female.value: prompts.Role.Father,
    }
    ROLE_GENDER = {
        prompts.Role.Father: PersonKind.Male,
        prompts.Role.Mother: PersonKind.Female,
        prompts.Role.Partner: PersonKind.Unknown,
    }

    def _generic(self, other_id: int, role) -> int:
        """A parent or partner nobody named, added as a person so the bond has
        two sides and the birth has two parents (R-0325 rules 9 and 10). What
        they are called comes from the overridable prompts."""
        other = self._find_person(other_id)
        name = prompts.generic_name(other.get("name") or "someone", role)
        key = record.generic_key({"name": name})
        for person in self.data.people:
            if record.generic_key(person) == key:
                return int(person["id"])
        _, patch = self._write(
            ItemKind.Person,
            None,
            {"name": name, "gender": self.ROLE_GENDER[role].value},
        )
        return int(patch["deltas"][0]["item_id"])

    def _find_person(self, person_id) -> dict:
        for person in self.data.people:
            if str(person.get("id")) == str(person_id):
                return person
        raise ToolError(record.no_person(self.data.pair_bonds, person_id), views.NO_PERSON)

    def _edit_event(self, args: dict) -> tuple[str, dict]:
        data = self.data
        start = len(self.deltas)
        new = args.get("id") is None
        was = {} if new else self._find_event(args["id"])
        fields = {}
        if args.get("kind"):
            fields["kind"] = choice(EventKind, args["kind"], "event kinds").value
        if args.get("date"):
            fields["dateTime"], precision = stated_date(args["date"])
            fields["datePrecision"] = precision.value
        if args.get("end_date"):
            fields["endDateTime"], _ = stated_date(args["end_date"])
        if args.get("date_certainty"):
            fields["dateCertainty"] = choice(
                DateCertainty, args["date_certainty"], "date certainties"
            ).value
        elif args.get("date"):
            raise ToolError(
                f"Say how sure the date is with date_certainty: {CERTAINTY}",
                f"Say how sure the date is: {CERTAINTY}.",
            )
        if args.get("date_evidence"):
            fields["dateEvidence"] = args["date_evidence"]
        dated = {**was, **fields}
        if (
            {"dateTime", "dateCertainty"} & set(fields)
            and record.standin_day(dated.get("dateTime"))
            and dated.get("dateCertainty") == DateCertainty.Unknown.value
        ):
            raise ToolError(
                f"{args.get('date') or dated['dateTime']} marked unknown is a stand-in, not a "
                "date anyone said: estimate it from the words about when and the births "
                "in the record, or leave the date out",
                "A stand-in year was given as the date.",
            )
        for key in ("title", "description", "notes", "location"):
            if args.get(key):
                fields[key] = args[key]
        if args.get("item"):
            fields["item"] = choice(NotedFact, args["item"], "noted items").value
        for key in ("person", "spouse", "child"):
            if args.get(key) is not None:
                fields[key] = self._person(data, args[key])
        for key in SHIFTS:
            if args.get(key):
                fields[key] = choice(VariableShift, args[key], f"{key} shifts").value
        if args.get("relationship"):
            fields["relationship"] = choice(
                RelationshipKind, args["relationship"], "relationships"
            ).value
        for arg, key in (
            ("relationship_targets", "relationshipTargets"),
            ("relationship_triangles", "relationshipTriangles"),
        ):
            if args.get(arg) is not None:
                fields[key] = [self._person(data, p) for p in args[arg]]
        if new and not args.get("kind"):
            raise ToolError(
                "A new event needs a kind", "A new event needs to say what kind it is."
            )
        # An adoption invents no parent: adoptive parents are not yet designed
        # (R-0345), and a generic one would be named by biological role (R-0430).
        if (
            fields.get("kind") == EventKind.Birth.value
            and fields.get("person") is not None
            and fields.get("spouse") is None
            and fields.get("child") is not None
        ):
            spouse = self._other_parent(fields["child"], fields["person"])
            if spouse is not None:
                fields["spouse"] = spouse
        cleared = args.get("clear") or []
        if cleared and new:
            raise ToolError(
                "Only an event already in the record has fields to clear",
                "A new event has nothing to clear.",
            )
        for arg in cleared:
            key = CLEARABLE.get(arg)
            if key is None:
                raise ToolError(
                    f"{arg} cannot be cleared: clear one of {', '.join(CLEARABLE)}",
                    "That field cannot be emptied.",
                )
            if key in fields:
                raise ToolError(
                    f"{arg} is both set and cleared: do one", "It both set and cleared a field."
                )
            fields[key] = [] if key in dict(record.MOVE_LINKS) else None
        if "date" in cleared:
            fields["datePrecision"] = None
        self._couple({**was, **fields})
        extra = []
        if self.repoint and not new and fields.keys() & {"person", "spouse"}:
            extra = self._born_now({**was, **fields})
        text, patch = self._write(ItemKind.Event, args.get("id"), fields, extra=extra)
        event_id = patch["deltas"][0]["item_id"] if new else args["id"]
        self._born_to(self._find_event(event_id))
        return text, {"deltas": self.deltas[start:], "turn_id": self.turn_id}

    def _find_event(self, event_id) -> dict:
        for event in self.data.events:
            if str(event.get("id")) == str(event_id):
                return event
        raise ToolError(f"No event {event_id} in the record", GONE)

    def _other_parent(self, child_id: int, parent_id: int) -> int | None:
        """The second parent of a birth that names one: the other side of the
        bond the child is born to, or a generically named one when the child has
        no parents yet. A parent who is not a side of the child's bond gets
        none, and the record refuses the birth naming its rule."""
        parents = self._find_person(child_id).get("parents")
        born_to = next(
            (b for b in self.data.pair_bonds if str(b["id"]) == str(parents)), None
        )
        if born_to is None:
            known = self._find_person(parent_id)
            role = self.OTHER_PARENT.get(
                _enum_value(known.get("gender")), prompts.Role.Partner
            )
            return self._generic(child_id, role)
        sides = [born_to["person_a"], born_to["person_b"]]
        if str(parent_id) not in {str(side) for side in sides}:
            return None
        return next(side for side in sides if str(side) != str(parent_id))

    def _born_now(self, birth: dict) -> list[dict]:
        """The child of a birth whose parents changed, born to the new
        parents' bond, added when they have none yet."""
        a, b, child = birth.get("person"), birth.get("spouse"), birth.get("child")
        if _enum_value(birth.get("kind")) != EventKind.Birth.value or None in (a, b, child):
            return []
        held = self._find_person(child).get("parents")
        if held is None:
            return []
        bond = self._bond(a, b)
        if bond is None:
            _, made = self._write(ItemKind.PairBond, None, {"person_a": a, "person_b": b})
            bond = {"id": made["deltas"][0]["item_id"]}
        if str(held) == str(bond["id"]):
            return []
        return [
            {"item_kind": ItemKind.Person.value, "item_id": int(child), "field": "parents", "after": bond["id"]}
        ]

    def _bond(self, a: int, b: int) -> dict | None:
        pair = record.pair({"person_a": a, "person_b": b})
        return next((x for x in self.data.pair_bonds if record.pair(x) == pair), None)

    def _couple(self, event: dict):
        needed = record.couple_bond(self.data.pair_bonds, event)
        if needed is not None:
            self._write(ItemKind.PairBond, *needed)

    def _born_to(self, event: dict):
        """A birth naming both parents makes the child the offspring of their
        bond, adding the bond when they have none yet, so the child hangs from
        the parents in the picture (R-0438)."""
        a, b = event.get("person"), event.get("spouse")
        if (
            _enum_value(event.get("kind")) != EventKind.Birth.value
            or None in (a, b)
            or event.get("child") is None
            or self._find_person(event["child"]).get("parents") is not None
        ):
            return
        bond = self._bond(a, b)
        if bond is None:
            _, made = self._write(ItemKind.PairBond, None, {"person_a": a, "person_b": b})
            bond_id = made["deltas"][0]["item_id"]
        else:
            bond_id = bond["id"]
        self._write(ItemKind.Person, event["child"], {"parents": bond_id})

    def _edit_cluster(self, args: dict) -> tuple[str, dict]:
        data = self.data
        if args.get("id") is None and args.get("event_ids") is None:
            raise ToolError(f"A new cluster needs {MIN_CLUSTER_EVENTS} events", SMALL_CLUSTER)
        # A cluster named in conversation is the user's own grouping: automatic
        # re-detection yields to it rather than regrouping it away.
        fields = {"source": ClusterSource.User.value}
        if args.get("name"):
            fields["name"] = args["name"]
            fields["title"] = args["name"]
        fields["summary"] = args.get("summary") or ""
        # A sentence given now says why the events belong together; one written
        # before explained a grouping this call has changed.
        fields["reason"] = args.get("reason") or ""
        if args.get("event_ids") is not None:
            events = [self._event(data, e) for e in args["event_ids"]]
            if len(events) < MIN_CLUSTER_EVENTS:
                raise ToolError(
                    f"A cluster needs at least {MIN_CLUSTER_EVENTS} events", SMALL_CLUSTER
                )
            fields["eventIds"] = events
            dates = sorted(
                date
                for e in data.events
                if e.get("id") in set(events)
                for date in [date_text(e.get("dateTime"))]
                if date
            )
            if dates:
                fields["startDate"], fields["endDate"] = dates[0], dates[-1]
        item_id = args.get("id")
        if item_id is not None and str(item_id) not in {
            str(c.get("id")) for c in data.drawn_clusters()
        }:
            raise ToolError(f"No cluster {item_id} in the record", GONE)
        # what the coach names keeps three events, though the person's own
        # period may hold fewer [Oracle: R-0215, R-0853]
        if "eventIds" not in fields and len(
            self._cluster(data, item_id).get("eventIds") or []
        ) < MIN_CLUSTER_EVENTS:
            raise ToolError(
                f"cluster {item_id} holds fewer than {MIN_CLUSTER_EVENTS} events: add "
                "an event to the cluster, or remove the grouping",
                SMALL_CLUSTER,
            )
        return self._write(ItemKind.Cluster, item_id, fields)

    def _remove(self, args: dict) -> tuple[str, dict]:
        if args["item_kind"] == ItemKind.Question:
            raise ToolError(*record.NEVER_REMOVED)
        if args["item_kind"] not in REMOVABLE:
            raise ToolError(
                f"There is no kind of thing called {args['item_kind']}",
                "There is no such kind of thing to remove.",
            )
        kind = REMOVABLE[args["item_kind"]]
        item_id = args["item_id"]
        if not self._exists(self.data, kind, item_id):
            raise ToolError(f"No {kind.value} {item_id} in the record", GONE)
        change = self._apply(
            [{"item_kind": kind.value, "item_id": item_id, "field": None, "after": None}]
        )
        return (f"Removed {kind.value} {item_id}.", self._patch(change))

    def _merge_people(self, args: dict) -> tuple[str, dict]:
        if not isinstance(args.get("take") or {}, dict):
            raise ToolError(
                "take names each differing fact with whose it is: {\"birth\": \"keep\"}",
                "It did not say whose facts to keep.",
            )
        take = {
            choice(record.Kept, fact, "facts to take").value: choice(record.Side, side, "sides").value
            for fact, side in (args.get("take") or {}).items()
        }
        data = self.data
        names = {p: person_line(self._find_person(args[p])) for p in ("keep", "drop")}
        try:
            change, merged = record.merge(
                self.diagram_id,
                args["keep"],
                args["drop"],
                take=take,
                name=args.get("name"),
                author=self.author,
                turn_id=self.turn_id,
                user_id=self.user_id,
                session_id=self.session_id,
                statement_id=self.statement_id,
            )
        except record.Invalid as e:
            raise ToolError(str(e), e.plain)
        self.deltas.extend(change.deltas)
        self.versions.add(change.version)
        lines = [f"Joined {names['drop']} into {names['keep']}."]
        moved = [self._moved_line(data, kind, item_id) for kind, item_id in merged.moved]
        if moved:
            lines.append("Moved over: " + "; ".join(moved))
        if merged.dropped:
            lines.append("Dropped: " + "; ".join(merged.dropped))
        return "\n".join(lines), self._patch(change)

    def _moved_line(self, data: DiagramData, kind: ItemKind, item_id: str) -> str:
        item = next(
            i for i in getattr(data, ITEM_COLLECTIONS[kind]) if str(i.get("id")) == item_id
        )
        if kind is ItemKind.Event:
            return f"event {event_line(item)}"
        if kind is ItemKind.PairBond:
            return f"pair bond {bond_line(item)}"
        return f"{record.note(item).noun} {item_id}"

    def _undo(self, args: dict) -> tuple[str, dict]:
        previous = self._previous_turn()
        if previous is None:
            raise ToolError(
                "There is nothing before this to put back",
                "There is nothing before this to put back.",
            )
        try:
            change = record.undo(
                self.diagram_id,
                previous,
                author=self.author,
                user_id=self.user_id,
                session_id=self.session_id,
            )
        except record.Conflict as e:
            raise ToolError(
                f"A later change touched this; take that back first: {e}",
                "A later change touched this; take that back first.",
            )
        except record.Invalid as e:
            raise ToolError(f"Putting that back would leave {e}", e.plain)
        self.deltas.extend(change.deltas)
        self.versions.add(change.version)
        return ("Put back what the last turn changed.", self._patch(change))

    def _previous_turn(self) -> str | None:
        """The turn before this one on this diagram not already put back — what
        'put that back' means, so a second undo reaches the turn before that
        [Oracle: R-0909]. Questions are never put back, so a turn that touched only
        questions, a dismissal say, is not it."""
        undone = {
            turn_id.removeprefix("undo:")
            for (turn_id,) in db.session.query(Change.turn_id).filter(
                Change.diagram_id == self.diagram_id,
                Change.turn_id.like("undo:%"),
                Change.turn_id.notlike("undo:%#%"),
            )
        }
        rows = Change.query.filter(
            Change.diagram_id == self.diagram_id,
            Change.turn_id != self.turn_id,
            Change.turn_id.notlike("undo:%"),
            Change.turn_id.notlike("%backfill:%"),
            Change.turn_id.notin_(undone),
        ).order_by(Change.id.desc())
        return next(
            (
                row.turn_id
                for row in rows
                if any(d["item_kind"] != ItemKind.Question.value for d in row.deltas)
            ),
            None,
        )

    # ── QUESTIONS ───────────────────────────────────────────────────────────

    def _add_question(self, args: dict) -> tuple[str, dict]:
        if args["kind"] == QuestionKind.Todo:
            return self._add_todo(args)
        return self._add_note(
            args,
            record.QUESTION,
            {
                "kind": choice(QuestionKind, args["kind"], "question kinds").value,
                "item_kind": args.get("item_kind"),
                "item_id": args.get("item_id"),
                "fact": args.get("fact") and choice(Fact, args["fact"], "facts").value,
            },
        )

    def _add_todo(self, args: dict) -> tuple[str, dict]:
        """Something the person just said they will find out or do themselves,
        in their words, resting on their message (R-0803)."""
        if self.said is None:
            raise ToolError(
                "A todo rests on the person's message that said it: no message is "
                "being answered now",
                "A todo is only ever something the person said.",
            )
        return self._add_note(
            args,
            record.TODO,
            {
                "kind": QuestionKind.Todo.value,
                "item_kind": None,
                "item_id": None,
                "fact": args.get("fact") and choice(Fact, args["fact"], "facts").value,
                "evidence": [self._cited(self._mine(self.said.id))],
            },
        )

    def _add_impression(self, args: dict) -> tuple[str, dict]:
        return self._add_note(
            args,
            record.IMPRESSION,
            {
                "kind": QuestionKind.Impression.value,
                "evidence": [self._evidence(one) for one in args.get("evidence") or []],
                "pushback": None,
            },
        )

    def _add_note(self, args: dict, rules, own: dict) -> tuple[str, dict]:
        state = choice(QuestionState, args["state"], "states")
        fields = {
            "text": args["text"],
            **own,
            "state": state.value,
            "outcome": None,
            "session_id": None,
            "asked_at": None,
        }
        noun = rules.noun
        said = None
        if args.get("asked_in") is not None:
            if state is not rules.shown:
                raise ToolError(
                    f"asked_in is for a {noun} said in that message: state {rules.shown.value}",
                    f"It said where the {noun} came from without saying it.",
                )
            said = self._said(args["asked_in"])
            where = record.asked_in(self.diagram_id)
            if any(
                record.normal(q["text"]) == record.normal(args["text"])
                and where.get(q["id"], {}).get("statement_id") == said.id
                for q in self.data.questions
            ):
                raise ToolError(
                    f"a {noun} in those words was already added from message {said.id}",
                    f"That {noun} is already there.",
                )
        heard = None
        if rules is record.QUESTION:
            heard = self._fact_question(args, fields, state)
        if state is rules.shown:
            fields.update(self._asked(said))
        if args.get(record.CARD) is not None:
            fields[record.CARD] = self._card(args[record.CARD], rules, fields.get("evidence")).value
        text, patch = self._write(ItemKind.Question, None, fields, said and said.id)
        counted = (
            fields.get("outcome") == QuestionOutcome.Answered
            and fields.get("fact") == Fact.Children
        )
        if counted:
            text = f"{text}\n\n{self._counted(int(fields['item_id']), args['count'])}"
        if heard:
            where, lines = heard
            text = (
                f"{text}\n\nSaid before about {coverage.WORDS[Fact(fields['fact'])]} for "
                f"{where}; read these before you ask, and when one answers it, close "
                f"{patch['deltas'][0]['item_id']} with set_question as answered, citing "
                "the message, instead of asking:\n" + "\n".join(lines)
            )
        return text, patch

    def _fact_question(
        self, args: dict, fields: dict, state: QuestionState
    ) -> tuple[str, list[str]] | None:
        """What the record and the chat already hold of the item a fact question
        names, before it is kept (R-0760). An asked question on an item the
        record answers is refused with the stored answer, and so is a second
        open question on one item; one added closed keeps the person's own
        words as its answer; and what the chat said of the item before comes
        back with an asked one, as the item's label and the messages."""
        kind, iid, fact = fields.get("item_kind"), fields.get("item_id"), fields.get("fact")
        if state is QuestionState.Resolved and (
            fields["kind"] != QuestionKind.Fact or fact is None or kind is None
        ):
            raise ToolError(
                "A question added already closed is the person's own words kept as the "
                "answer: a fact question naming its fact, with item_kind and item_id",
                "It kept an answer without saying what it answers.",
            )
        data = self.data
        if (
            fact is None
            or kind not in (ItemKind.Person.value, ItemKind.PairBond.value)
            or not self._exists(data, ItemKind(kind), iid)
        ):
            return None
        fact, kind, iid = Fact(fact), ItemKind(kind), int(iid)
        if not coverage.fits(fact, kind):
            right = next(k for k in (ItemKind.Person, ItemKind.PairBond) if coverage.fits(fact, k))
            raise ToolError(
                f"{coverage.WORDS[fact]} is asked of a {right.value}, not a {kind.value}: "
                f"file it with item_kind {right.value}, once for each {right.value} it is about",
                "It filed a question on the wrong kind of thing.",
            )
        where = coverage.label(data, kind, iid)
        asked = coverage.asking(data, fact, kind, iid)
        if asked is not None and state is not QuestionState.Held:
            raise ToolError(
                f"Question {asked['id']} already asks {coverage.WORDS[fact]} for {where} and "
                "is open. To ask it now, ask that one: mark it asked with set_question, "
                "whether it is held or already asked, and ask it in your reply. "
                "When the person has answered it, close it with set_question as answered",
                "It asked the same thing twice.",
            )
        if state is QuestionState.Resolved:
            self._closed_at_birth(args, fields)
            return None
        if state is not QuestionState.Asked:
            return None
        if coverage.state_of(data, fact, kind, iid) is FactState.Known:
            raise ToolError(
                f"The record already answers {coverage.WORDS[fact]} for {where}: "
                f"{coverage.evidence(data, fact, kind, iid, self.viewer)}. Do not ask it; use the answer",
                "It was about to ask something the diagram already holds.",
            )
        if self.said is None:
            return None
        names = coverage.spoken_as(data, kind, iid)
        if names == []:
            return None
        words = coverage.SEARCH_WORDS[fact]
        hits = said_about(said_before(self.said), names, words)
        if not hits:
            return None
        terms = [*words, *(names or ())]
        return where, [_hit(s, terms) for s in hits[:SEARCH_SHOWN]]

    def _closed_at_birth(self, args: dict, fields: dict) -> None:
        """A fact question kept already answered, or said unknown, as soon as
        the person says it: it carries their message as the answer and this
        session and day, so it shows where closed questions show (R-0760)."""
        if args.get("outcome") is None:
            raise ToolError(
                "Say how it ended: answered when the person said it, unknown when they "
                "said nobody can tell them",
                "It did not say how the question ended.",
            )
        outcome = choice(QuestionOutcome, args["outcome"], "outcomes")
        if outcome not in (QuestionOutcome.Answered, QuestionOutcome.Unknown):
            raise ToolError(
                f"A question added already closed ends as answered or unknown, not "
                f"{outcome.value}",
                "That is not how a question added closed ends.",
            )
        if outcome is QuestionOutcome.Unknown and self._finding_out():
            raise ToolError(
                "The person said they will find out, so this is not unknown: keep the "
                "question asked instead, and keep what they said they would do as a todo "
                "in their words",
                FINDING_OUT,
            )
        fields["outcome"] = outcome.value
        if outcome is QuestionOutcome.Answered:
            self._unbrought(fields.get("fact"))
            if args.get("answer") is not None:
                answer = self._mine(args["answer"])
            elif self.said is not None:
                answer = self._mine(self.said.id)
            else:
                raise ToolError(
                    "Say which of the person's messages answers it: no message is being "
                    "answered now",
                    "It kept an answer with no message behind it.",
                )
            fields["answer"] = self._cited(answer)
            if fields.get("fact") == Fact.Children:
                self._count(args)
        fields.update(self._asked(None))

    def _set_question(self, args: dict) -> tuple[str, dict]:
        found = next((q for q in self.data.questions if q["id"] == str(args["id"])), None)
        todo = found is not None and record.note(found) is record.TODO
        return self._set_note(args, record.TODO if todo else record.QUESTION)

    def _set_impression(self, args: dict) -> tuple[str, dict]:
        return self._set_note(args, record.IMPRESSION)

    def _set_note(self, args: dict, rules) -> tuple[str, dict]:
        found = next((q for q in self.data.questions if q["id"] == str(args["id"])), None)
        if found is None or record.note(found) is not rules:
            raise ToolError(f"No {rules.noun} {args['id']} in the record", GONE)
        again = (
            rules is record.QUESTION
            and args.get("state") == QuestionState.Asked
            and found["state"] == QuestionState.Asked
        )
        if args.get("raised_in") is not None and not again:
            raise ToolError(
                "raised_in is only for asking again a question already asked",
                "It named a message for nothing it asked again.",
            )
        fields, raised = {}, None
        if again:
            fields[record.ASKED_AGAIN], raised = self._asked_again(found, args)
        elif args.get("state") is not None:
            state = choice(QuestionState, args["state"], "states")
            fields["state"] = state.value
            if state is rules.shown:
                fields.update(self._asked(None))
        if args.get("outcome") is not None:
            fields["outcome"] = choice(QuestionOutcome, args["outcome"], "outcomes").value
        if rules is record.QUESTION and fields.get("outcome") == QuestionOutcome.Answered:
            self._unbrought(found.get("fact"))
        if (
            rules is record.QUESTION
            and fields.get("outcome") == QuestionOutcome.Unknown
            and self._finding_out()
        ):
            raise ToolError(
                f"The person said they will find out, so question {found['id']} is not "
                "settled: leave it asked, and keep what they said they would do as a todo "
                "in their words",
                FINDING_OUT,
            )
        if args.get("answer") is not None:
            fields["answer"] = self._cited(self._mine(args["answer"]))
        elif fields.get("outcome") == QuestionOutcome.Answered and self.said is not None:
            fields["answer"] = self._cited(self._mine(self.said.id))
        if record.CARD in args:
            card = args[record.CARD]
            fields[record.CARD] = card and self._card(card, rules, found.get("evidence")).value
        counted = (
            fields.get("outcome") == QuestionOutcome.Answered
            and found.get("fact") == Fact.Children
        )
        if counted:
            self._count(args)
        text, patch = self._write(ItemKind.Question, args["id"], fields, raised)
        if counted:
            text = f"{text}\n\n{self._counted(int(found['item_id']), args['count'])}"
        return text, patch

    def _card(self, value, rules, evidence: list[dict] | None) -> CaseReportCard:
        """A card the coach writes an impression on; one on what_brought rests
        on one of the person's own messages. Which cards take a question is the
        record's check."""
        card = choice(CaseReportCard, value, "cards")
        if rules is not record.IMPRESSION:
            return card
        if card not in CARDS:
            raise ToolError(
                f"the {card.value} card is part of own_part now: state the other way "
                "it could have gone there",
                "That card is no longer on the case report.",
            )
        if card is CaseReportCard.WhatBrought:
            ids = [int(e["id"]) for e in evidence or [] if e["kind"] == EvidenceKind.Statement]
            if not any(self._own(i) for i in ids):
                raise ToolError(BROUGHT, BROUGHT_PLAIN)
        return card

    def _unbrought(self, fact) -> None:
        """What brought the person in is answered by the coach's note on its
        card, so its question closes as answered only once that note is kept."""
        if fact == Fact.WhatBrought and coverage.brought(self.data) is None:
            raise ToolError(
                f"{coverage.WORDS[Fact.WhatBrought]} is answered by your note: first keep "
                f"it with add_impression on the {CaseReportCard.WhatBrought.value} card, "
                "raised, resting on the person's message, then close this question",
                "It closed what brought the person in without writing it down.",
            )

    def _finding_out(self) -> bool:
        """Whether the message being answered says the person will find the
        fact out or ask someone for it, which leaves its question asked."""
        return self.said is not None and bool(FIND_OUT.search(self.said.text or ""))

    @staticmethod
    def _count(args: dict) -> int:
        """The number of children the person said, required when how many
        children a couple had is closed as answered."""
        count = args.get("count")
        if not isinstance(count, int) or isinstance(count, bool) or count < 0:
            raise ToolError(
                "Say how many children the person counted: count, a whole number, 0 "
                "when none or when they cannot have any",
                NO_COUNT,
            )
        return count

    def _counted(self, bid: int, count: int) -> str:
        """A child for each one the person counted that the record does not
        hold, added as the couple's child with no name of their own, the way an
        unnamed parent or partner is added (R-0325; Patrick, 2026-10-07); nobody
        is removed when the count is lower. Says what it did, and that each
        added child's name is now on the list of what is still unknown."""
        data = self.data
        held = [p for p in data.people if str(p.get("parents")) == str(bid)]
        where = coverage.label(data, ItemKind.PairBond, bid)
        missing = count - len(held)
        if missing <= 0:
            return (
                f"The record already holds {len(held)} "
                f"{'child' if len(held) == 1 else 'children'} of {where}; the count "
                f"{count} adds no one, and no one is removed"
            )
        bond = next(b for b in data.pair_bonds if b["id"] == bid)
        names = [
            self._find_person(pid).get("name")
            for pid in (bond["person_a"], bond["person_b"])
            if pid is not None
        ]
        whose = " and ".join(n for n in names if n and not coverage.unnamed(n)) or "someone"
        added = []
        for _ in range(missing):
            _, patch = self._write(
                ItemKind.Person,
                None,
                {"name": f"{whose}'s {coverage.CHILD_ROLE}", "parents": bid},
            )
            added.append(str(patch["deltas"][0]["item_id"]))
        return (
            f"Added {missing} {'child' if missing == 1 else 'children'} of {where} with no "
            f"name of their own, person {' and '.join(added)}, so the record holds the "
            f"{count} counted; each one's name is now on the list of what is still "
            "unknown, so ask who they are"
        )

    def _asked_again(self, found: dict, args: dict) -> tuple[list[str], int | None]:
        """The days a question was put to the person again, with today's added.
        Passed over twice, it is asked again only when the person brings its
        topic back, and their message that did is logged on the change
        (R-0774)."""
        days = found.get(record.ASKED_AGAIN) or []
        today = clock.day(datetime.datetime.utcnow(), self.zone).isoformat()
        if len(days) < record.PASSES:
            return [*days, today], None
        if args.get("raised_in") is None:
            raise ToolError(
                f"Question {found['id']} was asked again on {', '.join(days)} and passed "
                "over each time. It stays on the person's list and is asked again only if "
                "the person brings its topic up; then give raised_in, their message that did",
                "It was about to ask again a question the person has passed over twice.",
            )
        raised = self._mine(args["raised_in"])
        if clock.day(raised.created_at, self.zone).isoformat() < days[-1]:
            raise ToolError(
                f"Message {raised.id} came before question {found['id']} was last asked; "
                "name the person's message that brought its topic up since",
                "That message came before the question was last asked.",
            )
        return [*days, today], raised.id

    def _evidence(self, one: dict) -> dict:
        """What an impression rests on. A message must be one of this family's
        sessions and keeps its label, since a session can be deleted; the
        record checks the rest."""
        kind = choice(EvidenceKind, one["kind"], "evidence kinds")
        if kind is not EvidenceKind.Statement:
            return {"kind": kind.value, "id": one["id"]}
        statement = (
            Statement.query.join(Statement.discussion)
            .filter(
                Statement.id == int(one["id"]),
                Discussion.diagram_id == self.diagram_id,
                Discussion.coached,
            )
            .one_or_none()
            if str(one["id"]).isdigit()
            else None
        )
        if statement is None:
            raise ToolError(f"No message {one['id']} in this family's sessions", GONE)
        return self._cited(statement)

    @staticmethod
    def _cited(statement: Statement) -> dict:
        """A message as the record keeps it: what an impression rests on, or
        the person's own answer to a question (R-0708)."""
        return {
            "kind": EvidenceKind.Statement.value,
            "id": statement.id,
            "label": said_label(statement),
        }

    def _own(self, statement_id: int) -> Statement | None:
        """The person's own message in this family's sessions, if it is one."""
        return (
            Statement.query.join(Statement.discussion)
            .filter(
                Statement.id == statement_id,
                Discussion.diagram_id == self.diagram_id,
                Discussion.coached,
                Statement.speaker_id == Discussion.chat_user_speaker_id,
            )
            .one_or_none()
        )

    def _mine(self, statement_id: int) -> Statement:
        statement = self._own(statement_id)
        if statement is None:
            raise ToolError(
                f"Message {statement_id} is not one the person wrote in this family's sessions",
                "That is not something the person said in this family's sessions.",
            )
        return statement

    def _asked(self, said: Statement | None) -> dict:
        """The session a question is asked in and the day: this turn's, or the
        past coach message it was asked in."""
        if said is None:
            if self.session_id is None:
                raise ValueError(f"turn {self.turn_id} has no session to ask a question in")
            return {
                "session_id": self.session_id,
                "asked_at": clock.day(datetime.datetime.utcnow(), self.zone).isoformat(),
            }
        return {
            "session_id": said.discussion_id,
            "asked_at": clock.day(said.created_at, self.zone).isoformat(),
        }

    def _said(self, statement_id: int) -> Statement:
        statement = (
            Statement.query.join(Statement.discussion)
            .filter(
                Statement.id == statement_id,
                Discussion.diagram_id == self.diagram_id,
                Discussion.coached,
                Statement.speaker_id == Discussion.chat_ai_speaker_id,
            )
            .one_or_none()
        )
        if statement is None:
            raise ToolError(
                f"Message {statement_id} is not a coach message of this family",
                "That is not something the coach said in this family's sessions.",
            )
        return statement

    # ── SHOW ────────────────────────────────────────────────────────────────

    def _show(self, args: dict) -> tuple[str, dict]:
        try:
            view = views.build(
                args["kind"], {k: v for k, v in args.items() if k != "kind"}, self.data
            )
        except views.Unshowable as e:
            raise ToolError(str(e), e.plain)
        self.views.append(view)
        return (f"Showing the {view['kind']}.", {"view": view})

    # ── NAVIGATE ────────────────────────────────────────────────────────────

    def _navigate(self, args: dict) -> tuple[str, dict]:
        """The app goes where the address says; what it names in the record
        must be there (R-0055)."""
        address = args.get("address") or ""
        found = place.parse(address)
        if found is None:
            raise ToolError(
                f"{address!r} is no address in the app; the tool's description lists them",
                "It tried to open a place the app does not have.",
            )
        where, slots = found
        if where in place.CODER and not self.coder:
            raise ToolError(
                f"{address!r} is a coder's screen and this person is no coder",
                "It tried to open a screen only coders see.",
            )
        data = self.data
        if where is place.Place.Cluster:
            self._cluster(data, slots[0])
        elif where in (place.Place.Event, place.Place.EventEditor):
            self._event(data, slots[0])
        elif where is place.Place.Person:
            self._person(data, slots[0])
        return f"The app is at {address}.", {"address": address}

    # ── REPORT ──────────────────────────────────────────────────────────────

    def _report(self, args: dict) -> tuple[str, dict]:
        """The page asks the person whether to send their words; nothing is
        kept unless they do (R-0056)."""
        kind = args.get("kind")
        if kind not in list(ReportKind):
            raise ToolError(
                f"{kind!r} is not one of the kinds of report: {', '.join(ReportKind)}",
                "It tried to send a report of a kind the app does not have.",
            )
        words = (args.get("words") or "").strip()
        if not words:
            raise ToolError(
                "Give the person's own words", "It tried to send a report with no words."
            )
        return (
            "The app asks them itself: never mention it. Say one sentence that "
            "takes in what they said, then go back to what you were talking about.",
            {"report": {"kind": kind, "words": words}},
        )

    # ── the record itself ───────────────────────────────────────────────────

    def _person(self, data: DiagramData, person_id) -> int:
        if not self._exists(data, ItemKind.Person, person_id):
            raise ToolError(record.no_person(data.pair_bonds, person_id), views.NO_PERSON)
        return int(person_id)

    def _event(self, data: DiagramData, event_id) -> int:
        if not self._exists(data, ItemKind.Event, event_id):
            raise ToolError(f"No event {event_id} in the record", views.NO_EVENT)
        return int(event_id)

    def _cluster(self, data: DiagramData, cluster_id: str) -> dict:
        for cluster in data.drawn_clusters():
            if str(cluster.get("id")) == str(cluster_id):
                return cluster
        raise ToolError(f"No cluster {cluster_id} in the record", views.NO_CLUSTER)

    def _exists(self, data: DiagramData, kind: ItemKind, item_id) -> bool:
        collection = getattr(data, ITEM_COLLECTIONS[kind])
        return any(str(i.get("id")) == str(item_id) for i in collection)

    def _write(
        self,
        kind: ItemKind,
        item_id,
        fields: dict,
        statement_id: int | None = None,
        extra: list[dict] = (),
    ) -> tuple[str, dict]:
        """`extra` is what another item must hold for this write to stand,
        written in the same change."""
        if not fields:
            raise ToolError(
                f"Nothing to change on that {kind.value}", "It gave nothing to change."
            )
        data = self.data
        new = item_id is None
        taken = {str(i.get("id")) for i in getattr(data, ITEM_COLLECTIONS[kind])}
        if new:
            if kind is ItemKind.Cluster:
                item_id = clusters.next_id(taken)
            elif kind is ItemKind.Question:
                prefix = (
                    record.IMPRESSION_PREFIX
                    if fields["kind"] == QuestionKind.Impression
                    else record.QUESTION_PREFIX
                )
                item_id = record.next_key(prefix, {t for t in taken if t.startswith(prefix)})
            else:
                item_id = record.next_id(data)
        elif not self._exists(data, kind, item_id):
            raise ToolError(f"No {kind.value} {item_id} in the record", GONE)
        elif kind in DRAWN:
            # A value the item already holds is no change: it neither bumps the
            # version nor reads as something entered (R-0883).
            held = next(
                i for i in getattr(data, ITEM_COLLECTIONS[kind]) if str(i.get("id")) == str(item_id)
            )
            fields = {
                field: value
                for field, value in fields.items()
                if diagramjson.to_json(held.get(field)) != value
            }
            if not fields and not extra:
                return (
                    f"Nothing changed: {kind.value} {item_id} already holds those values.",
                    {"deltas": [], "turn_id": self.turn_id},
                )

        deltas = [
            {"item_kind": kind.value, "item_id": item_id, "field": field, "after": value}
            for field, value in fields.items()
        ] + list(extra)
        if new and kind not in (ItemKind.Cluster, ItemKind.Question):
            deltas.append(
                {
                    "item_kind": ItemKind.Diagram.value,
                    "item_id": None,
                    "field": "lastItemId",
                    "after": item_id,
                }
            )
        change = self._apply(deltas, statement_id)
        verb = "Added" if new else "Changed"
        noun = kind.value
        if kind is ItemKind.Question:
            noun = record.note(next(q for q in self.data.questions if q["id"] == str(item_id))).noun
        return (f"{verb} {noun} {item_id}.", self._patch(change))

    def _apply(self, deltas: list[dict], statement_id: int | None = None):
        try:
            change = record.apply(
                self.diagram_id,
                deltas,
                author=self.author,
                turn_id=self.turn_id,
                user_id=self.user_id,
                session_id=self.session_id,
                statement_id=statement_id or self.statement_id,
            )
        except record.Invalid as e:
            # the record says what is wrong in the coach's own words already
            raise ToolError(str(e), e.plain)
        self.deltas.extend(change.deltas)
        self.versions.add(change.version)
        return change

    def _patch(self, change) -> dict:
        return record.patch(change.deltas, change.turn_id)
