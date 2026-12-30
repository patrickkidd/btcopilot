# Diagram Data Model Reference

Schema definitions and validation rules for the diagram data structures.

For how AI-extracted data flows through the PDP, see
[specs/PDP_DATA_FLOW.md](specs/PDP_DATA_FLOW.md). For how data syncs between
apps and server, see [DATA_SYNC_FLOW.md](../../familydiagram/doc/specs/DATA_SYNC_FLOW.md).

---

## DiagramData (Top-level Container)

```python
@dataclass
class DiagramData:
    people: list[Person] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    pair_bonds: list[PairBond] = field(default_factory=list)
    pdp: PDP = field(default_factory=PDP)
    lastItemId: int = field(default=0)

    # Scene collections (managed by Qt frontend)
    emotions: list = field(default_factory=list)
    multipleBirths: list = field(default_factory=list)
    layers: list = field(default_factory=list)
    layerItems: list = field(default_factory=list)
    items: list = field(default_factory=list)
    pruned: list = field(default_factory=list)

    # Metadata
    version: int | None = None
    versionCompat: int | None = None
    name: str | None = None

    # UI flags
    hideNames: bool = False
    showAliases: bool = False
    scaleFactor: float = 1.0
    # ... other UI flags

    # Clusters
    clusters: list = field(default_factory=list)
    clusterCacheKey: str | None = None
```

Stored as a pickle blob in `diagrams.data` (PostgreSQL `LARGEBINARY`). All 40+
fields are loaded dynamically via `dataclasses.fields()` — never a hardcoded
subset.

---

## Person

```python
@dataclass
class Person:
    id: int | None = None
    name: str | None = None
    last_name: str | None = None
    nick_name: str | None = None
    gender: str | None = None
    parents: int | None = None       # PairBond ID
    confidence: float | None = None  # 1.0 = committed, 0.0-0.9 = PDP
```

**ID Convention** (shared across Person, Event, PairBond):
- Positive integers: committed diagram items
- Negative integers: uncommitted PDP items
- IDs 1 and 2 reserved for User and Assistant

**Parents**: Single PairBond ID (not a list). A person has exactly one pair of
biological parents. The PairBond must exist before the Person can reference it.
Used by F1 people matching as a tiebreaker — resolves PairBond → parent person
names → fuzzy-matches against GT parent names. See [F1_METRICS.md](../archive/2026-09-F1_METRICS.md#people-matching).

**PDPDeltas can reference positive IDs** to update committed items (e.g.
setting `parents` on the speaker after learning who their parents are).

---

## Event

```python
@dataclass
class Event:
    id: int
    kind: EventKind
    person: int | None = None
    spouse: int | None = None
    child: int | None = None
    title: str | None = None
    description: str | None = None
    dateTime: str | None = None
    endDateTime: str | None = None
    dateCertainty: DateCertainty = DateCertainty.Certain
    dateEvidence: str | None = None
    location: str | None = None
    symptom: VariableShift | None = None
    anxiety: VariableShift | None = None
    relationship: RelationshipKind | None = None
    relationshipTargets: list[int] = field(default_factory=list)
    relationshipTriangles: list[int] = field(default_factory=list)
    functioning: VariableShift | None = None
    item: NotedFact | None = None
    confidence: float | None = None
```

`dateCertainty` says how far `dateTime` can be trusted when events are matched: `unknown` (any date matches), `approximate` (within 365 days), `certain` (within 7 days, the default); how the coach marks it is [Oracle: R-0855]. `location` is where the event happened, free text.

`dateEvidence` holds the person's or coder's own words about when, verbatim ("around high school", "after Mema died"), a fact that they said it, never the coach's or the scribe's working-out; absent on events written before it [Oracle: R-0957]. An event is always kept: when anything was said about when it carries an estimate marked unknown, placed by one of three kinds (a time said, an order said or one that follows from the family structure, or a standing pattern with no date); an event is left undated only when the conversation gave no hint of when, and a stand-in day (1 January 1900 or 1970, year 1) is refused by the event tool unless words in `dateEvidence` place it [Oracle: R-0956, R-0958]. The coach keeps adjusting an unknown date as evidence comes in [Oracle: R-0959]. Two events with no date are never the same event by the duplicate rule [Oracle: R-0489]. `flask admin diagrams redate plan|apply|undo` re-dates the events already stored at a stand-in day by rereading the conversation each was written from [Oracle: R-0960]. On a coder's copy it also rereads the dates the scribe set itself that no one said, one before the birth of the event's person or an estimate marked unknown or approximate with no `dateEvidence`, on a copy not deleted, using the birth dates from the copy or, for the case's person, from the case; an estimate is rewritten only when the words give a time, and anything else is left as it is [Oracle: R-0979].

`item` is set only on a noted event that records an item of the basic data
about its `person`: one of `schooling`, `work`, `health`, `places` (where they
lived). The record refuses it on any other kind. The coach sets it with
`edit_event`; coverage then counts that item as known.

---

## PairBond

```python
@dataclass
class PairBond:
    id: int | None = None
    person_a: int | None = None
    person_b: int | None = None
    confidence: float | None = None
```

Represents a reproductive/emotional pair bond. Central to Bowen theory.

**Two creation paths** (system deduplicates via `_pair_bond_exists()`):
1. **Explicit**: AI/auditor creates PairBond directly ("my parents are Mary and
   John")
2. **Inferred**: System auto-creates at commit time when a committed event
   requires a PairBond between its person and spouse but none exists.
   - `_create_inferred_pair_bond_items()` handles non-offspring `isPairBond()`
     events: Bonded, Married, Separated, Divorced
   - `_create_inferred_birth_items()` handles Birth/Adopted events, also
     inferring missing people (spouse, child) and setting `child.parents`

Explicit extraction is primary. Inference is fallback. See decision log
2026-02-14.

---

## PDP (Pending Data Pool)

```python
@dataclass
class PDP:
    people: list[Person] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    pair_bonds: list[PairBond] = field(default_factory=list)
```

Container for AI-extracted items awaiting user confirmation. All items have
negative IDs. For how data enters and exits the PDP, see
[specs/PDP_DATA_FLOW.md](specs/PDP_DATA_FLOW.md).

---

## PDPDeltas (Change Set)

```python
@dataclass
class PDPDeltas:
    people: list[Person] = field(default_factory=list)
    events: list[Event] = field(default_factory=list)
    pair_bonds: list[PairBond] = field(default_factory=list)
    delete: list[int] = field(default_factory=list)
```

Per-statement change set produced by AI extraction. Can contain negative IDs
(new PDP items) and positive IDs (updates to committed diagram items).

---

## Enums

### EventKind

```python
class EventKind(enum.Enum):
    Bonded = "bonded"
    Married = "married"
    Birth = "birth"
    Adopted = "adopted"
    Separated = "separated"
    Divorced = "divorced"
    Shift = "shift"
    Noted = "noted"
    Death = "death"
```

**Taxonomy** (used in 2-pass extraction split):
- **Structural events** (`isStructural()`): birth, death, married, bonded, separated, divorced, adopted. Represent family structure changes. Extracted in Pass 1. A shift and a noted event are not structural.
- **Shift events** (`kind == Shift`): SARF-coded incidents — symptom/anxiety/functioning/relationship changes at a point in time. Extracted in Pass 2.

`isPairBond()` returns True for: Bonded, Married, Birth, Adopted,
Separated, Divorced. These require a Marriage (pair bond) in the Qt scene.

### VariableShift

```python
class VariableShift(enum.StrEnum):
    Up = "up"
    Down = "down"
    Same = "same"
```

### RelationshipKind

```python
class RelationshipKind(enum.Enum):
    Fusion = "fusion"
    Conflict = "conflict"
    Distance = "distance"
    Overfunctioning = "overfunctioning"
    Underfunctioning = "underfunctioning"
    Projection = "projection"
    DefinedSelf = "defined-self"
    Toward = "toward"
    Away = "away"
    Inside = "inside"
    Outside = "outside"
    Cutoff = "cutoff"
```

### Fact and FactState (the basic data's checklist)

The items of the basic data a family evaluation gathers, each on one person or
one couple; the checklist itself is never stored but worked out from the record
by `btcopilot/coverage.py` (see [COVERAGE.md](../COVERAGE.md)).

```python
class Fact(enum.StrEnum):
    # on a person
    Name, BirthDate, Alive, DeathDate, CauseOfDeath, Schooling, Work, Health,
    Marriages, Places, Contact, LifeCourse, Order, Sex, Parents, Stress
    # on a couple
    Children, Met

class NotedFact(enum.StrEnum):
    Schooling, Work, Health, Places  # the same values as in Fact

class FactState(enum.StrEnum):
    Known = "known"
    Asked = "asked"
    SaidUnknown = "said_unknown"
    Declined = "declined"
    NotAsked = "not_asked"
```

A question in `DiagramData.questions` carries `fact`, a `Fact` value or null.
Only a fact question linked to a person or a couple (`item_kind` person or
pair_bond) may name one. Asked and not yet closed it makes the item asked.
Closed as `fact` or `answered` it makes the item known,
as `unknown` said unknown, as `declined_by_user` or `declined_in_chat`
declined; one held or let go says nothing. The last such question wins. Removing the person or couple drops the
link and the `fact` together.

A question or an impression carries `case_report_card`, a `CaseReportCard`
(`main_guess`, `what_brought`, `couple`, `own_part`, `choice`, `work_on`, `coach_guess`) or null: the case report card
the coach put it on (R-0709). Only the coach writes it. A question goes only on
`own_part` or `choice`, and an entry kept for later (held) on none. Putting an
entry on a card takes the card off the entry of the same kind that held it, in
the same change; `work_on` and `coach_guess` keep the three newest impressions. A question
closed as `answered` may carry `answer`, `{kind: "statement", id, label}`, the
person's own message that answered it, kept the way an impression keeps a
message it rests on; on the `own_part` question it is the person's view of
their own part (R-0708). Neither needs a column or a migration: the questions
list lives in the diagram's data.

A question carries `asked_again_on`, a list of ISO days or absent: each day the
coach asked it once more, past the first time, whose day `asked_at` holds
(R-0774). The coach asks again by marking an asked question asked with
`set_question`, which adds that day; the record takes it only on a question
still asked, one day at a time. With two days and no answer the question is
passed over: the map stops showing it as waiting, it stays open and listed on
the page, and the tool asks it again only with `raised_in`, the person's message
that brought its topic back, which the change row keeps as its `statement_id`.
The questions catch-up fills it for records from before, one change row per
coach message that asked again.

Each coach turn's done row in `turn_events` carries
`coverage: {before: counts, after: counts}`, where counts is
`{required, known, asked, said_unknown, declined, not_asked}`.

---

## Validation & Constraints

### Shared ID Namespace

People, Events, and PairBonds share a single ID namespace. A person ID -1 and
an event ID -1 would collide — this is invalid. Validation rejects deltas with
ID collisions across entity types.

### Person Constraints
- At most one `parents` PairBond
- Deduplication by name during extraction

### Event Constraints
- One event per variable shift (merge by timestamp + people + variables)
- Relationship events require `relationshipTargets` or `relationshipTriangles`
- Triangle requires 2 inside + 1 outside (or vice versa)
- `birth`/`adopted` use `child` field; all other kinds use `person` field
- PairBond kinds (`married`, `bonded`, `separated`, `divorced`) require `spouse`

### Event.description Rules (source of truth: Pro app `Event.updateDescription`)
- **Self-describing kinds** (`EventKind.isSelfDescribing()`): `birth`, `adopted`,
  `married`, `separated`, `divorced`, `bonded`, `death` — description
  auto-generated from kind name. `noted` says its own description, which is required.
  User-typed description not required.
- **`shift`**: description **required** — describes what happened

### Event.title Rules [Oracle: R-0681]
- **`noted` and `shift`**: title **required** — a complete phrase of 2 to 4 words,
  readable alone, naming no one the event links. It is the words beside the person
  in the picture and every short label (the list, chips, tool lines). The
  description is one short sentence of what happened; the notes hold any length.
- Self-describing kinds carry no title. Readers never cut a description into a
  title; an event that needs one and has none fails (`schema.event_title`).
- Events older than titles get theirs from `flask admin titles fill`.

### Confidence Levels
- 1.0 = committed diagram item
- 0.0-0.9 = PDP item (extraction confidence)

---

## Persistence

### Diagram Model

`btcopilot/pro/models/diagram.py`

```python
class Diagram(db.Model, ModelMixin):
    __tablename__ = "diagrams"
    user_id = Column(Integer, ForeignKey("users.id"))
    name = Column(String)
    data = Column(LargeBinary)  # Pickled DiagramData dict
    version = Column(Integer)
    case_report_forced_out_of_date = Column(Boolean)
    ground_truth_diagram_id = Column(Integer, ForeignKey("diagrams.id"))
    # ...
```

`case_report_forced_out_of_date`: true while the FD-381 catch-up has marked the
case report out of date, apart from the change-date check, until a Refresh writes
its cards [Oracle: R-0772].

`ground_truth_diagram_id`: set on a diagram that cuts were taken from, it names the diagram the
coding meeting writes its results into (what it keeps, changes and finds every coder agreed
on), numbered on its own; null until a meeting first writes for a cut of it. That diagram
belongs to the admin who made it and is never listed, like a coding copy (R-0951); every later
cut of the same diagram writes into it too, each kept entry as a new one, never matched to a
person already there [Oracle: R-0986].

`get_diagram_data()` / `set_diagram_data()` handle pickle
serialization/deserialization. Version tracking and transport mechanics are in
[DATA_SYNC_FLOW.md](../../familydiagram/doc/specs/DATA_SYNC_FLOW.md).

### Discussion Model

`btcopilot/models/discussion.py`. A `discussions` row is a session. `kind`
(`DiscussionKind`: chat, recording, note) says what it holds; `Discussion.coached`
is the one rule for "a conversation with the coach", true for every kind but
recording, and every reader of sessions or statements outside the coders' side
goes through it [Oracle: R-1017].

`sent_in_statement_id` (nullable, a foreign key to `statements.id`): the statement
a recording's session arrived with; null on chat and note sessions. A
recording sent in the chat keeps its turns of talk as a session of kind
recording on the same diagram for the same user, with no chat speakers: one
`speakers` row per speaker (the clinician `expert`, everyone else `subject`,
`person_id` when the speaker is a person of the diagram) and one `statements`
row per turn of talk, in order, with no turn id. Deleting the session that holds
the message deletes the recording's session with it [Oracle: R-1017, R-1018].

### Unsent Recording Model

`btcopilot/models/unsentrecording.py`, table `unsent_recordings`. One row per recording
a person has not sent yet: whose it is, the diagram it is for, its state
(`RecordingState`), how much sound the server holds, the transcript once it is in, and
the names, title and day chosen so far. The sound itself is in files in the recordings
folder, never in the database. The send stores the message and deletes the row in one
commit; a row not sent expires 30 days after it was made [Oracle: R-1055, R-1058,
R-1059, R-1061]. Fields and states: the `unsent_recordings` row of
[API.md](../API.md).

### Statement Model

`btcopilot/models/statement.py`

```python
class Statement(db.Model, ModelMixin):
    __tablename__ = "statements"
    text = Column(Text)
    discussion_id = Column(Integer, ForeignKey("discussions.id"))
    pdp_deltas = Column(JSON)  # asdict(PDPDeltas)
    approved = Column(Boolean, default=False)
    # ...
```

### Notices and notifications

`btcopilot/models/notice.py`, `btcopilot/models/notification.py`

A `notices` row is a product message written once with who it is for:
`title` (100), `body` (300), `link` (`NoticeLink`: account, coach_settings,
task, agenda; null opens nothing), `audience` (`Audience`: everyone, role,
people) with `role` exactly when role and `user_ids` (a JSON list) exactly when
people, `starts_at` and `ends_at` (both optional, UTC), `created_by`.

A `notifications` row is one delivery to one person: `kind`
(`NotificationKind`: coach, task, reminder, notice) and exactly the one pointer
its kind names, `statement_id`, `cut_id` or `notice_id`, enforced by a check;
`channel` (`NotificationChannel`: push, email, app); `opened_at`, stamped on
open or dismiss. One row per person and notice, enforced by a unique key. A
notice's rows are made and sent when it is sent; someone who joins its audience
later gets a row, in the app only, when they next open it while it runs.

### Reports

`btcopilot/models/report.py`, written only through `btcopilot/reports.py`
[Oracle: R-0056]

A `reports` row is one bug or piece of feedback the coach offered from the
conversation: `kind` (`ReportKind`: bug, the app or the coach behaving wrongly
as the person experienced it; feedback, a wish or a dislike about the app),
`status` (`ReportStatus`: sent, declined), and optionally the person
(`user_id`), the diagram they were on (`diagram_id`), `turn_id` and
`statement_id` (the coach's reply that offered it), then `release` (the app's
version) and `address` (the screen). `words` holds the offered words when the
person said yes; declined, a row keeps only where it was. An error in the page
or the server is never a row: it goes to Grafana. A coach turn that fails is
kept as a `turn_failed` observation. The observations table no longer has the
bug and feedback kinds.

### Model calls

`btcopilot/models/modelcall.py`, written only by `Metered` in
`btcopilot/metered.py`

A `model_calls` row is one call to the model: the person charged
(`user_id`), the diagram, `turn_id`, `purpose` (`Purpose`: coach, a reply to
the person; shadow, the same turn run again on a shadow model; replay, a
session run again onto a scratch record; play, a play-by-play asked for in a
session; backfill, questions and impressions added to an old session;
proactive, a message the coach writes first; summary, the title and summary
a session gets after its first reply), the model that answered and its
fallback hops, four token counts, `cost_usd`, `duration_ms` and `tool_calls`.
Every caller names the purpose; there is no default.

A coach turn's `done` row in `turn_events` carries `release` in its JSON
payload: `btcopilot.__version__`, the value `/health` returns, so cost per
turn can be charted by release by joining `model_calls` on `turn_id`.

### Replay passes

`btcopilot/models/replaypass.py`, written by `replayscore.replay` at the end
of each pass

A `replay_passes` row is one replay of a person's turns on one model onto a
scratch record: `model` (the model asked for), `thinking`, `prompt` (the hash
of the coach prompt the pass ran on), `case` (the person, the statements
replayed and the record versions they span), `turns`, `calls`, the four token
counts, `cost_usd`, the record's scores against the reference by part
(`people`, `events`, `pair_bonds`, `clusters`, `variables`) and `overall`
(the mean of the parts that were scored), `release`, `source` (`Source`: api
or subscription) and `scratch_diagram_id`. Case, prompt, model and thinking
together are the key: `flask admin quality replay-person` refuses a key a row
already holds unless given `--again`. `release` is null on the passes of
2026-09-30, kept by `flask admin quality keep-passes` before the table
existed; `scratch_diagram_id` is null on a pass run on a copy of the database.

### Serialization

- **Pickle**: Entire DiagramData in `Diagram.data` (preserves Qt scene objects)
- **JSON**: PDPDeltas in `Statement.pdp_deltas` and `Feedback.edited_extraction`
- Conversion: `asdict()` / `from_dict()` in `btcopilot/schema.py`

---

## File Reference

| File | Contains |
|------|----------|
| `btcopilot/schema.py` | All dataclasses, enums, `asdict()`, `from_dict()`, `commit_pdp_items()` |
| `btcopilot/pro/models/diagram.py` | Diagram SQLAlchemy model, `get/set_diagram_data()`, `update_with_version_check()` |
| `btcopilot/models/statement.py` | Statement model with `pdp_deltas` JSON column |
| `btcopilot/models/feedback.py` | Feedback model with `edited_extraction` JSON column |
