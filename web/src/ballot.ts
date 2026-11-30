import * as api from "./api";
import { Feature, tap } from "./track";
import { asWritten, drawn, tokenize } from "./chips";
import { closeX, esc, el, isAdmin, stepBtn, type Title } from "./dom";
import { INFO } from "./notes";
import { toast } from "./toast";
import {
  HAND_EDITS,
  openBondEditor,
  openEditor,
  openPersonEditor,
  PARTNER_KINDS,
  Relationship,
  type Family,
} from "./editor";
import { DateCertainty, DatePrecision } from "./certainty";
import { when as rowsWhen } from "./rows";
import { dateText } from "./spotlight";
import {
  couple,
  fieldsOf,
  isStructure,
  structureName,
  versionWords,
} from "./structure";
import {
  Confidence,
  type Entry,
  ItemKind,
  ItemStatus,
  VoteChoice,
  type BallotItem,
  type CodingRecord,
  type CutLines,
  type PairBond,
  type Person,
  type Opinion,
  type TimelineEvent,
  type TranscriptLine,
  type Vote,
} from "./types";

/** The vote before the meeting: one disputed event per screen, the opinions shown
 * without names so nobody defers to the most senior person in the room
 * (R-0252, R-0257). Nothing the coach thinks is in here at all (R-0254). No
 * rule decides anything before the meeting; the tallies only inform it
 * (R-0274). */

export interface BallotHandlers {
  onTitle(title: string | Title): void;
  /** Another pairing is on screen. */
  onMoved(): void;
}

/** The fields an opinion can differ from the others by, in the order they read. */
export const TELLING = [
  "dateTime",
  "person_name",
  "kind",
  "title",
  "description",
  "symptom",
  "anxiety",
  "functioning",
  "relationship",
] as const;

const WORDS: Record<string, (value: string) => string> = {
  dateTime: (value) => when(value),
  kind: (value) => KIND_WORDS[value] ?? value,
  symptom: (value) => `symptom ${value}`,
  anxiety: (value) => `anxiety ${value}`,
  functioning: (value) => `functioning ${value}`,
  relationship: (value) => `relationship: ${value.replaceAll("-", " ")}`,
};

/** One value of an item said the way a coder reads it, never the stored slug
 * or date (R-0869). */
export function worded(field: string, value: string): string {
  return WORDS[field] ? WORDS[field](value) : value;
}

/** A line the server already joined from an item's values, each value worded
 * by what it is. A variable comes named, "symptom: up", since "up" alone says
 * nothing; any other value is told by its look. */
export function wordedLine(said: string): string {
  return said
    .split(" · ")
    .map((value) => {
      const named = /^(symptom|anxiety|functioning): (.+)$/.exec(value);
      if (named) return worded(named[1], named[2]);
      if (/^\d{4}(-\d{2}){0,2}$/.test(value)) return worded("dateTime", value);
      if (Object.hasOwn(KIND_WORDS, value)) return worded("kind", value);
      if (RELATIONSHIPS.has(value)) return worded("relationship", value);
      return value;
    })
    .join(" · ");
}

const RELATIONSHIPS = new Set<string>(Object.values(Relationship));

/** What a coder votes on: a disputed event that at least one person wrote. An
 * item only the coach wrote carries no opinion here, and is the meeting's to take
 * up rather than the room's to vote on (R-0254); the server refuses a vote on
 * one, so it never reaches the ballot. */
export const onBallot = (one: BallotItem) =>
  (one.item_kind === ItemKind.Event || isStructure(one.item_kind)) &&
  one.status === ItemStatus.Disputed &&
  one.opinions.length > 0;

/** Which coding's version is lit on a card: while the vote is open it is the
 * one this coder chose, and once the cut is ratified it is the one the meeting
 * kept, on every later reading of it (R-0339). */
export function litCoding(
  item: BallotItem,
  vote: Vote | undefined,
  ratified: boolean,
): number | null {
  if (ratified) return item.kept_coding_id ?? null;
  if (vote?.choice !== VoteChoice.Opinion) return null;
  return (vote.value?.coding_id as number | undefined) ?? null;
}

/** The order the ballot walks: the conversation's, by the line whose passage
 * each pairing shows; on one line the people, then the couples, then the
 * events (R-0326); then the earliest date any coder gave, never one coder's
 * (R-0965). */
export function ballotOrder(items: BallotItem[]): BallotItem[] {
  return walkOrder(items).filter(onBallot);
}

const KINDS = [ItemKind.Person, ItemKind.PairBond, ItemKind.Event];

const earliest = (values: (string | number)[], none: string | number) =>
  values.length ? values.reduce((a, b) => (a < b ? a : b)) : none;

/** The line a pairing's passage shows: the statement most of its entries
 * were written from, the earliest on a tie. */
function shownLine(item: BallotItem): TranscriptLine | null {
  const counts = new Map<number, { line: TranscriptLine; n: number }>();
  for (const { line } of item.opinions) {
    if (!line) continue;
    const seen = counts.get(line.statement_id) ?? { line, n: 0 };
    seen.n += 1;
    counts.set(line.statement_id, seen);
  }
  const most = [...counts.values()].sort(
    (a, b) => b.n - a.n || a.line.statement_id - b.line.statement_id,
  )[0];
  return most?.line ?? item.line ?? null;
}

const saidAt = (item: BallotItem): number =>
  shownLine(item)?.statement_id ?? Number.MAX_SAFE_INTEGER;

const datedAt = (item: BallotItem): string =>
  earliest(
    item.opinions
      .map((one) => text(one.item.dateTime))
      .filter((day) => day && !STAND_IN.test(day)),
    "\uffff",
  ) as string;

export const walkOrder = (items: BallotItem[]): BallotItem[] =>
  [...items].sort(
    (a, b) =>
      saidAt(a) - saidAt(b) ||
      KINDS.indexOf(a.item_kind) - KINDS.indexOf(b.item_kind) ||
      datedAt(a).localeCompare(datedAt(b)),
  );

/** Every event of a cut in the order they happened, which is the order both
 * screens walk them in. */
export function eventsOf(items: BallotItem[]): BallotItem[] {
  const day = (item: BallotItem) => String(item.opinions[0]?.item.dateTime ?? "");
  return items
    .filter((one) => one.item_kind === ItemKind.Event)
    .sort((a, b) => day(a).localeCompare(day(b)));
}

export const when = (value: unknown): string => {
  if (typeof value !== "string" || !value) return "no date yet";
  if (/^\d{4}$/.test(value)) return value;
  if (/^\d{4}-01-01/.test(value)) return value.slice(0, 4);
  const day = new Date(`${value}T00:00:00`);
  if (Number.isNaN(day.getTime())) return value;
  return day.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

/** An event kind said the way a first-time reader would say it, for an item
 * whose writer left the description empty (R-0318). */
const KIND_WORDS: Record<string, string> = {
  shift: "a shift",
  birth: "a birth",
  adopted: "an adoption",
  bonded: "a new bond",
  married: "a marriage",
  separated: "a separation",
  divorced: "a divorce",
  noted: "something noted",
  death: "a death",
};

/** What happened, never a placeholder: a noted event or a shift by its title
 * (R-0681), another kind by its description, and with neither the kind is said
 * in words (R-0318). */
/** The version a row is named by: the one the meeting kept, once it kept one,
 * else the first (R-0986). */
const shown = (item: BallotItem): Opinion | undefined =>
  item.opinions.find((one) => one.coding_id === item.kept_coding_id) ?? item.opinions[0];

export function what(item: BallotItem): string {
  const first = shown(item);
  const kind = String(first?.item.kind ?? "");
  return String(first?.item.title ?? first?.item.description ?? "") || KIND_WORDS[kind] || kind;
}

/** Who a row is about and what happened, which is what every row of the meeting
 * is named by (R-0318). */
export function names(item: BallotItem): string {
  const said = what(item);
  const who = shown(item)?.person_name ?? "";
  return who && said ? `${who} · ${said}` : who || said;
}

/** What one opinion says, in the record's own words, for the fields given. */
export function words(opinion: Opinion, fields: readonly string[]): string {
  const said = fields
    .map((field) => {
      const value =
        field === "person_name" ? opinion.person_name : opinion.item[field];
      if (value === null || value === undefined || value === "") return "";
      const text = String(value);
      if (field === "person_name") return `→ ${text}`;
      return worded(field, text);
    })
    .filter(Boolean);
  return said.join(" · ");
}

/** What an opinion says when the coders differ by nothing the words can show —
 * one of them simply left the item out. The date, the person and the words are
 * already above the opinions, so only the variables are left to say. */
const REST = [
  "symptom",
  "anxiety",
  "functioning",
  "relationship",
] as const;

/** The fields the coders read differently, which is what an opinion is chosen by.
 * When they wrote the same thing and only differ by who left it out, the whole
 * opinion is shown instead. */
export function telling(
  opinions: Opinion[],
  kind: ItemKind = ItemKind.Event,
): readonly string[] {
  const all = isStructure(kind) ? fieldsOf(kind) : TELLING;
  const differs = all.filter((field) => {
    const seen = new Set(
      opinions.map((opinion) =>
        String(
          (field === "person_name" ? opinion.person_name : opinion.item[field]) ?? "",
        ),
      ),
    );
    return seen.size > 1;
  });
  if (differs.length) return differs;
  return isStructure(kind) ? all : REST;
}

/** Opinions worded the same way are one opinion with a count beside it: the ballot
 * is about the readings, not about how many people are in the room. */
export interface Grouped {
  label: string;
  coders: number;
  opinion: Opinion;
}

export function group(
  item: BallotItem,
  records?: Map<number, CodingRecord>,
): Grouped[] {
  const fields = telling(item.opinions, item.item_kind);
  const found = new Map<string, Grouped>();
  for (const opinion of item.opinions) {
    const label =
      (isStructure(item.item_kind)
        ? versionWords(records?.get(opinion.coding_id ?? -1), opinion.item, fields)
        : words(opinion, fields)) || "as written";
    const already = found.get(label);
    if (already) already.coders += 1;
    else found.set(label, { label, coders: 1, opinion });
  }
  return [...found.values()];
}

/** A line of the conversation quoted on the vote or in the meeting, who said
 * it and their words, the coach's markup drawn as the chat draws it rather
 * than as brackets (R-0072). */
const said = (line: TranscriptLine): string =>
  `<b>${esc(line.who)}:</b> &ldquo;${drawn(tokenize(line.text), asWritten)}&rdquo;`;

export const quote = (line: TranscriptLine): string => `<div class="quote">${said(line)}</div>`;

/** The app's (i), the coach's notes mark, opening the conversation at one
 * line; from a box's label it also names that box (R-0975, R-0977). */
export const info = (statement: number, box: number | null): string =>
  INFO.replace(
    `aria-label="Coach's notes"`,
    `aria-label="where this was said" data-line="${statement}"` +
      (box === null ? "" : ` data-box="${box}"`),
  );

/** The line a pairing was written from, on top of its screen: two lines of it,
 * the rest behind its (i), never shown in place (R-0965, R-0975). */
export const passage = (line: TranscriptLine): string =>
  `<div class="quote clip" id="bl-quote">${info(line.statement_id, null)}` +
  `<div class="qt">${said(line)}</div></div>`;

/* ── The vote by pairing ──────────────────────────────────────────────────
 * One screen per thing said in the conversation: every coder's version of it
 * side by side, without names. A coder's version is the whole set of entries
 * they wrote for it, so a pairing of a move and a shift is voted on as one
 * (R-0961, R-0965). */

export interface PairValue {
  field: string;
  said: string;
}

/** Who each coder's person is: the people pairing it is in, keyed by coding
 * and person, so the people a version names are compared by who they are,
 * never by spelling or order (R-0967); and the one name each people pairing
 * is shown by on every card (R-0968). */
export interface Who {
  pairing: Map<string, number>;
  name: Map<number, string>;
}

const personKey = (coding: number, id: unknown) => `${coding}:${String(id)}`;

export function whoOf(items: BallotItem[]): Who {
  const people = items.filter((item) => item.item_kind === ItemKind.Person);
  return {
    pairing: new Map(
      people.flatMap((item) =>
        item.opinions.map((one) => [personKey(one.coding_id!, one.item_id), item.id] as const),
      ),
    ),
    name: new Map(people.map((item) => [item.id, mostGiven(item.opinions)] as const)),
  };
}

/** The name the most coders gave a person; on a tie, the first stored. A name
 * is only a coder's handle on who the person is, so it is never a difference
 * between opinions (R-0968). */
function mostGiven(opinions: Opinion[]): string {
  const coders = new Map<string, Set<number>>();
  for (const one of opinions) {
    const name = text(one.item.name);
    if (name) coders.set(name, (coders.get(name) ?? new Set()).add(one.coding_id!));
  }
  let best = "";
  for (const [name, by] of coders) if (by.size > (coders.get(best)?.size ?? 0)) best = name;
  return best;
}

/** A coder's person as every card names them: their pairing's name, or the
 * coder's own when they are in no pairing. */
const called = (who: Who, coding: number, id: unknown, own: string): string => {
  const pairing = who.pairing.get(personKey(coding, id));
  return (pairing === undefined ? "" : who.name.get(pairing)) || own;
};

/** One coder's entry, as the card draws it: fields by place, never a sentence
 * (R-0966). */
export interface PairEntry {
  coding_id: number;
  item_id: number | string;
  kind: string;
  date: string;
  end: string;
  prec: string;
  cert: string;
  who: string;
  toward: string;
  title: string;
  desc: string;
  values: PairValue[];
  /** What a place is compared by when it is not its words: the people
   * pairings of the people it names, or "" for a value not recorded. */
  keys: Record<string, string>;
  line: TranscriptLine | null;
}

export interface Pairing {
  item: BallotItem;
  line: TranscriptLine | null;
  /** One coder's entries per version, in no order a name could be read from. */
  versions: PairEntry[][];
}

const ARROWS: Record<string, string> = { up: "↑", down: "↓", same: "=" };
const SHIFTS = ["symptom", "anxiety", "functioning"] as const;

/** A year of 1900, year one, or the first of January 1970 is what a copy holds
 * when nobody said a date (R-0956). */
const STAND_IN = /^(1900-|0001-|1970-01-01)/;

/** The date as the coder wrote it, only as far as they said it: an estimate
 * or a date not sure at all as its year, as the timeline says it (R-0855); a
 * stand-in, which nobody said, as no date (R-0956). */
export function writtenDate(entry: PairEntry): string {
  if (!saidDate(entry)) return rowsWhen(null);
  const from = GUESSED.has(entry.cert)
    ? dateText(entry.date, entry.cert)
    : rowsWhen(entry.date, entry.prec);
  const to = entry.end && rowsWhen(entry.end, DatePrecision.Year);
  return to && to !== from ? `${from} to ${to}` : from;
}

/** A date somebody gave, never a stand-in (R-0956). */
export const saidDate = (entry: PairEntry): boolean =>
  Boolean(entry.date) && !STAND_IN.test(entry.date);

const GUESSED = new Set<string>([DateCertainty.Approximate, DateCertainty.Unknown]);

const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));

/** The people a version names, as the pairings they are in, in one order; a
 * person in no pairing is known only by name. */
function someone(who: Who, coding: number, ids: unknown[], names: string[]): string {
  return ids
    .map((id, at) => {
      const pairing = who.pairing.get(personKey(coding, id));
      return pairing === undefined ? `=${names[at] ?? ""}` : `#${pairing}`;
    })
    .sort()
    .join("&");
}

/** A couple event's partner, as the coder's copy names them; none for any
 * other kind. */
function partnerOf(opinion: Opinion, record: CodingRecord | undefined): [unknown, string] | null {
  const { spouse } = opinion.item;
  if (!PARTNER_KINDS.includes(text(opinion.item.kind)) || spouse === null || spouse === undefined)
    return null;
  return [spouse, record?.people.find((one) => one.id === Number(spouse))?.name ?? ""];
}

/** A shift is about one person toward others; a couple event is about two
 * people, written as a couple is (R-0965). */
function eventEntry(opinion: Opinion, record: CodingRecord | undefined, who: Who): PairEntry {
  const event = opinion.item;
  const coding = opinion.coding_id!;
  const about = event.child ?? event.person;
  const own = opinion.person_name ?? "";
  const partner = about === null || about === undefined ? null : partnerOf(opinion, record);
  const toward = (event.relationshipTargets as unknown[] | undefined) ?? [];
  const values: PairValue[] = SHIFTS.filter((field) => event[field]).map((field) => ({
    field,
    said: `${field} ${ARROWS[text(event[field])] ?? text(event[field])}`,
  }));
  if (event.relationship)
    values.push({
      field: "relationship",
      said: `relationship · ${text(event.relationship).replaceAll("-", " ")}`,
    });
  const named = about === null || about === undefined ? own : called(who, coding, about, own);
  return {
    coding_id: opinion.coding_id!,
    item_id: opinion.item_id!,
    kind: text(event.kind),
    date: text(event.dateTime),
    end: text(event.endDateTime),
    prec: text(event.datePrecision),
    cert: text(event.dateCertainty),
    who: partner ? couple(named, called(who, coding, partner[0], partner[1])) : named,
    toward: toward
      .map((id, at) => called(who, coding, id, opinion.toward_names?.[at] ?? ""))
      .join(", "),
    title: text(event.title),
    desc: text(event.description),
    values,
    keys: {
      ...(about === null || about === undefined
        ? {}
        : {
            who: partner
              ? someone(who, coding, [about, partner[0]], [own, partner[1]])
              : someone(who, coding, [about], [own]),
          }),
      ...(toward.length ? { toward: someone(who, coding, toward, opinion.toward_names ?? []) } : {}),
    },
    line: opinion.line ?? null,
  };
}

/** A person or a couple on the same card: the kind, the name or the two names,
 * and what the copy says of them as values (R-0326, R-0965). */
const NAMED = ["name", "person_a", "person_b"];

function structureEntry(
  kind: ItemKind,
  opinion: Opinion,
  record: CodingRecord | undefined,
  who: Who,
): PairEntry {
  const coding = opinion.coding_id!;
  const own = record && {
    ...record,
    people: record.people.map((one) => ({ ...one, name: called(who, coding, one.id, one.name) })),
  };
  const item =
    kind === ItemKind.Person
      ? { ...opinion.item, name: called(who, coding, opinion.item.id, text(opinion.item.name)) }
      : opinion.item;
  const named = (id: unknown) => own?.people.find((one) => one.id === Number(id))?.name ?? "";
  const pair = (a: unknown, b: unknown) => someone(who, coding, [a, b], [named(a), named(b)]);
  const bond = own?.pair_bonds.find((one) => one.id === Number(item.parents));
  return {
    coding_id: opinion.coding_id!,
    item_id: opinion.item_id!,
    kind: kind === ItemKind.Person ? "person" : "couple",
    date: "",
    end: "",
    prec: "",
    cert: "",
    who: structureName(kind, item, own?.people ?? []),
    toward: "",
    title: "",
    desc: "",
    values: fieldsOf(kind)
      .filter((field) => !NAMED.includes(field))
      .map((field) => ({ field, said: versionWords(own, item, [field]) }))
      .filter((one) => one.said),
    keys:
      kind === ItemKind.Person
        ? {
            who: someone(who, coding, [item.id], [text(item.name)]),
            parents: bond ? pair(bond.person_a, bond.person_b) : "none",
          }
        : { who: pair(item.person_a, item.person_b) },
    line: opinion.line ?? null,
  };
}

/** A fixed shuffle per pairing, so it reads the same on every visit while no
 * position stands for a coder (R-0252). */
export function shuffled<T>(list: T[], seed: number): T[] {
  let state = (seed * 2654435761) % 2147483648;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  const out = [...list];
  for (let at = out.length - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [out[at], out[other]] = [out[other], out[at]];
  }
  return out;
}

/** The line most of a pairing's entries were written from. */
/** The places a card can show under its first two lines, in the order they
 * read, and what an empty one says. */
const PLACES = [...SHIFTS, "relationship", "last_name", "gender", "parents", "married"];
const LINES = ["who", "toward"] as const;
const UNSAID: Record<string, string> = {
  who: "no person recorded",
  toward: "no one recorded",
  symptom: "no symptom recorded",
  anxiety: "no anxiety recorded",
  functioning: "no functioning recorded",
  relationship: "no relationship recorded",
  last_name: "no last name recorded",
  gender: "no gender recorded",
};

const holds = (entry: PairEntry, field: string) =>
  (LINES as readonly string[]).includes(field)
    ? Boolean(entry[field as (typeof LINES)[number]])
    : entry.values.some((one) => one.field === field);

/** An entry lacking a place another entry of its kind in the pairing holds is
 * given it, said as not recorded, so the cards of one kind line up (R-0967); a
 * kind is never given a place it cannot hold, so a noted event beside a shift
 * differs by its kind alone. */
function samePlaces(entries: PairEntry[]): PairEntry[] {
  return entries.map((entry) => {
    const kin = entries.filter((one) => one.kind === entry.kind);
    const shown = (fields: readonly string[]) =>
      fields.filter((field) => kin.some((one) => holds(one, field)));
    const places = shown(PLACES);
    const lines = shown(LINES) as (typeof LINES)[number][];
    const out = { ...entry, keys: { ...entry.keys } };
    for (const field of lines.filter((one) => !holds(entry, one))) {
      out[field] = UNSAID[field];
      out.keys[field] = "";
    }
    out.values = places.map((field) => {
      const found = entry.values.find((one) => one.field === field);
      if (found) return found;
      out.keys[field] = "";
      return { field, said: UNSAID[field] };
    });
    return out;
  });
}

/** A row of the ballot as a pairing: its entries grouped by coder. A coder's
 * several entries are that coder's distinct things, so each keeps the names
 * that coder gave (R-0970). */
export function toPairing(
  item: BallotItem,
  records: Map<number, CodingRecord>,
  who: Who = whoOf([item]),
): Pairing {
  const count = new Map<number, number>();
  for (const { coding_id } of item.opinions) count.set(coding_id!, (count.get(coding_id!) ?? 0) + 1);
  const own: Who = { pairing: who.pairing, name: new Map() };
  const built = item.opinions.map((opinion) => {
    const by = count.get(opinion.coding_id!)! > 1 ? own : who;
    return isStructure(item.item_kind)
      ? structureEntry(item.item_kind, opinion, records.get(opinion.coding_id ?? -1), by)
      : eventEntry(opinion, records.get(opinion.coding_id ?? -1), by);
  });
  const byCoder = new Map<number, PairEntry[]>();
  for (const entry of samePlaces(built))
    byCoder.set(entry.coding_id, [...(byCoder.get(entry.coding_id) ?? []), entry]);
  const versions = shuffled(
    [...byCoder.keys()].sort((a, b) => a - b).map((id) => byCoder.get(id)!),
    item.id,
  );
  return { item, versions, line: shownLine(item) };
}

export function fieldValue(entry: PairEntry, field: string): string {
  if (field === "kind") return entry.kind;
  if (field === "who") return entry.who;
  if (field === "toward") return entry.toward;
  if (field === "date") return writtenDate(entry);
  return entry.values.find((one) => one.field === field)?.said ?? "";
}

/** What a place is compared by: who the people are, never their spelling or
 * order; a value nobody recorded equals every other value nobody recorded. */
const keyOf = (entry: PairEntry, field: string) => entry.keys[field] ?? fieldValue(entry, field);

const placesOf = (entry: PairEntry) => [
  "kind",
  "who",
  "toward",
  "date",
  ...entry.values.map((one) => one.field),
];

/** Two entries say the same thing when every place holds the same value; the
 * words the coders used may differ. */
const sameness = (entry: PairEntry) =>
  placesOf(entry)
    .map((field) => `${field}\u0000${keyOf(entry, field)}`)
    .join("|");

/** One opinion: the entries its card draws, and for each of them every
 * coder's entry that says the same, which a tap on it selects together. */
export interface PairOpinion {
  entries: PairEntry[];
  twins: PairEntry[][];
  codings: number[];
}

/** Versions that read the same are one opinion, on the vote and in the join
 * and split lists alike (R-0965, R-0967). */
export function pairOpinions(pairing: Pairing): PairOpinion[] {
  const found = new Map<string, PairOpinion>();
  for (const entries of pairing.versions) {
    const key = entries.map(sameness).sort().join("‖");
    const already = found.get(key);
    if (!already) {
      found.set(key, {
        entries,
        twins: entries.map((entry) => [entry]),
        codings: [entries[0].coding_id],
      });
      continue;
    }
    already.codings.push(entries[0].coding_id);
    const left = [...entries];
    already.entries.forEach((entry, at) => {
      const twin = left.findIndex((one) => sameness(one) === sameness(entry));
      already.twins[at].push(...left.splice(twin, 1));
    });
  }
  return [...found.values()];
}

/** The places the opinions disagree on: the accent goes on such a place in
 * every card, and never on a place all opinions agree on; an opinion's own
 * entries are never compared with each other (R-0965, R-0967). */
export function pairDiffers(opinions: PairOpinion[]): Set<string> {
  const held = (one: PairOpinion, field: string) =>
    [...new Set(one.entries.map((entry) => keyOf(entry, field)))].sort().join("\u0000");
  const places = new Set(opinions.flatMap((one) => one.entries.flatMap(placesOf)));
  return new Set(
    [...places].filter((field) => new Set(opinions.map((one) => held(one, field))).size > 1),
  );
}

const shade = (differs: boolean) => (differs ? "pv-diff" : "pv-same");

/** No field names; the kind and the date on the first line, who and toward
 * on the second, the values as the app's own chips on the third (R-0966). A
 * row inside a box of several leaves an undated kind to the box's line
 * (R-0970). */
function entryRows(entry: PairEntry, differs: Set<string>, row = false, count = ""): string {
  const lit = (field: string) => shade(differs.has(field));
  const part = (field: string) =>
    `<span class="${entry.keys[field] === "" ? "chip " : ""}${lit(field)}">` +
    `${esc(fieldValue(entry, field))}</span>`;
  const values = entry.values
    .map((one) => `<span class="chip ${lit(one.field)}">${esc(one.said)}</span>`)
    .join("");
  const dated = !["person", "couple"].includes(entry.kind);
  return (
    (row && !dated
      ? ""
      : `<div class="pv-l1"><span class="pv-tag ${lit("kind")}">` +
        `${count}${esc(entry.kind)}</span>${dated ? part("date") : ""}</div>`) +
    `<div class="pv-l2">${part("who")}` +
    (entry.toward ? ` <span class="pv-arrow">→</span> ${part("toward")}` : "") +
    `</div>` +
    (values ? `<div class="pv-l3">${values}</div>` : "")
  );
}

/** What the coder wrote in their own words, read under the fields. */
const ownWords = (entry: PairEntry, whole: boolean) => {
  const said = [entry.title, entry.desc !== entry.title ? entry.desc : ""].filter(Boolean);
  return said.length
    ? `<div class="pv-words${whole ? "" : " clip"}">${esc(said.join(" · "))}</div>`
    : "";
};

export const entryKey = (entry: { coding_id: number; item_id: number | string }) =>
  `${entry.coding_id}:${entry.item_id}`;

/** Every coder's entry an opinion stands for. */
export const opinionKeys = (one: PairOpinion) => one.twins.flat().map(entryKey);

const boxed = (one: PairOpinion, chosen: Set<string>) =>
  opinionKeys(one).every((key) => chosen.has(key));

/** What a box holding one coder's several entries calls them (R-0970). */
const MANY: Record<string, [string, string]> = {
  person: ["person", "people"],
  couple: ["couple", "couples"],
};

export const many = (one: PairOpinion) => one.entries.length > 1;

function manyLine(one: PairOpinion, differs: Set<string>): string {
  const [, noun] = MANY[one.entries[0].kind] ?? ["event", "events"];
  return (
    `<div class="pv-l1 pv-many"><span class="pv-tag ${shade(differs.has("kind"))}">${one.entries.length} ${noun}</span></div>`
  );
}

/** The (i)s of one row of a box of several, at that row's right: each line its
 * twins were written from other than the passage's. */
function rowLines(twins: PairEntry[], index: number, passage: number | null | undefined): string {
  if (passage === undefined) return "";
  const lines = [
    ...new Set(
      twins
        .map((entry) => entry.line?.statement_id)
        .filter((id): id is number => id !== undefined && id !== passage),
    ),
  ];
  return lines.length ? `<span class="ctx-is bl-rowi">${lines.map((id) => info(id, index)).join("")}</span>` : "";
}

/** The lines a box's rows were written from other than the passage's, in row
 * order, each once: identical versions of one row may come from several
 * (R-0977). */
const otherLines = (one: PairOpinion, passage: number | null): number[] => [
  ...new Set(
    one.twins
      .flat()
      .map((entry) => entry.line?.statement_id)
      .filter((id): id is number => id !== undefined && id !== passage),
  ),
];

/** A box's "opinion N", with an (i) at its right end for each other line the
 * box was written from, outside the box (R-0977). */
function label(one: PairOpinion, index: number, passage: number | null | undefined): string {
  const lines = passage === undefined || many(one) ? [] : otherLines(one, passage);
  return lines.length
    ? `<div class="pv-label ctx-row"><span>opinion ${index + 1}</span>` +
        `<span class="ctx-is">${lines.map((id) => info(id, index)).join("")}</span></div>`
    : `<div class="pv-label">opinion ${index + 1}</div>`;
}

/** The rows of a box written from one line, each as the coder who wrote it
 * from that line wrote it (R-0977). */
function rowsFrom(one: PairOpinion, line: number): PairOpinion {
  const twins = one.twins
    .map((row) => row.filter((entry) => entry.line?.statement_id === line))
    .filter((row) => row.length);
  return { entries: twins.map((row) => row[0]), twins, codings: one.codings };
}

/** One opinion's box: its entries as rows, then what each coder wrote in their
 * own words, the places the opinions disagree on accented; with `line`, only
 * the rows written from that line. */
export function opinionCard(
  opinions: PairOpinion[],
  index: number,
  lit: boolean,
  whole: boolean,
  line: number | null = null,
  passage?: number | null,
  out = false,
): string {
  const one = line === null ? opinions[index] : rowsFrom(opinions[index], line);
  const differs = pairDiffers(opinions);
  // opinions holding different numbers of entries differ in that first, and
  // every box then carries its count; a coder leaving the item out makes
  // whether it is there at all the difference
  const counted = new Set(opinions.map((that) => that.entries.length)).size > 1;
  if (counted || out) differs.add("kind");
  return (
    `<div class="opinion tap pv${many(one) ? " many" : ""}${lit ? " on" : ""}" data-opinion="${index}">` +
    (many(one) ? manyLine(one, differs) : "") +
    one.entries
      .map(
        (entry, at) =>
          `<div class="pv-entry">${entryRows(entry, differs, many(one), counted && !many(one) ? "1 " : "")}` +
          `${many(one) ? rowLines(one.twins[at], index, passage) : ""}</div>`,
      )
      .join("") +
    one.entries.map((entry) => ownWords(entry, whole)).join("") +
    `</div>`
  );
}

/** The opinions of a pairing, each one box under a small "opinion N" label,
 * a coder's several entries rows inside it (R-0970). `lit` is the opinion
 * picked; `chosen` the entries selected for a split, which light a box when
 * they hold all of it; `passage` the line on top of the screen, which puts an
 * (i) beside each box written from another line (R-0977). No count of the
 * coders behind an opinion is shown (R-0252, R-0272). */
export function opinionCards(
  opinions: PairOpinion[],
  lit: number | null,
  whole: boolean,
  chosen: Set<string> = new Set(),
  passage?: number | null,
  out: { coders: number; on: boolean } | null = null,
): string {
  return (
    `<div class="pv-ops">` +
    opinions
      .map(
        (one, index) =>
          label(one, index, passage) +
          opinionCard(opinions, index, lit === index || boxed(one, chosen), whole, null, passage, out !== null),
      )
      .join("") +
    (out ? `<div class="pv-label">opinion ${opinions.length + 1}</div>${outBox(out.coders, out.on)}` : "") +
    `</div>`
  );
}

/** An opinion a voter wrote with change…, drawn as the coders' cards are, its
 * people named as the people pairings name them (R-0965, R-0966). */
export function ownCard(
  pairing: Pairing,
  value: Record<string, unknown>,
  records: Map<number, CodingRecord>,
  who: Who,
  whole: boolean,
): string {
  const { item } = pairing;
  const coding = item.opinions[0]?.coding_id ?? -1;
  const named = (id: unknown) => item.people.find((one) => one.id === Number(id))?.name ?? "";
  const about = value.child ?? value.person;
  const opinion: Opinion = {
    coding_id: coding,
    item_id: "yours",
    person_name: about === null || about === undefined ? null : named(about),
    toward_names: ((value.relationshipTargets as unknown[] | undefined) ?? []).map(named),
    item: value,
  };
  const built = isStructure(item.item_kind)
    ? structureEntry(item.item_kind, opinion, records.get(coding), who)
    : eventEntry(opinion, records.get(coding), who);
  const entry = samePlaces([...pairing.versions.flat(), built]).at(-1)!;
  const differs = pairDiffers([
    ...pairOpinions(pairing),
    { entries: [entry], twins: [[entry]], codings: [coding] },
  ]);
  return (
    `<div class="pv-label">your opinion</div>` +
    `<div class="opinion pv on"><div class="pv-entry">${entryRows(entry, differs)}</div>` +
    `${ownWords(entry, whole)}</div>`
  );
}

/** The coders who left the item out, as an opinion of its own: LEFT OUT where
 * a kind goes, how many as its one value; a tap on it is the drop choice. */
export function outBox(coders: number, on: boolean): string {
  return (
    `<div class="opinion tap pv pv-out${on ? " on" : ""}" data-out="1">` +
    `<div class="pv-l1"><span class="pv-tag pv-diff">left out</span></div>` +
    `<div class="pv-l3"><span class="chip pv-same">${coders} coder${coders === 1 ? "" : "s"}</span></div></div>`
  );
}

/** The screen the ballot draws on: the figures under the title over the card,
 * and the bar pinned at the foot. */
export interface PairScreen {
  view: HTMLElement;
  caption: HTMLElement;
  body: HTMLElement;
  bar: HTMLElement;
  overlay: HTMLElement;
}

/** The sheet that slides up over a pairing screen. */
export class PairSheet {
  private scrim = el("div", "fs-scrim");
  readonly sheet = el("div", "fs-sheet bl-sheet");
  private hiding = 0;

  constructor(overlay: HTMLElement) {
    overlay.append(this.scrim, this.sheet);
    this.scrim.hidden = true;
    this.sheet.hidden = true;
    this.scrim.addEventListener("click", () => this.close());
  }

  /** `top` stays above the list as it scrolls. */
  show(content: HTMLElement | string, top: HTMLElement | null = null): void {
    this.sheet.innerHTML = `<div class="fs-handle"><div class="fs-grab"></div></div>`;
    const scroller = el("div", "fs-body");
    if (typeof content === "string") scroller.innerHTML = content;
    else scroller.append(content);
    if (top) this.sheet.append(top);
    this.sheet.append(scroller);
    window.clearTimeout(this.hiding);
    this.scrim.hidden = false;
    this.sheet.hidden = false;
    void this.sheet.offsetWidth;
    this.scrim.classList.add("in");
    this.sheet.classList.add("in");
  }

  close(): void {
    this.scrim.classList.remove("in");
    this.sheet.classList.remove("in");
    this.hiding = window.setTimeout(() => {
      this.scrim.hidden = true;
      this.sheet.hidden = true;
    }, 280);
  }
}

/** How long the conversation's card takes to come down or go back up, as the
 * cluster's about page does. */
const SLIDE_MS = 320;

/** What a line says, inside its bubble: the coding screen's own `line`. */
export type Bubble = (turn: { client: boolean; text: string }) => string;

/** The cut's conversation as the about page's card: its head, the line's
 * number, the cross and, opened from a box's (i), that box with the coder's
 * words whole; under it every line the person and the coach said in the
 * chat's own bubbles, drawn by `said` as the coding screen draws them, the one
 * opened at outlined as a coder's tap outlines it. Nothing any coder wrote is
 * in it (R-0975, R-0977). */
export function contextMarkup(talk: CutLines, statement: number, box: string, said: Bubble): string {
  const at = talk.lines.find((one) => one.id === statement)!;
  return (
    `<div class="card ctx-card" role="dialog" aria-label="where this was said">` +
    `<div class="ctx-head"><p class="ab-span">line ${at.number} of ${talk.count}</p>${closeX()}` +
    (box ? `<div class="ctx-box">${box}</div>` : "") +
    `</div><div class="chat">` +
    talk.lines
      .map(
        (one) =>
          `<div class="bub line ${one.client ? "user" : "coach"}${one.id === statement ? " sel" : ""}" ` +
          `data-turn="${one.id}">${said(one)}</div>`,
      )
      .join("") +
    `</div></div>`
  );
}

/** The conversation behind an (i) on the ballot, as the cluster's (i) opens
 * its about page: the card comes down from under the title over the screen
 * to its foot, its head holding still while the conversation scrolls under it, opened with the line in the
 * middle when it fits and its start just under the head when it does not; the
 * cross sends it back up (R-0975, R-0977). */
export class Context {
  private cut = 0;
  private talk: CutLines | null = null;
  private clip: HTMLElement | null = null;
  /** The lines an (i) pointed at that the cut does not hold, each reported once. */
  private faults = new Set<number>();

  constructor(
    private screen: PairScreen,
    private said: Bubble,
  ) {}

  get up(): boolean {
    return this.clip !== null;
  }

  /** Opens on the (i) tapped, and says whether the tap was on one. */
  tapped(target: Element, cutId: number, pairing: Pairing): boolean {
    const button = target.closest<HTMLElement>(".info[data-line]");
    if (!button) return false;
    const { box } = button.dataset;
    tap(box === undefined ? Feature.LineFromPassage : Feature.LineFromBox);
    const line = Number(button.dataset.line);
    const drawn = box === undefined ? "" : opinionCard(pairOpinions(pairing), Number(box), false, true, line);
    void this.open(cutId, line, drawn);
    return true;
  }

  private async open(cutId: number, statement: number, box: string): Promise<void> {
    if (this.cut !== cutId || !this.talk) {
      this.talk = await api.cutLines(cutId);
      this.cut = cutId;
    }
    if (!this.talk.lines.some((one) => one.id === statement)) return this.fault(cutId, statement);
    this.drop();
    const { view } = this.screen;
    const foot = view.closest(".screen")!.getBoundingClientRect().bottom;
    const height = foot - view.getBoundingClientRect().top;
    const clip = el("div", "view ctx-clip", contextMarkup(this.talk, statement, box, this.said));
    clip.style.top = `${view.offsetTop}px`;
    clip.style.height = `${height}px`;
    view.parentElement!.append(clip);
    this.clip = clip;
    const card = clip.firstElementChild as HTMLElement;
    card.style.height = `${height}px`;
    card.querySelector(".cardx")!.addEventListener("click", () => this.close());
    const chat = card.querySelector<HTMLElement>(".chat")!;
    const sel = chat.querySelector<HTMLElement>(".sel")!;
    const room = chat.clientHeight;
    const top = sel.offsetTop - chat.offsetTop;
    chat.scrollTop = sel.offsetHeight + 16 > room ? top - 8 : top + sel.offsetHeight / 2 - room / 2;
    card.animate([{ transform: `translateY(${-height}px)` }, { transform: "translateY(0)" }], {
      duration: SLIDE_MS,
      easing: "ease",
    });
  }

  /** An (i) pointing at a line the cut does not hold is a fault in the data:
   * the person is told, and it is reported once, never on every tap. */
  private fault(cutId: number, statement: number): void {
    toast("That line is not in this conversation");
    if (this.faults.has(statement)) return;
    this.faults.add(statement);
    throw new Error(`statement ${statement} is not among the lines of cut ${cutId}`);
  }

  close(): void {
    const clip = this.clip;
    if (!clip) return;
    this.clip = null;
    const card = clip.firstElementChild as HTMLElement;
    card
      .animate([{ transform: "translateY(0)" }, { transform: `translateY(${-card.offsetHeight}px)` }], {
        duration: SLIDE_MS,
        easing: "ease",
        fill: "forwards",
      })
      .finished.then(
        () => clip.remove(),
        () => clip.remove(),
      );
  }

  /** Gone at once, when the screen under it changes. */
  drop(): void {
    this.clip?.remove();
    this.clip = null;
  }
}

/** The people "change…" offers: one per people pairing, by its most given
 * name, so a person two copies or two entries hold is listed once; a person
 * in no pairing by their own name (R-0968). */
export function choosable(item: BallotItem, who: Who): Person[] {
  const coding = item.opinions[0]?.coding_id ?? -1;
  const seen = new Set<number>();
  return item.people.flatMap((one) => {
    const pairing = who.pairing.get(personKey(coding, one.id));
    if (pairing === undefined) return [{ id: one.id, name: one.name } as Person];
    if (seen.has(pairing)) return [];
    seen.add(pairing);
    return [{ id: one.id, name: who.name.get(pairing) || one.name } as Person];
  });
}

/** How sure the model was of a pairing, as the one mark it has wherever it
 * shows: its chip in the title row, in the numbered list and in the join list
 * (R-0972). */
const sure = (item: BallotItem): Confidence => item.pairing_confidence ?? Confidence.Unsure;

const sureMark = (item: BallotItem): string =>
  `<span class="tok mark c-${sure(item)}">${esc(sure(item))}</span>`;

/** How far either side of a pairing's passage the join list looks for the
 * pairings from the same part of the conversation, in lines of the cut
 * (R-0974). */
const NEAR = 3;

/** The sections of the join list, in the order they show (R-0974). */
export enum Section {
  Near = "near",
  All = "all",
  Undated = "undated",
}

const HEADS: Record<Section, string> = {
  [Section.Near]: "From the same part of the conversation",
  [Section.All]: "All, by year",
  [Section.Undated]: "no date yet",
};

/** The years a pairing's boxes give, earliest first. */
export const yearsOf = (pairing: Pairing): number[] =>
  [
    ...new Set(
      pairing.versions
        .flat()
        .filter(saidDate)
        .map((one) => Number(one.date.slice(0, 4))),
    ),
  ].sort((a, b) => a - b);

/** One year, or the range when the boxes give different ones. */
export function yearText(pairing: Pairing): string {
  const years = yearsOf(pairing);
  return years.length > 1 ? `${years[0]}–${years.at(-1)}` : String(years[0] ?? "");
}

/** The pairings `current` can join, each once: those whose passage is
 * within three lines of the cut of its own, in the conversation's order; then the
 * rest by the earliest year a box gives; the undated last, in the
 * conversation's order. People and couples have no year, so the rest of them
 * stand in that order too (R-0974). */
export function joinList(current: Pairing, pairings: Pairing[]): Record<Section, Pairing[]> {
  const byId = new Map(pairings.map((one) => [one.item.id, one]));
  const others = walkOrder(
    pairings
      .filter((one) => one !== current && one.item.item_kind === current.item.item_kind)
      .map((one) => one.item),
  ).map((item) => byId.get(item.id)!);
  const at = (one: Pairing) => one.line?.number ?? null;
  const here = at(current);
  const close = (one: Pairing) => {
    const there = at(one);
    return here !== null && there !== null && Math.abs(there - here) <= NEAR;
  };
  const rest = others.filter((one) => !close(one));
  const dated = (one: Pairing) => yearsOf(one).length > 0;
  return {
    [Section.Near]: others.filter(close),
    [Section.All]: rest.filter(dated).sort((a, b) => yearsOf(a)[0] - yearsOf(b)[0]),
    [Section.Undated]: rest.filter((one) => !dated(one)),
  };
}

const wordsOf = (entry: PairEntry): string[] => [
  entry.kind,
  entry.who,
  entry.toward,
  entry.title,
  entry.desc,
  ...entry.values.map((one) => one.said),
];

/** Every word of every box of a pairing, the people it names and its years,
 * which the join list's search looks through. */
export const findable = (pairing: Pairing): string =>
  [...pairing.versions.flat().flatMap(wordsOf), ...yearsOf(pairing).map(String)]
    .join(" ")
    .toLowerCase();

export const matches = (found: string, query: string): boolean =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => found.includes(term));

const entries = (pairing: Pairing): Entry[] =>
  pairing.versions.flat().map(({ coding_id, item_id }) => ({ coding_id, item_id }));

/** One row of the join list, its values in fixed places: the year or the
 * range, the kind, who and toward, the first box's title, its mark (R-0966,
 * R-0974). */
function joinRow(pairing: Pairing): string {
  const first = pairOpinions(pairing)[0].entries[0];
  return (
    `<button class="pv-row pv-jrow" type="button" data-join="${pairing.item.id}" ` +
    `data-find="${esc(findable(pairing))}">` +
    `<span class="pv-jy">${esc(yearText(pairing))}</span>` +
    `<span class="pv-jl"><span class="pv-tag">${esc(first.kind)}</span>` +
    `<span class="pv-jw">${esc(first.who)}${first.toward ? ` → ${esc(first.toward)}` : ""}</span></span>` +
    sureMark(pairing.item) +
    (first.title ? `<span class="pv-jt">${esc(first.title)}</span>` : "") +
    `</button>`
  );
}

/** One row of the numbered list that stands in for the dots: its number, its
 * kind as the cards' tag, its year, who or what it is, and its marks. */
export interface ListRow {
  id: number;
  number: number;
  tag: string;
  year: string;
  who: string;
  title: string;
  /** The filters the row is in besides "all". */
  in: string[];
  /** Before the end mark: a chip, or nothing. */
  chip: string;
  /** At the right: a check mark, the agreed mark, or nothing. */
  end: string;
}

export interface ListFill {
  heading: string;
  /** Orders the list and the page under it, beside the filters. */
  sorts?: [string, string][];
  sort?: string;
  rows: ListRow[];
  current: number | null;
  filters: [string, string][];
  filter: string;
  note: string;
  foot: string;
}

/** What the list's search looks through: only what the row shows. */
export const rowWords = (row: ListRow): string =>
  [row.number, row.tag, row.year, row.who, row.title].join(" ").toLowerCase();

/** Whether a row stands in the list under a search and a filter. */
export const listed = (row: ListRow, query: string, filter: string): boolean =>
  matches(rowWords(row), query) && (filter === "all" || row.in.includes(filter));

export const CHECK = `<span class="bl-check" aria-label="chosen">✓</span>`;

/** A card the screen's height, brought down from under the title over the
 * screen as the conversation comes. */
function slideDown(anchor: HTMLElement, html: string, slide = true): HTMLElement {
  const screen = anchor.closest<HTMLElement>(".screen")!;
  const height = screen.getBoundingClientRect().height;
  const clip = el("div", "view ctx-clip", html);
  clip.style.top = "0px";
  clip.style.height = `${height}px`;
  screen.append(clip);
  const card = clip.firstElementChild as HTMLElement;
  card.style.height = `${height}px`;
  if (slide)
    card.animate([{ transform: `translateY(${-height}px)` }, { transform: "translateY(0)" }], {
      duration: SLIDE_MS,
      easing: "ease",
    });
  return clip;
}

/** The card sent back up under the title, then taken out. */
function slideUp(clip: HTMLElement): void {
  const card = clip.firstElementChild as HTMLElement;
  card
    .animate([{ transform: "translateY(0)" }, { transform: `translateY(${-card.offsetHeight}px)` }], {
      duration: SLIDE_MS,
      easing: "ease",
      fill: "forwards",
    })
    .finished.then(
      () => clip.remove(),
      () => clip.remove(),
    );
}

/** The app's (i) drawn as a question mark: how to vote. */
const HELP =
  `<button type="button" class="info bl-help" aria-label="How to vote">` +
  `<svg viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ` +
  `stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="9"/>` +
  `<path d="M8.4 8.7a2.6 2.6 0 1 1 3.5 2.44c-.55.22-.9.74-.9 1.33v.73M11 15.6v.01"/></svg></button>`;

/** A small, still copy of one of the ballot's own parts. */
const pic = (html: string) => `<span class="bl-pic" aria-hidden="true">${html}</span>`;

const tagBox = (tag: string, cls: string, extra = "") =>
  `<div class="opinion pv${cls}"><div class="pv-l1"><span class="pv-tag ${extra}">${tag}</span></div></div>`;

const RULES: [string, string][] = [
  [tagBox("person", " on"), "Tap the box you agree with. Tap it again to take it back."],
  [
    `<div class="pv-l3"><span class="chip pv-diff">Stinson</span><span class="chip pv-same">male</span></div>`,
    "Fields in teal are the ones that differ between the opinions. Fields that are not teal are the same in every opinion.",
  ],
  [tagBox("2 people", " many", "pv-diff"), "A box marked 2 PEOPLE holds two people. Tapping it votes for both of them together."],
  [
    `<div class="opinion pv"><div class="pv-l1"><span class="pv-tag pv-diff">left out</span></div>` +
      `<div class="pv-l3"><span class="chip pv-same">1 coder</span></div></div>`,
    "Some coders did not code this item at all. Tap LEFT OUT to vote that it should be left out. The number is how many coders left it out.",
  ],
  [`<span class="tok bl-fig">12 open</span>`, "The number of items you still have to vote on before you are done voting and the 'Done' button is shown"],
  [`<span class="stepbtn">Done</span>`, "Click this 'Done' button to complete your vote. You will not see it until you vote on all items"],
  ["", "You can come back and change any vote until the meeting. The votes are shown at the meeting, and the meeting decides each item."],
];

/** How to vote: the ballot's rules, each beside the part of the screen it is
 * about, in a card that comes down from under the title. */
class HowTo {
  private clip: HTMLElement | null = null;

  constructor(private anchor: HTMLElement) {}

  get up(): boolean {
    return this.clip !== null;
  }

  open(): void {
    this.drop();
    this.clip = slideDown(
      this.anchor,
      `<div class="card ctx-card bl-list bl-how" role="dialog" aria-label="How to vote">` +
        `<div class="ctx-head"><p class="bl-head">How to vote</p>${closeX()}</div>` +
        `<div class="bl-rows">` +
        RULES.map(([part, rule]) => `<div class="bl-rule">${part ? pic(part) : `<span class="bl-pic"></span>`}<p>${rule}</p></div>`).join("") +
        `</div></div>`,
    );
    this.clip.addEventListener("click", (clicked) => {
      if ((clicked.target as Element).closest(".cardx")) this.close();
    });
  }

  close(): void {
    if (this.clip) slideUp(this.clip);
    this.clip = null;
  }

  drop(): void {
    this.clip?.remove();
    this.clip = null;
  }
}

/** The button pinned at the top of Patrick's list: before the vote it opens
 * it to the coders, and while it is open it closes it again (R-0987). */
const voteButton = (how: "open" | "close") =>
  `<button class="btn primary bl-foot" type="button" data-foot="1">${how} the vote to the coders</button>`;

/** The numbered list of a ballot or a meeting: it comes down from under the
 * title as the conversation does, closed with its cross; a search that hides
 * and shows rows in place without raising the keyboard, filter chips, and one
 * row per item that opens it. */
export class ItemList {
  private clip: HTMLElement | null = null;

  constructor(
    private anchor: HTMLElement,
    private onGo: (id: number) => void,
    private onFoot: () => void = () => undefined,
    private onSort: (key: string, filter: string) => void = () => undefined,
  ) {}

  get up(): boolean {
    return this.clip !== null;
  }

  open(fill: ListFill, slide = true): void {
    this.drop();
    const rows = fill.rows
      .map(
        (row) =>
          `<button class="pv-row pv-jrow bl-row${row.id === fill.current ? " on" : ""}" type="button" ` +
          `data-go="${row.id}">` +
          `<span class="pv-jy">${row.number}</span>` +
          `<span class="pv-jl"><span class="pv-tag">${esc(row.tag)}</span>` +
          (row.year ? `<span class="bl-year">${esc(row.year)}</span>` : "") +
          `<span class="pv-jw">${esc(row.who)}</span></span>` +
          `<span class="bl-end">${row.chip}<span class="bl-mark">${row.end}</span></span>` +
          (row.title ? `<span class="pv-jt">${esc(row.title)}</span>` : "") +
          `</button>`,
      )
      .join("");
    const clip = slideDown(
      this.anchor,
      `<div class="card ctx-card bl-list" role="dialog" aria-label="${esc(fill.heading)}">` +
        `<div class="ctx-head"><p class="bl-head">${esc(fill.heading)}</p>${closeX()}` +
        fill.foot +
        `<div class="fs-search"><input type="search" placeholder="Search words, people or a year" ` +
        `aria-label="Search the list"></div>` +
        `<div class="bl-filters">` +
        fill.filters
          .map(
            ([key, words]) =>
              `<button class="tok bl-f${key === fill.filter ? " on" : ""}${key === "unsure" ? " mark c-unsure" : ""}" ` +
              `type="button" data-filter="${key}">${esc(words)}</button>`,
          )
          .join("") +
        `</div>` +
        (fill.sorts?.length ? `<div class="bl-filters">` : "") +
        (fill.sorts ?? [])
          .map(
            ([key, words]) =>
              `<button class="tok bl-f bl-s${key === fill.sort ? " on" : ""}" type="button" data-sort="${key}">${esc(words)}</button>`,
          )
          .join("") +
        (fill.sorts?.length ? `</div>` : "") +
        `</div>` +
        `<div class="bl-rows">` +
        (fill.note ? `<div class="bl-note">${esc(fill.note)}</div>` : "") +
        rows +
        `<div class="none" hidden>nothing matches</div>` +
        `</div></div>`,
      slide,
    );
    this.clip = clip;
    const card = clip.firstElementChild as HTMLElement;
    const input = card.querySelector("input")!;
    let filter = fill.filter;
    const byId = new Map(fill.rows.map((row) => [row.id, row]));
    const show = () => {
      let any = false;
      for (const row of card.querySelectorAll<HTMLElement>("[data-go]")) {
        row.hidden = !listed(byId.get(Number(row.dataset.go))!, input.value, filter);
        any ||= !row.hidden;
      }
      card.querySelector<HTMLElement>(".bl-rows > .none")!.hidden = any;
    };
    input.addEventListener("input", show);
    card.addEventListener("click", (clicked) => {
      const target = clicked.target as Element;
      if (target.closest(".cardx")) return this.close();
      const sorted = target.closest<HTMLElement>("[data-sort]");
      if (sorted) return this.onSort(sorted.dataset.sort!, filter);
      const chosen = target.closest<HTMLElement>("[data-filter]");
      if (chosen) {
        filter = chosen.dataset.filter!;
        card
          .querySelectorAll<HTMLElement>("[data-filter]")
          .forEach((one) => one.classList.toggle("on", one === chosen));
        return show();
      }
      const row = target.closest<HTMLElement>("[data-go]");
      if (row) {
        this.drop();
        return this.onGo(Number(row.dataset.go));
      }
      if (target.closest("[data-foot]")) this.onFoot();
    });
    show();
    const list = card.querySelector<HTMLElement>(".bl-rows")!;
    const on = list.querySelector<HTMLElement>(".bl-row.on:not([hidden])");
    if (on) list.scrollTop = on.offsetTop - list.offsetTop - list.clientHeight / 2 + on.offsetHeight / 2;
  }

  close(): void {
    if (this.clip) slideUp(this.clip);
    this.clip = null;
  }

  drop(): void {
    this.clip?.remove();
    this.clip = null;
  }
}

/** A pairing's row in the numbered list, in the words of the box the meeting
 * kept, or else its first box (R-0986). */
export function rowOf(
  pairing: Pairing,
  number: number,
  kept: number | null = null,
): Omit<ListRow, "in" | "chip" | "end"> {
  const boxes = pairOpinions(pairing);
  const box = boxes.find((one) => one.codings.includes(kept ?? -1));
  // a box stands for every coder who wrote the same thing, each in their own
  // words: the row reads the kept coder's
  const first = box ? (box.twins[0]?.find((one) => one.coding_id === kept) ?? box.entries[0]) : boxes[0]?.entries[0];
  const structure = isStructure(pairing.item.item_kind);
  return {
    id: pairing.item.id,
    number,
    tag: first?.kind ?? pairing.item.item_kind,
    year: structure ? "" : yearText(pairing),
    who: first ? `${first.who}${first.toward ? ` → ${first.toward}` : ""}` : "",
    title: structure ? "" : (first?.title ?? ""),
  };
}

/** A pairing's chip: how sure the model was, or "agreed"; in the title row it
 * opens the model's reason. */
export function sureChip(item: BallotItem, tag: "span" | "button", agreed = false): string {
  const pill = agreed ? AGREED : sureMark(item);
  return tag === "span"
    ? pill
    : `<button class="bl-why" type="button" aria-label="why paired">${pill}</button>`;
}

/** The agreed mark of a list row: the word, in the app's agreed colour. */
export const AGREED = `<span class="tok mark c-sure">agreed</span>`;


/** The figures under the title, each a control opening the list. */
export const figure = (words: string, filter: string, extra = "") =>
  `<button class="tok bl-fig${extra}" type="button" data-list="${filter}">${esc(words)}</button>`;

/** The pairing call's reason, in a small card of its own over the screen. */
function reasonCard(reason: string): void {
  const veil = el(
    "div",
    "notes-veil bl-reason",
    `<div class="notes-card" role="dialog" aria-label="why paired">` +
      `<div class="notes-head">why paired${closeX()}</div>` +
      `<dl><dd>${esc(reason)}</dd></dl></div>`,
  );
  veil.addEventListener("click", (clicked) => {
    const target = clicked.target as Element;
    if (target === veil || target.closest(".cardx")) veil.remove();
  });
  document.querySelector(".app")!.append(veil);
}

export class Ballot {
  private session = "";
  /** A ratified cut is read rather than voted on, and lights the version the
   * meeting kept (R-0339). */
  private ratified = false;
  /** Patrick before he opens the vote: he joins and splits on the ballot
   * itself, sees how sure the model was, and his taps are his own votes; only
   * he reaches the ballot then (R-0980). */
  private review = false;
  private pairings: Pairing[] = [];
  /** Before the vote opens, the pairings the model found agreed: Patrick
   * opens them from the list; nobody votes on them. */
  private agreed: Pairing[] = [];
  private records = new Map<number, CodingRecord>();
  private who: Who = whoOf([]);
  private mine = new Map<number, Vote>();
  /** Where in the ballot and then the agreed pairings the screen is. */
  private at = 0;
  /** The ballot item the screen came from when it is on an agreed pairing. */
  private from = 0;
  private cutId = 0;
  /** Pairings whose coders' own words are shown whole. */
  private full = new Set<number>();
  private sheet: PairSheet;
  private list: ItemList;
  private chip = el("div", "bl-chip");
  private help = el("div", "bl-chip", HELP);
  private how: HowTo;
  /** Only an open ballot answers taps on its screen. */
  private live = false;
  /** The vote is not open, so a coder has nothing to vote on (R-0987). */
  private shut = false;

  constructor(
    private screen: PairScreen,
    private handlers: BallotHandlers,
    private context: Context,
  ) {
    this.sheet = new PairSheet(screen.overlay);
    this.how = new HowTo(screen.view);
    this.help.addEventListener("click", () => this.live && this.how.open());
    this.list = new ItemList(
      screen.view,
      (id) => this.step(this.all().findIndex((one) => one.item.id === id)),
      () => void (this.review ? this.openVote() : this.closeVote()),
    );
    screen.body.addEventListener("click", (clicked) => this.onTap(clicked));
    screen.bar.addEventListener("click", (clicked) => this.onTap(clicked));
    screen.caption.addEventListener("click", (clicked) => {
      const fig = (clicked.target as Element).closest<HTMLElement>("[data-list]");
      if (this.live && fig) this.showList(fig.dataset.list!);
    });
    screen.body.addEventListener("change", (changed) => {
      if (this.live && (changed.target as Element).id === "bl-say")
        void this.say((changed.target as HTMLInputElement).value);
    });
    this.chip.addEventListener("click", (clicked) => {
      if ((clicked.target as Element).closest(".bl-why")) reasonCard(this.pairing()?.item.pairing_reason ?? "");
    });
    this.sheet.sheet.addEventListener("click", (clicked) => {
      const row = (clicked.target as Element).closest<HTMLElement>("[data-join]");
      if (row) void this.join(Number(row.dataset.join), row.closest<HTMLElement>("[data-section]")!.dataset.section as Section);
      const one = (clicked.target as Element).closest<HTMLElement>("[data-split]");
      if (one) void this.split(one.dataset.split!.split(" "));
    });
  }

  /** The pairing on screen, so stepping out to the transcript and back comes
   * back to it. */
  onItem(): number | null {
    return this.pairing()?.item.id ?? null;
  }

  /** "<" puts away what is open over the ballot, and says whether it did. */
  back(): boolean {
    const veil = document.querySelector(".notes-veil");
    if (veil) veil.remove();
    else if (this.how.up) this.how.close();
    else if (this.list.up) this.list.close();
    else if (this.context.up) this.context.close();
    else return false;
    return true;
  }

  /** Open the ballot of one cut on the first pairing this coder has not voted
   * on, or on `itemId` when coming back to one (R-0257). */
  async open(cutId: number, itemId: number | null = null): Promise<void> {
    const [cut, items, votes, records] = await Promise.all([
      api.cut(cutId),
      api.items(cutId),
      api.votes(cutId),
      api.records(cutId),
    ]);
    this.live = true;
    this.context.drop();
    this.list.drop();
    this.how.drop();
    this.cutId = cutId;
    this.session = cut.session;
    this.ratified = cut.ratified_at !== null;
    this.shut = cut.vote_opened_at === null && !this.ratified;
    this.review = isAdmin() && this.shut;
    this.records = new Map(records.map((one) => [one.coding_id, one]));
    this.place(items);
    this.mine = new Map(votes.map((vote) => [vote.review_item_id, vote]));
    const back = this.all().findIndex((one) => one.item.id === itemId);
    this.at = back >= 0 ? back : Math.max(this.unvoted(0), 0);
    this.render();
  }

  private unvoted(from: number): number {
    const count = this.pairings.length;
    for (let step = 0; step < count; step += 1) {
      const index = (from + step) % count;
      if (!this.mine.has(this.pairings[index].item.id)) return index;
    }
    return -1;
  }

  /** The ballot's pairings, and before the vote opens the agreed after them. */
  private place(items: BallotItem[]): void {
    this.who = whoOf(items);
    const paired = (list: BallotItem[]) => list.map((one) => toPairing(one, this.records, this.who));
    this.pairings = paired(ballotOrder(items));
    this.agreed = this.review
      ? paired(walkOrder(items).filter((one) => one.status === ItemStatus.Agreed && one.opinions.length > 0))
      : [];
  }

  private all(): Pairing[] {
    return [...this.pairings, ...this.agreed];
  }

  /** The screen is on an agreed pairing, which has nothing to vote on. */
  private onAgreed(): boolean {
    return this.at >= this.pairings.length;
  }

  private pairing(): Pairing | null {
    return this.all()[this.at] ?? null;
  }

  private unsure(): number {
    return this.pairings.filter((one) => one.item.pairing_confidence === Confidence.Unsure).length;
  }

  /** The pairing's chip, at the right of the title row before the avatar. */
  private titleChip(pairing: Pairing | null): void {
    const row = document.querySelector(".titlerow");
    const html =
      pairing && this.review && this.live ? sureChip(pairing.item, "button", this.onAgreed()) : "";
    this.chip.innerHTML = html;
    if (this.live && row && !this.help.isConnected) row.querySelector("#title")!.after(this.help);
    if (html && row && !this.chip.isConnected) this.help.after(this.chip);
    if (!html) this.chip.remove();
  }

  private render(): void {
    const pairing = this.pairing();
    this.titleChip(pairing);
    this.handlers.onTitle("Ballot");
    if (!pairing) {
      const none = this.shut && !this.review ? "that vote is not open" : "Nothing left to vote on.";
      this.screen.body.innerHTML = `<div class="none">${none}</div>`;
      this.screen.caption.innerHTML = "";
      this.screen.bar.innerHTML = "";
      return;
    }
    const left = this.pairings.filter((one) => !this.mine.has(one.item.id)).length;
    this.screen.view.innerHTML = "";
    this.screen.view.style.height = "0px";
    this.screen.caption.classList.add("pv-wrap", "bl-figs");
    this.screen.caption.innerHTML =
      figure(this.onAgreed() ? `item ${this.at + 1} ▾` : `${this.at + 1} of ${this.pairings.length} ▾`, "all") +
      figure(`${left} open`, "open") +
      (this.review ? figure(`${this.unsure()} unsure`, "unsure", " mark c-unsure") : "");
    this.screen.body.innerHTML = this.card(pairing);
    this.screen.bar.innerHTML = this.controls(pairing);
    this.screen.bar.classList.toggle("two", this.review);
  }

  private showList(filter: string, note = ""): void {
    const confidence = (item: BallotItem) => item.pairing_confidence ?? Confidence.Unsure;
    const review = this.review;
    const agreed = new Set(this.agreed.map((one) => one.item.id));
    this.list.open({
      heading: this.session,
      current: this.pairing()?.item.id ?? null,
      filters: [
        ["all", "all"],
        ["open", "open"],
        ...(review ? ([["unsure", "unsure"], ["agreed", "agreed"]] as [string, string][]) : []),
      ],
      filter,
      note,
      foot: review ? voteButton("open") : isAdmin() && !this.ratified ? voteButton("close") : "",
      rows: this.all().map((pairing, at) => {
        const { item } = pairing;
        const sure = confidence(item);
        const done = agreed.has(item.id);
        return {
          ...rowOf(pairing, at + 1),
          in: done
            ? ["agreed"]
            : [
                this.mine.has(item.id) ? "" : "open",
                review && sure === Confidence.Unsure ? "unsure" : "",
              ],
          chip: done ? AGREED : review ? sureChip(item, "span") : "",
          end: this.mine.has(item.id) ? CHECK : "",
        };
      }),
    });
  }

  private card(pairing: Pairing): string {
    const { item } = pairing;
    const vote = this.mine.get(item.id);
    const opinions = pairOpinions(pairing);
    const coding = litCoding(item, vote, this.ratified);
    const lit = opinions.findIndex((one) => one.codings.includes(coding ?? -1));
    const own =
      vote?.choice === VoteChoice.Change && vote.value
        ? ownCard(pairing, vote.value, this.records, this.who, this.full.has(item.id))
        : "";
    return (
      `<div class="bl-card pv-card">` +
      (pairing.line ? passage(pairing.line) : "") +
      opinionCards(
        opinions,
        lit >= 0 ? lit : null,
        this.full.has(item.id),
        new Set(),
        pairing.line?.statement_id ?? null,
        item.not_coded ? { coders: item.not_coded, on: vote?.choice === VoteChoice.Drop } : null,
      ) +
      own +
      `</div>` +
      (vote
        ? `<label class="saylab" for="bl-say">Say why you voted as you did ` +
          `(optional — you may skip it)</label>` +
          `<input class="say" id="bl-say" type="text" placeholder="say why (optional)" ` +
          `value="${esc(vote.reason ?? "")}">`
        : "")
    );
  }

  /** The controls stay at the foot of the screen while the pairing scrolls. */
  private controls(pairing: Pairing): string {
    const dropped = this.mine.get(pairing.item.id)?.choice === VoteChoice.Drop ? " on" : "";
    const can = this.splits(pairing).length > 1;
    const none = this.onAgreed() ? " disabled" : "";
    const vote =
      stepBtn("‹ Back", `id="bl-prev"`, this.at === 0) +
      `<button class="btn" id="bl-change" type="button"${none}>change&hellip;</button>` +
      `<button class="btn${dropped}" id="bl-drop" type="button"${none}>drop</button>` +
      stepBtn(this.last() ? "Done" : "Next ›", `id="bl-next"`, false);
    if (!this.review) return vote;
    return (
      `<div class="bl-bar2">` +
      `<button class="btn" id="bl-join" type="button">join&hellip;</button>` +
      `<button class="btn" id="bl-split" type="button"${can ? "" : " disabled"}>split&hellip;</button>` +
      `</div><div class="bl-bar1">${vote}</div>`
    );
  }

  /** Every item has a vote: Next becomes Done. */
  private last(): boolean {
    return !this.onAgreed() && this.pairings.every((one) => this.mine.has(one.item.id));
  }

  private onTap(clicked: Event): void {
    const target = clicked.target as Element;
    const pairing = this.pairing();
    if (!pairing || !this.live) return;
    const { item } = pairing;
    const opinion = target.closest<HTMLElement>(".opinion[data-opinion]");
    if (this.context.tapped(target, this.cutId, pairing)) return;
    if (target.closest(".pv-words.clip")) {
      this.full.add(item.id);
      this.render();
    } else if (this.onAgreed() && (opinion || target.closest("[data-out], #bl-drop, #bl-change"))) return;
    else if (opinion) {
      const picked = pairOpinions(pairing)[Number(opinion.dataset.opinion)];
      void this.vote(VoteChoice.Opinion, { coding_id: picked.codings[0] });
    } else if (target.closest("[data-out]") || target.closest("#bl-drop")) void this.vote(VoteChoice.Drop, null);
    else if (target.closest("#bl-change")) this.change(item);
    else if (target.closest("#bl-join")) this.offer(pairing);
    else if (target.closest("#bl-split")) this.choices(pairing);
    else if (target.closest("#bl-prev") && this.at > 0)
      this.step(this.onAgreed() ? Math.min(this.from, this.pairings.length - 1) : this.at - 1);
    else if (target.closest("#bl-next")) this.next();
  }

  private step(at: number): void {
    if (!this.onAgreed()) this.from = this.at;
    this.at = at;
    this.context.drop();
    this.render();
    this.handlers.onMoved();
  }

  private reason(): string | null {
    const said = this.screen.body.querySelector<HTMLInputElement>("#bl-say");
    return said?.value.trim() || null;
  }

  /** A second tap on the opinion already picked, or on drop when dropped,
   * takes the vote back and the pairing is open again (R-0965). */
  private async vote(
    choice: VoteChoice,
    value: Record<string, unknown> | null,
  ): Promise<void> {
    const pairing = this.pairing()!;
    const { item } = pairing;
    if (this.ratified) return;
    tap(Feature.BallotVote);
    const had = this.mine.get(item.id);
    const again =
      had?.choice === choice &&
      (choice === VoteChoice.Drop ||
        (choice === VoteChoice.Opinion &&
          pairOpinions(pairing).some(
            (one) =>
              one.codings.includes(Number(had.value?.coding_id)) &&
              one.codings.includes(Number(value?.coding_id)),
          )));
    try {
      if (again) {
        await api.unvote(item.id);
        this.mine.delete(item.id);
      } else this.mine.set(item.id, await api.castVote(item.id, choice, value, this.reason()));
    } catch (error) {
      // a vote Patrick has closed since this ballot was read is refused, and
      // the coder reads why at the top of the list (R-0987)
      if (!(error instanceof api.Failed && error.status === 400)) throw error;
      this.showList("all", error.said);
      return;
    }
    this.render();
  }

  /** Why you voted as you did, said after the vote itself. */
  private async say(reason: string): Promise<void> {
    const item = this.pairing()?.item;
    const vote = item ? this.mine.get(item.id) : null;
    if (!item || !vote) return;
    this.mine.set(item.id, await api.castVote(item.id, vote.choice, vote.value, reason || null));
  }

  /** Next steps to the next open item; on the last one it is Done, which
   * opens the list: with the ballot finished, saying so. */
  private next(): void {
    if (this.last()) {
      this.showList("all", "Your vote is in. You can change any choice until the meeting.");
      return;
    }
    const here = this.onAgreed() ? this.from : this.at;
    const found = this.unvoted(here + 1);
    this.step(found < 0 ? Math.min(here + 1, this.pairings.length - 1) : found);
  }

  /** Patrick opens the vote: the ballot is the coders' from here on, and his
   * screen comes back as theirs, on the ballot item it was on. */
  private async openVote(): Promise<void> {
    tap(Feature.AgendaOpenVote);
    const here = this.onAgreed() ? this.pairings[this.from] : this.pairing();
    try {
      await api.openVote(this.cutId);
    } catch (error) {
      // the fixed check refuses a ballot it finds unsound and says why, which
      // he reads at the top of the list he opened the vote from
      if (!(error instanceof api.Failed && error.status === 400)) throw error;
      this.showList("all", error.said);
      return;
    }
    this.list.drop();
    toast("The vote is open");
    await this.open(this.cutId, here?.item.id ?? null);
  }

  /** Patrick closes the vote again: his screen comes back to checking the
   * pairings, every vote already cast kept (R-0987). */
  private async closeVote(): Promise<void> {
    tap(Feature.AgendaCloseVote);
    const here = this.pairing();
    try {
      await api.closeVote(this.cutId);
    } catch (error) {
      // the meeting has decided an item, or the cut is ratified
      if (!(error instanceof api.Failed && error.status === 400)) throw error;
      this.showList("all", error.said);
      return;
    }
    this.list.drop();
    toast("The vote is closed");
    await this.open(this.cutId, here?.item.id ?? null);
  }

  /** The other pairings of the same kind to join with, under a search that
   * hides and shows the rows in place as he types; the field is not focused,
   * so a phone keeps its keyboard down until he taps it (R-0974). */
  private offer(pairing: Pairing): void {
    const list = joinList(pairing, this.all());
    const heads = isStructure(pairing.item.item_kind) ? { ...HEADS, [Section.All]: "All" } : HEADS;
    const top = el(
      "div",
      "pv-jtop",
      `<div class="cf-t">Join with which pairing?</div>` +
        `<div class="fs-search"><input type="search" placeholder="Search words, people or a year" ` +
        `aria-label="Search the pairings"></div>`,
    );
    const body = el(
      "div",
      "pv-join",
      Object.values(Section)
        .filter((section) => list[section].length)
        .map(
          (section) =>
            `<div data-section="${section}"><div class="pv-label">${esc(heads[section])}</div>` +
            `${list[section].map(joinRow).join("")}</div>`,
        )
        .join("") + `<div class="none" hidden>nothing matches</div>`,
    );
    const input = top.querySelector("input")!;
    const shown = (within: Element) => within.querySelector("[data-find]:not([hidden])") !== null;
    input.addEventListener("input", () => {
      if (!input.dataset.searched) tap(Feature.PairingJoinSearch);
      input.dataset.searched = "1";
      for (const row of body.querySelectorAll<HTMLElement>("[data-find]"))
        row.hidden = !matches(row.dataset.find!, input.value);
      for (const section of body.querySelectorAll<HTMLElement>("[data-section]"))
        section.hidden = !shown(section);
      body.querySelector<HTMLElement>(".none")!.hidden = shown(body);
    });
    this.sheet.sheet.classList.remove("pv-split");
    this.sheet.show(body, top);
  }

  /** The rows the split list offers: every entry of every box, each with every
   * coder's entry it stands for. */
  private splits(pairing: Pairing): string[][] {
    return pairOpinions(pairing).flatMap((one) => one.twins.map((twins) => twins.map(entryKey)));
  }

  /** Every entry of the pairing on screen, by name, under its opinion when
   * there are several; the one tapped goes out into a pairing of its own
   * (R-0970, R-0980). */
  private choices(pairing: Pairing): void {
    const boxes = pairOpinions(pairing).map((one, index) => ({ one, index }));
    const grouped = boxes.length > 1;
    const rows = boxes
      .map(
        ({ one, index }) =>
          (grouped ? `<div class="pv-label">opinion ${index + 1}</div>` : "") +
          one.entries
            .map(
              (entry, at) =>
                `<button class="pv-row" type="button" data-split="${esc(one.twins[at].map(entryKey).join(" "))}">` +
                `<span class="rtitle">${esc(entry.who)}</span>` +
                `<span class="rsub">${grouped ? "" : `opinion ${index + 1} · `}${esc(entry.kind)}</span></button>`,
            )
            .join(""),
      )
      .join("");
    const of = grouped ? "" : ` of opinion ${boxes[0].index + 1}`;
    tap(Feature.PairingSplitList);
    this.sheet.sheet.classList.add("pv-split");
    this.sheet.show(`<div class="cf-t">Take which entry out${of}?</div>${rows}`);
  }

  private async split(keys: string[]): Promise<void> {
    const pairing = this.pairing()!;
    this.sheet.close();
    const picked = entries(pairing).filter((one) => keys.includes(entryKey(one)));
    tap(Feature.PairingSplitPick);
    await api.split(this.cutId, picked);
    await this.reread(pairing.item.id);
  }

  private async join(otherId: number, from: Section): Promise<void> {
    const pairing = this.pairing()!;
    const other = this.all().find((one) => one.item.id === otherId)!;
    tap(from === Section.Near ? Feature.PairingJoinNear : Feature.PairingJoinAll);
    this.sheet.close();
    await api.join(pairing.item.id, [...entries(pairing), ...entries(other)]);
    await this.reread(pairing.item.id);
  }

  /** After a join or a split the server has set each changed pairing agreed
   * or disputed again and cleared his votes on it, so the items and votes are
   * read again; the screen stays on `stay`, or on the first item when the
   * pairing it was on is gone or is agreed and off the ballot (R-0980). */
  private async reread(stay: number): Promise<void> {
    const [items, votes] = await Promise.all([api.items(this.cutId), api.votes(this.cutId)]);
    this.place(items);
    this.mine = new Map(votes.map((vote) => [vote.review_item_id, vote]));
    this.step(Math.max(this.all().findIndex((one) => one.item.id === stay), 0));
  }

  /** The family one version was written on, which the editor of a person or a
   * bond needs to offer the couples and the partners it can name. */
  private family(item: BallotItem): Family {
    const record = this.records.get(item.opinions[0]?.coding_id ?? -1);
    return {
      people: (record?.people ?? []) as Person[],
      pair_bonds: record?.pair_bonds ?? [],
      events: record?.events ?? [],
    };
  }

  private bondEditor(item: BallotItem, bond: PairBond): HTMLElement {
    const family = this.family(item);
    const self = family.people.find((one) => one.id === bond.person_a) ?? family.people[0];
    return openBondEditor(bond, self, family, {
      done: () => this.sheet.close(),
      onSave: (body) => void this.own({ ...bond, ...body }),
    });
  }

  /** "change…" opens the app's own editor over the ballot, prefilled, so you can
   * write an opinion nobody wrote (R-0257, R-0326). */
  private change(item: BallotItem): void {
    tap(Feature.BallotChange);
    const vote = this.mine.get(item.id);
    const from =
      vote?.choice === VoteChoice.Change ? vote.value : (item.opinions[0]?.item ?? {});
    const people = choosable(item, this.who);
    const editor =
      item.item_kind === ItemKind.Person
        ? openPersonEditor(from as unknown as Person, {
            done: () => this.sheet.close(),
            family: this.family(item),
            onSave: (body) => void this.own({ ...from, ...body }),
          })
        : item.item_kind === ItemKind.PairBond
          ? this.bondEditor(item, from as unknown as PairBond)
          : openEditor(
              from as unknown as TimelineEvent,
              people,
              () => this.sheet.close(),
              undefined,
              undefined,
              (body) => void this.own(body),
            );
    // The person form's parents and pair-bond pickers write to the diagram
    // itself, not to the vote, so they stay shut while hand edits are off.
    if (!HAND_EDITS)
      editor
        .querySelectorAll<HTMLButtonElement>(".parents, .bondrow")
        .forEach((one) => (one.disabled = true));
    editor.querySelector(".save")!.textContent = "save as my opinion";
    editor
      .querySelector(".acts")
      ?.before(
        el(
          "div",
          "hint",
          "The transcript line and the session it came from are kept with the " +
            "event; they are not edited here.",
        ),
      );
    editor.querySelector(".del")?.remove();
    editor.querySelector(".acts")?.append(el("button", "del", "cancel"));
    editor.querySelector(".acts .del")!.addEventListener("click", () => this.sheet.close());
    this.sheet.show(editor);
  }

  private async own(body: Record<string, unknown>): Promise<void> {
    await this.vote(VoteChoice.Change, body);
    this.sheet.close();
  }

  close(): void {
    this.live = false;
    this.sheet.close();
    this.context.drop();
    this.list.drop();
    this.how.drop();
    this.chip.remove();
    this.help.remove();
  }
}
