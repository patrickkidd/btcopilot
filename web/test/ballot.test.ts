import { describe, expect, it, vi } from "vitest";

vi.mock("../src/api", async (real) => ({
  ...(await real<typeof import("../src/api")>()),
  castVote: vi.fn(async (id: number, choice: string, value: unknown, reason: unknown) => ({
    id: 1,
    review_item_id: id,
    choice,
    value,
    reason,
  })),
  split: vi.fn(async () => ({ items: [], deleted: [] })),
  join: vi.fn(),
  openVote: vi.fn(),
  closeVote: vi.fn(),
  cut: vi.fn(),
  records: vi.fn(async () => []),
  items: vi.fn(async () => []),
  votes: vi.fn(async () => []),
}));
vi.mock("../src/track", async (real) => ({
  ...(await real<typeof import("../src/track")>()),
  tap: vi.fn(),
}));

import * as api from "../src/api";
import { Feature, tap } from "../src/track";
import {
  AGREED,
  Ballot,
  Section,
  ballotOrder,
  Context,
  contextMarkup,
  entryKey,
  findable,
  joinList,
  listed,
  matches,
  opinionCard,
  passage,
  ownCard,
  opinionCards,
  pairOpinions,
  toPairing,
  whoOf,
  writtenDate,
  eventsOf,
  litCoding,
  names,
  quote,
  rowOf,
  what,
  when,
  wordedLine,
  words,
  yearText,
  type ListFill,
} from "../src/ballot";
import {
  Confidence,
  ItemKind,
  ItemStatus,
  VoteChoice,
  type BallotItem,
  type CodingRecord,
  type Opinion,
  type Vote,
} from "../src/types";

const item = (
  id: number,
  event: Record<string, unknown>,
  person: string | null = null,
): BallotItem =>
  ({
    id,
    item_kind: ItemKind.Event,
    status: ItemStatus.Disputed,
    coders: 2,
    not_coded: 0,
    people: [],
    opinions: [{ coding_id: id, person_name: person, item: event }],
  }) as unknown as BallotItem;

describe("the date word", () => {
  // R-0318
  it("says an event has no date yet rather than calling it undated", () => {
    expect(when(null)).toBe("no date yet");
    expect(when("")).toBe("no date yet");
  });

  // R-0438
  it("reads a year on its own as the year", () => {
    expect(when("1998")).toBe("1998");
  });
});

describe("what a row is named", () => {
  // R-0318
  it("uses the description when there is one", () => {
    expect(what(item(1, { kind: "noted", description: "left for Juneau" }))).toBe(
      "left for Juneau",
    );
  });

  // R-0318
  it("says the kind in words when the description is empty", () => {
    expect(what(item(1, { kind: "shift", description: "" }))).toBe("a shift");
    expect(what(item(2, { kind: "death" }))).toBe("a death");
  });

  // R-0318
  it("names who and what together, never a placeholder", () => {
    expect(names(item(1, { kind: "birth" }, "Marcus"))).toBe("Marcus · a birth");
    expect(names(item(2, { kind: "shift" }))).toBe("a shift");
  });
});

describe("the events of a cut", () => {
  // R-0316
  it("reads in the order they happened", () => {
    const events = eventsOf([
      item(1, { kind: "shift", dateTime: "2021-06-02" }),
      item(2, { kind: "noted", description: "left for Juneau", dateTime: "1998-01-09" }),
      item(3, { kind: "death", dateTime: "2010-03-11" }),
    ]);
    expect(events.map((one) => one.id)).toEqual([2, 3, 1]);
  });
});

describe("which version is lit", () => {
  const vote = (coding: number) =>
    ({
      choice: VoteChoice.Opinion,
      value: { coding_id: coding },
    }) as unknown as Vote;

  // R-0339
  it("is the one this coder chose while the vote is open", () => {
    expect(litCoding(item(1, { kind: "birth" }), vote(7), false)).toBe(7);
  });

  // R-0339
  it("is the one the meeting kept once the cut is ratified", () => {
    const decided = { ...item(1, { kind: "birth" }), kept_coding_id: 9 };
    expect(litCoding(decided, vote(7), true)).toBe(9);
  });

  // R-0339
  it("lights nothing when a ratified item was written out rather than kept", () => {
    expect(litCoding(item(1, { kind: "birth" }), vote(7), true)).toBeNull();
  });
});

describe("the values a coder reads", () => {
  // R-0869
  it("words an opinion's kind, date and relationship, never the stored slug", () => {
    const opinion = {
      person_name: "Rosa",
      item: { dateTime: "1971-03-02", kind: "shift", relationship: "defined-self" },
    } as never;
    const said = words(opinion, ["dateTime", "person_name", "kind", "relationship"]);
    expect(said).toContain(when("1971-03-02"));
    expect(said).toContain("a shift");
    expect(said).toContain("defined self");
    expect(said).not.toMatch(/1971-03-02|defined-self|· shift/);
  });

  // R-0869
  it("words a line the server already joined, value by value", () => {
    const said = wordedLine("1971-03-02 · shift · distance · left for Juneau");
    expect(said).toBe(`${when("1971-03-02")} · a shift · relationship: distance · left for Juneau`);
  });

  // R-0869
  it("names the variable an up or a down belongs to", () => {
    expect(wordedLine("symptom: up · anxiety: down")).toBe("symptom up · anxiety down");
  });
});

describe("a quoted line on the vote", () => {
  const said = { statement_id: 4, who: "Coach", text: "When did it start? [[ask:high school years]]", number: 1 };

  // R-0072, R-0270
  it("draws the coach's markup as the chat does, never as brackets", () => {
    const html = quote(said);
    expect(html).not.toContain("[[");
    expect(html).toContain("<b>Coach:</b> &ldquo;When did it start? ");
    expect(html).toContain('class="chip ask" data-kind="ask"');
    expect(html).toContain(">[high school years]</button>&rdquo;");
  });
});

const opinion = (
  coding: number,
  itemId: number,
  event: Record<string, unknown>,
  extra: Partial<Opinion> = {},
): Opinion => ({
  coding_id: coding,
  item_id: itemId,
  person_name: "Ada",
  box: String.fromCharCode(64 + coding),
  same: String(itemId),
  item: event,
  ...extra,
});

/** The server's box and what reads the same in it, for versions it put together. */
const inBox = (box: string, same = "one") => ({ box, same });

const pairing = (id: number, opinions: Opinion[]): BallotItem =>
  ({
    id,
    item_kind: ItemKind.Event,
    status: ItemStatus.Disputed,
    coders: 3,
    not_coded: 0,
    people: [],
    line: null,
    opinions,
  }) as unknown as BallotItem;

const moved = {
  kind: "shift",
  dateTime: "1994-01-01",
  datePrecision: "year",
  dateCertainty: "approximate",
  anxiety: "up",
  title: "Moved",
};

describe("a pairing on the vote", () => {
  // R-0965, R-0995
  it("puts the versions the server boxed together in one box, whatever their words, and keeps a coder's joined entries as one version", () => {
    const item = pairing(14, [
      opinion(1, 10, { ...moved, title: "Moved in" }, inBox("A")),
      opinion(2, 20, { ...moved, title: "Into the stepfather's house" }, inBox("A")),
      opinion(3, 30, moved, inBox("B")),
      opinion(3, 31, { kind: "noted", dateTime: "1994-01-01", datePrecision: "year", title: "Moved" }, inBox("B", "two")),
    ]);
    const opinions = pairOpinions(toPairing(item, new Map()));
    expect(opinions).toHaveLength(2);
    expect(opinions.find((one) => one.codings.length === 2)!.codings.sort()).toEqual([1, 2]);
    expect(opinions.find((one) => one.codings[0] === 3)!.entries).toHaveLength(2);
  });

  // R-0996, R-0252
  it("draws the boxes in the order of the letters the server gives, each under its letter, never opinion N", () => {
    const item = pairing(7, [
      opinion(1, 1, { ...moved, anxiety: "down" }, inBox("C")),
      opinion(2, 2, moved, inBox("A")),
      opinion(3, 3, { ...moved, anxiety: "same" }, inBox("B")),
    ]);
    const opinions = pairOpinions(toPairing(item, new Map()));
    expect(opinions.map((one) => [one.box, one.codings[0]])).toEqual([["A", 2], ["B", 3], ["C", 1]]);
    const html = opinionCards(opinions, null);
    expect(html.match(/<div class="pv-label"><span class="pv-letter">[A-Z]<\/span><\/div>/g)).toEqual(
      ["A", "B", "C"].map((box) => `<div class="pv-label"><span class="pv-letter">${box}</span></div>`),
    );
    expect(html).not.toMatch(/opinion \d/);
  });

  // R-0995
  it("stands each coder's entry beside the entry the server says reads the same, whatever order they come in", () => {
    const item = pairing(8, [
      opinion(1, 1, moved, inBox("A", "x")),
      opinion(1, 2, { ...moved, kind: "noted" }, inBox("A", "y")),
      opinion(2, 4, { ...moved, kind: "noted" }, inBox("A", "y")),
      opinion(2, 3, moved, inBox("A", "x")),
    ]);
    const [box] = pairOpinions(toPairing(item, new Map()));
    expect(box.twins.map((twins) => twins.map(entryKey))).toEqual([["1:1", "2:3"], ["1:2", "2:4"]]);
    expect(box.codings).toEqual([1, 2]);
  });

  // R-0956, R-0965
  it("shows the date as far as it was said, an estimate or an unsure date as its year, and a stand-in as no date", () => {
    const [entry] = toPairing(pairing(1, [opinion(1, 1, moved)]), new Map()).versions[0];
    expect(writtenDate(entry)).toBe("1994");
    for (const date of ["1900-01-01", "0001-01-01", "1970-01-01"])
      expect(writtenDate({ ...entry, date })).toBe("no date yet");
    expect(writtenDate({ ...entry, date: "" })).toBe("no date yet");
    expect(writtenDate({ ...entry, date: "1900-06-15", prec: "day", cert: "certain" })).toBe("15 Jun 1900");
    expect(writtenDate({ ...entry, date: "1990-01-01", prec: "day", cert: "approximate" })).toBe("1990");
    expect(writtenDate({ ...entry, date: "1930-01-01", prec: "", cert: "unknown" })).toBe("1930");
    expect(writtenDate({ ...entry, date: "1970-09-01", prec: "month", cert: "certain" })).toBe("Sep 1970");
    expect(writtenDate({ ...entry, date: "1980-05-11", prec: "day", cert: "certain" })).toBe("11 May 1980");
    expect(writtenDate({ ...entry, date: "1997-01-01", end: "1997-06-01" })).toBe("1997");
  });

  // R-0965, R-0967
  it("gives a noted event beside a shift none of the shift's places, so they differ by the kind alone", () => {
    const item = pairing(5, [
      opinion(1, 1, { kind: "noted", dateTime: "2015-09-01", datePrecision: "month", title: "Started grad program" }),
      opinion(2, 2, {
        kind: "shift",
        dateTime: "2015-09-01",
        datePrecision: "month",
        anxiety: "down",
        functioning: "up",
        relationship: "defined-self",
        relationshipTargets: [7],
        title: "Moved to SF",
      }, { toward_names: ["Lee"] }),
      opinion(3, 3, { kind: "shift", dateTime: "2015-09-01", datePrecision: "month", anxiety: "up" }),
    ]);
    const opinions = pairOpinions(toPairing(item, new Map()));
    const noted = opinionCards(opinions.filter((one) => one.entries[0].kind === "noted"), null);
    expect(noted).not.toMatch(/recorded/);
    const html = opinionCards(opinions, null);
    expect(html).toContain('<span class="pv-tag pv-diff">noted</span>');
    expect(html).toContain("no functioning recorded");
    expect(html.match(/no functioning recorded/g)).toHaveLength(1);
  });

  // R-0965
  it("writes a couple event's two people as a couple, never as a shift toward someone", () => {
    const record = (id: number, partner: string) =>
      ({ coding_id: id, people: [{ id: 5, name: partner }], pair_bonds: [], events: [] }) as unknown as CodingRecord;
    const item = pairing(6, [
      opinion(1, 1, { kind: "bonded", dateTime: "2005-01-01", person: 1, spouse: 5, relationshipTargets: [] }),
      opinion(2, 2, { kind: "bonded", dateTime: "2006-01-01", person: 1, spouse: 5, relationshipTargets: [] }),
    ]);
    const records = new Map([[1, record(1, "Emily")], [2, record(2, "Em")]]);
    const html = opinionCards(pairOpinions(toPairing(item, records)), null);
    expect(html).not.toContain("pv-arrow");
    expect(html).toContain('<span class="pv-diff">Ada &amp; Emily</span>');
    expect(html).toContain('<span class="pv-diff">Ada &amp; Em</span>');
  });

  // R-0965
  it("walks the pairings in the order of the conversation, then people, couples, events, then the earliest date any coder gave", () => {
    const said = (id: number) => ({ line: { statement_id: id, who: "Ada", text: "", number: id } });
    const at = (
      id: number,
      kind: ItemKind,
      lines: number[],
      dates: string[] = ["2000-01-01"],
    ): BallotItem => ({
      ...pairing(
        id,
        dates.map((dateTime, n) => opinion(n + 1, id, { dateTime }, lines[n] ? said(lines[n]) : {})),
      ),
      item_kind: kind,
    });
    const items = [
      at(1, ItemKind.Event, [40, 9], ["2000-01-01", "2000-01-01"]),
      at(2, ItemKind.Event, [9], ["2015-09-01"]),
      at(3, ItemKind.Event, [9, 9], ["2016-01-01", "1990-01-01"]),
      at(4, ItemKind.Person, [9]),
      at(5, ItemKind.PairBond, [9]),
      at(6, ItemKind.Event, [3]),
      at(7, ItemKind.Event, []),
    ];
    expect(ballotOrder(items).map((one) => one.id)).toEqual([6, 4, 5, 3, 1, 2, 7]);
  });

  // R-0965
  it("walks by the statement whose passage each pairing shows, the one most entries were written from, so the passage never goes back", () => {
    const said = (id: number) => ({ line: { statement_id: id, who: "Ada", text: "", number: id } });
    const at = (id: number, lines: number[]): BallotItem =>
      pairing(
        id,
        lines.map((line, n) => opinion(n + 1, id, { dateTime: "2000-01-01" }, said(line))),
      );
    const items = [at(1, [39, 46, 46]), at(2, [40, 41]), at(3, [44])];
    const walked = ballotOrder(items);
    expect(walked.map((one) => one.id)).toEqual([2, 3, 1]);
    expect(walked.map((one) => toPairing(one, new Map()).line?.statement_id)).toEqual([40, 44, 46]);
  });

  // R-0965, R-0966
  it("draws an opinion written with change… as a card like the others, never as a sentence", () => {
    const item = { ...pairing(10, [opinion(1, 1, moved), opinion(2, 2, { ...moved, anxiety: "down" })]), people: [{ id: 3, name: "Ann" }] };
    const html = ownCard(
      toPairing(item, new Map()),
      { kind: "noted", person: 3, dateTime: "1950-01-01", datePrecision: "year", dateCertainty: "approximate", title: "Moved to Anchorage" },
      new Map(),
      whoOf([item]),
    );
    expect(html).toContain("your opinion");
    expect(html).toContain('<span class="pv-tag pv-diff">noted</span>');
    expect(html).toContain("1950");
    expect(html).toContain("Ann");
    expect(html).not.toMatch(/Jan|something noted|recorded/);
  });

  // R-0990
  it("shows every opinion's own words whole, wrapped, never cut to one line", () => {
    const long = "Packed up the house in one weekend and drove north without telling anyone where";
    const item = { ...pairing(11, [opinion(1, 1, { ...moved, title: long }), opinion(2, 2, { ...moved, title: long, anxiety: "down" })]), people: [{ id: 3, name: "Ann" }] };
    const shown = toPairing(item, new Map());
    const html =
      opinionCards(pairOpinions(shown), null) +
      ownCard(shown, { kind: "noted", person: 3, dateTime: "1950-01-01", title: long }, new Map(), whoOf([item]));
    expect(html.match(/<div class="pv-words">Packed up/g)).toHaveLength(3);
    expect(html).not.toContain("clip");
  });

  // R-0965, R-0966
  it("puts the accent only on what the opinions part ways on, with no field names, coder names or counts", () => {
    const item = pairing(3, [
      opinion(1, 1, moved, { coder: "ballot1" }),
      opinion(2, 2, { ...moved, anxiety: "down", relationshipTargets: [7] }, { toward_names: ["Jim"] }),
    ]);
    const seen = toPairing(item, new Map());
    const html = opinionCards(pairOpinions(seen), null);
    expect(html).toContain('<span class="chip pv-diff">anxiety ↑</span>');
    expect(html).toContain('<span class="pv-same">1994</span>');
    expect(html).toContain('<span class="pv-diff">Jim</span>');
    expect(html).toContain('<span class="pv-tag pv-same">shift</span>');
    expect(html).not.toMatch(/ballot1|coders?\b|date:|kind:/);
    expect(html.match(/pv-letter">[A-Z]/g)).toEqual(['pv-letter">A', 'pv-letter">B']);
  });

  // R-0965, R-0966
  it("accents nothing inside one opinion, even where a coder's own entries differ", () => {
    const item = pairing(4, [opinion(1, 1, moved), opinion(1, 2, { ...moved, anxiety: "down" })]);
    const seen = toPairing(item, new Map());
    const html = opinionCards(pairOpinions(seen), null);
    expect(html).not.toContain("pv-diff");
  });

  // R-0965, R-0967
  it("accents a place in every card when the opinions hold different numbers of entries, and never a place they agree on", () => {
    const item = pairing(6, [
      opinion(1, 1, moved),
      opinion(2, 2, moved),
      opinion(2, 3, { ...moved, kind: "noted", anxiety: "down" }),
    ]);
    const html = opinionCards(pairOpinions(toPairing(item, new Map())), null);
    expect(html).toContain('<span class="pv-tag pv-diff">1 shift</span>');
    expect(html).toContain('<span class="pv-tag pv-diff">2 events</span>');
    expect(html.match(/<span class="pv-tag pv-diff">shift<\/span>/g)).toHaveLength(1);
    expect(html).toContain('<span class="pv-tag pv-diff">noted</span>');
    expect(html.match(/<span class="chip pv-diff">anxiety ↑<\/span>/g)).toHaveLength(2);
    expect(html).toContain('<span class="chip pv-diff">anxiety ↓</span>');
    expect(html).not.toMatch(/pv-diff">(1994|Ada)</);
  });

  // R-0983, R-0970
  it("puts each box's count in its tag, in the accent, when the opinions hold different numbers of entries", () => {
    const mother = (coding: number, id: number, name: string) =>
      opinion(coding, id, { id, name, gender: "female", parents: null });
    const item = {
      ...pairing(43, [mother(1, 2, "Julia's mother"), mother(1, 3, "Anthony's mother"), mother(2, 2, "Jim's first wife")]),
      item_kind: ItemKind.Person,
    };
    const html = opinionCards(pairOpinions(toPairing(item, new Map())), null);
    expect(html).toContain('<span class="pv-tag pv-diff">2 people</span>');
    expect(html).toContain('<span class="pv-tag pv-diff">1 person</span>');
    expect(html).not.toContain("separate");
    const even = { ...item, opinions: [mother(1, 2, "Julia's mother"), mother(2, 2, "Jim's first wife")] };
    expect(opinionCards(pairOpinions(toPairing(even, new Map())), null)).not.toMatch(/>1 person</);
  });

  // R-0961, R-0965
  it("merges parents named in either order, and accents neither order", () => {
    const record = (bond: [number, number]) =>
      ({
        people: [
          { id: 1, name: "Wally" },
          { id: 2, name: "Louann" },
          { id: 3, name: "Kid" },
        ],
        pair_bonds: [{ id: 7, person_a: bond[0], person_b: bond[1] }],
      }) as unknown as CodingRecord;
    const kid = { id: 3, name: "Kid", gender: "male", parents: 7 };
    const item = {
      ...pairing(5, [opinion(1, 3, kid, inBox("A")), opinion(2, 3, kid, inBox("A"))]),
      item_kind: ItemKind.Person,
    };
    const seen = toPairing(
      item,
      new Map([
        [1, record([1, 2])],
        [2, record([2, 1])],
      ]),
    );
    const opinions = pairOpinions(seen);
    expect(opinions).toHaveLength(1);
    expect(opinionCards(opinions, null)).not.toContain("pv-diff");
  });

  // R-0967, R-0968
  it("shows Emily's places in every card, the gender not recorded as an empty chip, and merges the cards that differ only by name", () => {
    const record = { people: [], pair_bonds: [] } as unknown as CodingRecord;
    const emily = (name: string, gender: string | null) => ({ id: 9, name, gender, parents: null });
    const item = {
      ...pairing(8, [
        opinion(1, 9, emily("Emily", null), inBox("A")),
        opinion(2, 9, emily("Patrick's partner", "female"), inBox("B")),
        opinion(3, 9, emily("Emily", null), inBox("A")),
        opinion(4, 9, emily("Emily", "female"), inBox("B")),
      ]),
      item_kind: ItemKind.Person,
    };
    const records = new Map([1, 2, 3, 4].map((id) => [id, record]));
    const opinions = pairOpinions(toPairing(item, records));
    expect(opinions).toHaveLength(2);
    const html = opinionCards(opinions, null);
    expect(html.match(/<span class="pv-same">Emily<\/span>/g)).toHaveLength(2);
    expect(html).not.toContain("Patrick's partner");
    expect(html.match(/chip pv-diff">no gender recorded</g)).toHaveLength(1);
    expect(html.match(/chip pv-diff">female</g)).toHaveLength(1);
    expect(html.match(/chip pv-same">no parents recorded</g)).toHaveLength(2);
    expect(html).not.toContain("no last name recorded");
  });

  // R-0968
  it("names Jim's first wife the same on every card, by the first name given on a tie, and never accents her name", () => {
    const wife = (name: string) => ({ id: 2, name, gender: "female", parents: null });
    const record = (name: string) =>
      ({
        people: [
          { id: 1, name: "Jim" },
          { id: 2, name },
        ],
        pair_bonds: [{ id: 5, person_a: 1, person_b: 2 }],
      }) as unknown as CodingRecord;
    const given = ["Jim's first wife", "Jim's ex-wife", "Julia's mother"];
    const records = new Map(given.map((name, at) => [at + 1, record(name)]));
    const her = {
      ...pairing(30, given.map((name, at) => opinion(at + 1, 2, wife(name), inBox("A")))),
      item_kind: ItemKind.Person,
    };
    const jim = {
      ...pairing(31, [1, 2, 3].map((coding) => opinion(coding, 1, { id: 1, name: "Jim" }, inBox("A")))),
      item_kind: ItemKind.Person,
    };
    const couple = {
      ...pairing(32, [1, 2, 3].map((coding) => opinion(coding, 5, { id: 5, person_a: 1, person_b: 2 }, inBox("A")))),
      item_kind: ItemKind.PairBond,
    };
    const moved = pairing(33, [
      opinion(1, 9, { kind: "shift", person: 2, anxiety: "up" }, { person_name: given[0] }),
      opinion(3, 9, { kind: "shift", person: 2, anxiety: "down" }, { person_name: given[2] }),
    ]);
    const who = whoOf([her, jim, couple, moved]);
    const cards = (item: BallotItem) =>
      opinionCards(pairOpinions(toPairing(item, records, who)), null);

    const herCards = pairOpinions(toPairing(her, records, who));
    expect(herCards).toHaveLength(1);
    expect(cards(her)).toContain('<span class="pv-same">Jim&#39;s first wife</span>');
    expect(cards(couple)).toContain("Jim &amp; Jim&#39;s first wife");
    expect(cards(couple)).not.toMatch(/ex-wife|Julia/);
    expect(cards(moved).match(/<span class="pv-same">Jim&#39;s first wife<\/span>/g)).toHaveLength(2);
    expect(cards(moved)).not.toContain("Julia");
  });

  // R-0967
  it("compares Jane's parents by who they are, so two spellings are one value, and accents the place in every card", () => {
    const record = (louann: string) =>
      ({
        people: [
          { id: 1, name: "Wally" },
          { id: 2, name: louann },
          { id: 3, name: "Jane" },
        ],
        pair_bonds: [{ id: 7, person_a: 1, person_b: 2 }],
      }) as unknown as CodingRecord;
    const jane = { id: 3, name: "Jane", gender: "female", parents: 7 };
    const people = (id: number, person: number) =>
      ({
        ...pairing(id, [1, 2, 3].map((coding) => opinion(coding, person, {}))),
        item_kind: ItemKind.Person,
      }) as BallotItem;
    const item = {
      ...pairing(5, [
        opinion(1, 3, jane, inBox("A")),
        opinion(2, 3, { ...jane, parents: null }, inBox("B", "none")),
        opinion(2, 4, jane, inBox("B")),
        opinion(3, 3, jane, inBox("A")),
      ]),
      item_kind: ItemKind.Person,
    };
    const who = whoOf([people(20, 1), people(21, 2), item]);
    const records = new Map([
      [1, record("Louann")],
      [2, record("LouAnn")],
      [3, record("LouAnn")],
    ]);
    const opinions = pairOpinions(toPairing(item, records, who));
    expect(opinions).toHaveLength(2);
    const html = opinionCards(opinions, null);
    expect(html).toMatch(/chip pv-diff">born to (Louann|LouAnn) &amp; Wally</);
    expect(html).toContain('chip pv-diff">no parents recorded<');
    expect(html).not.toMatch(/chip pv-same">born to/);
    expect(html).not.toMatch(/pv-diff">(Jane|female)</);
  });

  // R-0970
  it("draws every opinion as one box, a coder's several entries as rows under a line saying how many, no row tappable", () => {
    const mother = (id: number, name: string) => ({ id, name, gender: "female", parents: null });
    const item = {
      ...pairing(40, [
        opinion(1, 2, mother(2, "Julia's mother")),
        opinion(1, 3, mother(3, "Anthony's mother")),
        opinion(1, 4, mother(4, "Joseph's mother")),
        opinion(2, 2, mother(2, "Jim's first wife")),
        opinion(3, 2, mother(2, "Jim's ex-wife")),
      ]),
      item_kind: ItemKind.Person,
    };
    const opinions = pairOpinions(toPairing(item, new Map()));
    const html = opinionCards(opinions, null);
    expect(html.match(/class="opinion /g)).toHaveLength(opinions.length);
    const box = html.split('class="opinion ').find((one) => one.includes(">3 people</span>"))!;
    expect(box).toMatch(/^tap pv many"/);
    expect(box.match(/class="pv-entry"/g)).toHaveLength(3);
    expect(box.match(/pv-tag/g)).toHaveLength(1);
    expect(html).not.toMatch(/data-entry|data-row/);
  });

  // R-0963, R-0967, R-0970
  it("lights a box only when every coder's entry it stands for is picked", () => {
    const item = pairing(9, [opinion(1, 1, moved, inBox("A")), opinion(2, 2, moved, inBox("A")), opinion(3, 3, { ...moved, anxiety: "down" }, inBox("B"))]);
    const opinions = pairOpinions(toPairing(item, new Map()));
    expect(opinions).toHaveLength(2);
    const merged = opinions.findIndex((one) => one.codings.length === 2);
    const lit = (chosen: string[]) =>
      opinionCards(opinions, null, new Set(chosen)).includes(`pv on" data-opinion="${merged}"`);
    expect(lit(["1:1", "2:2"])).toBe(true);
    expect(lit(["1:1"])).toBe(false);
  });

  // R-0968, R-0970
  it("names each row of a coder's several entries as that coder named it, and everyone else by the most given name", () => {
    const mother = (id: number, name: string) => ({ id, name, gender: "female", parents: null });
    const given = ["Julia's mother", "Anthony's mother", "Joseph's mother"];
    const her = {
      ...pairing(41, [
        ...given.map((name, at) => opinion(1, at + 2, mother(at + 2, name))),
        opinion(2, 2, mother(2, "Jim's first wife"), inBox("B")),
        opinion(3, 2, mother(2, "Jim's first wife"), inBox("B")),
      ]),
      item_kind: ItemKind.Person,
    };
    const moved = pairing(42, [
      opinion(1, 9, { kind: "shift", person: 3, anxiety: "up" }, { person_name: given[1] }),
      opinion(1, 8, { kind: "shift", person: 4, anxiety: "up" }, { person_name: given[2] }),
      opinion(2, 9, { kind: "shift", person: 2, anxiety: "up" }, { person_name: "Jim's first wife" }),
    ]);
    const who = whoOf([her, moved]);
    const cards = (item: BallotItem) =>
      opinionCards(pairOpinions(toPairing(item, new Map(), who)), null);
    for (const name of given)
      expect(cards(her)).toContain(`<span class="pv-same">${name.replace("'", "&#39;")}</span>`);
    expect(cards(her).match(/Jim&#39;s first wife/g)).toHaveLength(1);
    expect(cards(moved)).toContain("Anthony&#39;s mother");
    expect(cards(moved)).toContain("Joseph&#39;s mother");
    expect(cards(moved)).not.toMatch(/pv-diff">(Anthony|Joseph|Jim)/);
  });

});

vi.stubGlobal("window", { BOOTSTRAP: { user: { pro: false } } });
vi.mock("../src/toast", async (real) => ({ ...(await real<typeof import("../src/toast")>()), toast: vi.fn() }));
const { line } = await import("../src/coding");
const { toast } = await import("../src/toast");

describe("where a code was said, behind an (i)", () => {
  const said = (id: number) => ({ line: { statement_id: id, who: "Ada", text: `line ${id}`, number: id } });
  const at = (coding: number, id: number, line: number, change = {}) =>
    opinion(coding, id, { ...moved, ...change }, said(line));
  const marks = (html: string) => [...html.matchAll(/data-line="(\d+)" data-box="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const words = (html: string) => html.replace(/<[^>]*>/g, " ").split(/\s+/).filter(Boolean);

  // R-0977, R-0975
  it("puts the app's (i) on the passage, opening its own line, and no words", () => {
    const html = passage(said(9).line);
    expect(html).toContain('class="info" aria-label="where this was said" data-line="9"');
    expect(html).not.toMatch(/open in transcript/);
    expect(words(html)).toEqual(words(html.replace(/<button[\s\S]*?<\/button>/, "")));
  });

  // R-0977
  it("puts an (i) beside a box only when it was written from another line than the passage", () => {
    const shown = toPairing(pairing(1, [at(1, 1, 9), at(2, 2, 9), at(3, 3, 12, { anxiety: "down" })]), new Map());
    const opinions = pairOpinions(shown);
    const other = opinions.findIndex((one) => one.codings.includes(3));
    expect(marks(opinionCards(opinions, null, new Set(), shown.line!.statement_id))).toEqual([[12, other]]);
  });

  // R-0977
  it("puts no (i) beside any box when every box was written from the passage's line", () => {
    const shown = toPairing(pairing(2, [at(1, 1, 9), at(2, 2, 9, { anxiety: "down" })]), new Map());
    expect(marks(opinionCards(pairOpinions(shown), null, new Set(), 9))).toEqual([]);
  });

  // R-0977
  it("puts one (i) per other line, in row order, beside a box whose rows came from two other lines", () => {
    const shown = toPairing(
      pairing(3, [at(1, 1, 9), at(1, 2, 15, { kind: "noted" }), at(1, 3, 12, { anxiety: "down" }), at(2, 4, 9), at(3, 5, 9)]),
      new Map(),
    );
    const opinions = pairOpinions(shown);
    const several = opinions.findIndex((one) => one.entries.length > 1);
    const rows = opinions[several].entries.map((entry) => entry.line!.statement_id).filter((id) => id !== 9);
    expect(marks(opinionCards(opinions, null, new Set(), 9))).toEqual(rows.map((id) => [id, several]));
    expect(rows).toHaveLength(2);
  });

  // R-0985, R-0977
  it("puts each entry's (i) on its own row in a box of several, and none beside the box", () => {
    const shown = toPairing(
      pairing(5, [at(1, 1, 9), at(1, 2, 15, { kind: "noted", title: "Moved out" }), at(1, 3, 12, { title: "Stayed up" }), at(2, 4, 9)]),
      new Map(),
    );
    const opinions = pairOpinions(shown);
    const html = opinionCards(opinions, null, new Set(), 9);
    const several = opinions.findIndex((one) => one.entries.length > 1);
    const box = html.split('class="opinion ').find((one) => one.includes(`data-opinion="${several}"`))!;
    expect(box.match(/class="ctx-is bl-rowi"/g)).toHaveLength(2);
    expect(marks(box)).toEqual([[15, several], [12, several]]);
    expect(html).not.toContain(`<span class="pv-letter">${opinions[several].box}</span><span class="ctx-is">`);
  });

  // R-0977, R-0975
  it("shows only what the person and the coach said, in the chat's own bubbles, never a coder's thread or note", () => {
    const talk = {
      count: 3,
      lines: [
        { id: 4, number: 1, who: "Ann", client: true, text: "My mother got sick" },
        { id: 7, number: 3, who: "Coach", client: false, text: "When was that?" },
      ].map((one) => ({ ...one, said: [{ text: "scribe: add Ann's mother", lines: [{ verb: "Added", text: "Ann's mother" }] }], note: "a coder's note" })),
    };
    const html = contextMarkup(talk, 7, "", line);
    expect(html.match(/class="bub line (user|coach)/g)).toEqual(['class="bub line user', 'class="bub line coach']);
    expect(html).toContain("My mother got sick");
    expect(html).toContain("When was that?");
    expect(html).not.toMatch(/scribe|Added|coder&#39;s note|coder's note/);
    expect(html).toContain('class="bub line coach sel" data-turn="7"');
    expect(html).toContain("line 3 of 3");
  });

  // R-0977
  it("heads the conversation with the box whose (i) opened it, the coder's words whole, and with nothing more from the passage's", () => {
    const shown = toPairing(pairing(4, [at(1, 1, 9), at(2, 2, 12, { anxiety: "down", title: "Moved far away from the whole family" })]), new Map());
    const opinions = pairOpinions(shown);
    const other = opinions.findIndex((one) => one.codings.includes(2));
    const talk = { count: 12, lines: [9, 12].map((id) => ({ id, number: id, who: "Ann", client: true, text: `line ${id}` })) };
    const boxed = contextMarkup(talk, 12, opinionCard(opinions, other, false), line);
    expect(boxed).toContain('<div class="ctx-box"><div class="opinion tap pv"');
    expect(boxed).toContain('<div class="pv-words">Moved far away from the whole family</div>');
    expect(contextMarkup(talk, 9, "", line)).not.toContain("ctx-box");
  });

  // R-0996, R-0977
  it("heads the conversation opened from a box's (i) with that box's letter", () => {
    const shown = toPairing(pairing(4, [at(1, 1, 9), at(2, 2, 12, { anxiety: "down" })]), new Map());
    const context = Object.assign(Object.create(Context.prototype), { open: vi.fn() });
    const button = { dataset: { box: "1", line: "12" } };
    expect(context.tapped({ closest: () => button }, 7, shown)).toBe(true);
    expect(context.open).toHaveBeenCalledWith(
      7,
      12,
      expect.stringMatching(/^<div class="pv-label"><span class="pv-letter">B<\/span><\/div><div class="opinion tap pv"/),
    );
  });

  // R-0977
  it("heads the conversation with only the rows of the box written from the line opened", () => {
    const shown = toPairing(
      pairing(5, [at(1, 1, 9), at(1, 2, 15, { kind: "noted", title: "Moved out" }), at(1, 3, 12, { title: "Stayed up" }), at(2, 4, 9)]),
      new Map(),
    );
    const opinions = pairOpinions(shown);
    const several = opinions.findIndex((one) => one.entries.length > 1);
    const head = opinionCard(opinions, several, false, 15);
    expect(head.match(/class="pv-entry"/g)).toHaveLength(1);
    expect(head).toContain("Moved out");
    expect(head).not.toContain("Stayed up");
    expect(opinionCard(opinions, several, false).match(/class="pv-entry"/g)).toHaveLength(3);
  });

  // R-0977
  it("tells the person and reports once when an (i) points at a line the cut does not hold, never a tap that does nothing", async () => {
    const context = Object.assign(Object.create(Context.prototype), {
      cut: 7,
      talk: { count: 1, lines: [{ id: 9, number: 1, who: "Ann", client: true, text: "line 9" }] },
      faults: new Set<number>(),
      clip: null,
    });
    await expect(context.open(7, 36, "")).rejects.toThrow("statement 36 is not among the lines of cut 7");
    await expect(context.open(7, 36, "")).resolves.toBeUndefined();
    expect(toast).toHaveBeenCalledTimes(2);
    expect(toast).toHaveBeenCalledWith("That line is not in this conversation");
    expect(context.clip).toBeNull();
  });
});

vi.stubGlobal("document", { querySelector: () => null });

/** The ballot on stand-ins for the elements it writes into, before the vote
 * opens (Patrick checking it) or once it is open (a coder voting). */
function ballot(items: BallotItem[], review: boolean, votes: Vote[] = []) {
  const opened: ListFill[] = [];
  const shown: string[] = [];
  const screen = {
    view: { innerHTML: "", style: {} },
    caption: { innerHTML: "", classList: { add() {} } },
    body: { innerHTML: "", querySelector: () => null },
    bar: { innerHTML: "", classList: { toggle() {} } },
  };
  const board = Object.assign(Object.create(Ballot.prototype), {
    session: "Ann, 3 March",
    ratified: false,
    review,
    cutId: 7,
    at: 0,
    from: 0,
    live: true,
    records: new Map(),
    mine: new Map(votes.map((one) => [one.review_item_id, one])),
    screen,
    handlers: { onTitle() {}, onMoved() {}, onOpening: vi.fn() },
    context: { drop() {}, tapped: () => false, up: false, close: vi.fn() },
    list: { open: (fill: ListFill) => opened.push(fill), up: false, close: vi.fn(), drop() {} },
    how: { up: false, close: vi.fn(), drop() {} },
    chip: { innerHTML: "", remove() {}, isConnected: false },
    help: { isConnected: true, remove() {} },
    sheet: {
      sheet: { classList: { add() {}, remove() {} } },
      show: (html: string) => shown.push(html),
      close() {},
    },
  });
  board.place(items);
  board.render();
  return { board, screen, opened, shown };
}

const voted = (id: number, choice = VoteChoice.Opinion): Vote => ({
  id,
  review_item_id: id,
  choice,
  value: choice === VoteChoice.Drop ? null : { coding_id: 1 },
  reason: null,
});

/** A target whose closest() finds only the one selector given. */
const tapOn = (selector: string) => ({
  target: { closest: (asked: string) => (asked === selector ? { dataset: {} } : null) },
});

const split2 = (id: number, extra: Partial<BallotItem> = {}): BallotItem => ({
  ...pairing(id, [
    opinion(1, id * 10, { ...moved, dateTime: `19${id}-05-01` }),
    opinion(2, id * 10 + 1, { ...moved, dateTime: `19${id}-05-01`, anxiety: "down" }),
  ]),
  ...extra,
});

const agreed = (id: number): BallotItem => ({
  ...pairing(id, [opinion(1, id * 10, moved), opinion(2, id * 10 + 1, moved)]),
  status: ItemStatus.Agreed,
});

describe("the ballot without the dots", () => {
  // R-0981
  it("opens the numbered list from the count under the title, the agreed numbered after the ballot", () => {
    const { board, screen, opened } = ballot([split2(71), agreed(72), split2(73)], true);
    expect(screen.caption.innerHTML).toContain('data-list="all">1 of 2 ▾</button>');
    expect(screen.caption.innerHTML).toContain('data-list="open">2 open</button>');
    expect(screen.view.innerHTML).toBe("");
    board.showList("all");
    expect(opened[0].rows.map((row) => [row.id, row.number])).toEqual([
      [71, 1],
      [73, 2],
      [72, 3],
    ]);
    expect(opened[0].rows[2].chip).toBe(AGREED);
  });

  // R-0981
  it("searches only what a row shows: its number, kind, year, who and title", () => {
    const row = {
      ...rowOf(toPairing(pairing(5, [opinion(1, 1, { ...moved, description: "out by the lake" })]), new Map()), 12),
      in: [],
      chip: "",
      end: "",
    };
    expect(listed(row, "moved 1994", "all")).toBe(true);
    expect(listed(row, "ada", "all")).toBe(true);
    expect(listed(row, "12", "all")).toBe(true);
    expect(listed(row, "lake", "all")).toBe(false);
  });

  // R-0981, R-0980
  it("filters on what is still open and, for Patrick before the vote opens, on the unsure", () => {
    const unsure = split2(82, { pairing_confidence: Confidence.Unsure } as Partial<BallotItem>);
    const sure = split2(81, { pairing_confidence: Confidence.Sure } as Partial<BallotItem>);
    const { board, screen, opened } = ballot([sure, unsure], true, [voted(81)]);
    expect(screen.caption.innerHTML).toContain('data-list="unsure">1 unsure</button>');
    board.showList("open");
    const fill = opened[0];
    expect(fill.filters.map(([key]) => key)).toEqual(["all", "open", "unsure", "agreed"]);
    expect(fill.rows.filter((row) => listed(row, "", "open")).map((row) => row.id)).toEqual([82]);
    expect(fill.rows.filter((row) => listed(row, "", "unsure")).map((row) => row.id)).toEqual([82]);
  });

  // R-0982, R-0996
  it("draws LEFT OUT as an opinion of its own under the letter the server gives, with how many coders, and a tap on it is the drop", async () => {
    const out = split2(91, { not_coded: 1, left_out_box: "C" });
    const { board, screen } = ballot([out], false);
    expect(screen.body.innerHTML).toContain('<div class="pv-label"><span class="pv-letter">C</span></div>');
    expect(screen.body.innerHTML).not.toMatch(/opinion \d/);
    expect(screen.body.innerHTML).toContain('data-out="1"><div class="pv-l1"><span class="pv-tag pv-diff">left out</span>');
    expect(screen.body.innerHTML).toContain('<span class="chip pv-same">1 coder</span>');
    expect(screen.body.innerHTML).not.toContain("left this event out");
    board.onTap(tapOn("[data-out]"));
    await vi.waitFor(() => expect(api.castVote).toHaveBeenCalledWith(91, VoteChoice.Drop, null, null));
    await vi.waitFor(() => expect(screen.body.innerHTML).toContain("pv-out on"));
    expect(screen.bar.innerHTML).toContain('class="btn on" id="bl-drop"');
  });

  // R-0985
  it("asks why only once a vote is made", () => {
    expect(ballot([split2(93)], false).screen.body.innerHTML).not.toContain("bl-say");
    expect(ballot([split2(93)], false, [voted(93)]).screen.body.innerHTML).toContain('id="bl-say"');
  });

  // R-0990
  it("draws every opinion's own words whole on the vote screen, for Patrick's check and for a coder's vote alike", () => {
    const long = "Sold the boat, quit the job and moved three time zones away within the same month";
    const item = split2(94, { opinions: split2(94).opinions.map((one) => ({ ...one, item: { ...one.item, title: long } })) });
    for (const review of [true, false]) {
      const { body } = ballot([item], review).screen;
      expect(body.innerHTML.match(new RegExp(`<div class="pv-words">${long}</div>`, "g"))).toHaveLength(2);
      expect(body.innerHTML).not.toContain("clip");
    }
  });

  const described = (item: BallotItem): BallotItem =>
    ({
      ...item,
      pairing_reason: "Likely the same move, told twice.",
      line: { statement_id: 4, who: "Coach", text: "When did you move?", number: 1 },
    }) as BallotItem;

  // R-0991
  it("draws the model's description on Patrick's check before the vote opens, with no tap and no label, under the cited chat statement and above the first box, agreed items too", () => {
    for (const item of [described(split2(61)), described(agreed(62))]) {
      const html = ballot([item], true).screen.body.innerHTML;
      const note = html.indexOf('<div class="note">Likely the same move, told twice.</div>');
      expect(note).toBeGreaterThan(html.indexOf("When did you move?"));
      expect(note).toBeLessThan(html.indexOf('class="pv-letter"'));
      expect(html).not.toContain("why paired");
    }
  });

  // R-0991
  it("keeps the certainty chip in the title row as a mark that opens nothing", () => {
    const told = split2(63, { pairing_confidence: Confidence.Unsure } as Partial<BallotItem>);
    expect(ballot([told], true).board.chip.innerHTML).toBe(
      '<span class="bl-why"><span class="tok mark c-unsure">unsure</span></span>',
    );
  });

  const choices = "{A} has the move in 1994 with anxiety up; {B} has it with anxiety down. {C} leaves the move out.";

  // R-0992, R-0994
  it("draws the text on the choices under the cited chat statement on the open vote, each {X} as the box's letter, and never the pairing call's reason", () => {
    const item = { ...described(split2(65, { not_coded: 1, left_out_box: "C" })), choices_description: choices };
    const html = ballot([item], false).screen.body.innerHTML;
    const note = html.indexOf('<div class="note"><span class="pv-letter">A</span> has the move in 1994');
    expect(note).toBeGreaterThan(html.indexOf("When did you move?"));
    expect(note).toBeLessThan(html.indexOf('<div class="pv-label">'));
    expect(html).toContain(
      'anxiety up; <span class="pv-letter">B</span> has it with anxiety down. <span class="pv-letter">C</span> leaves the move out.</div>',
    );
    expect(html).not.toMatch(/\{[A-Z]\}|Likely the same move/);
  });

  // R-0991, R-0992
  it("draws the pairing call's reason on Patrick's check and never the text on the choices", () => {
    const html = ballot([{ ...described(split2(66)), choices_description: choices }], true).screen.body.innerHTML;
    expect(html).toContain('<div class="note">Likely the same move, told twice.</div>');
    expect(html).not.toContain("leaves the move out");
  });

  // R-0992, R-0994
  it("draws nothing under the cited chat statement on the open vote when the item has no text on the choices", () => {
    for (const item of [described(split2(67)), { ...described(split2(68)), choices_description: null }]) {
      const open = ballot([{ ...item, pairing_reason: undefined }], false).screen.body.innerHTML;
      expect(open).toContain("When did you move?");
      expect(open).not.toContain('<div class="note">');
    }
  });

  // R-0981
  it("turns Next into Done only when every item has a vote, and Done opens the list saying the vote is in", () => {
    expect(ballot([split2(94), split2(95)], false, [voted(94)]).screen.bar.innerHTML).toContain("Next ›");
    const { board, screen, opened } = ballot([split2(94), split2(95)], false, [voted(94), voted(95)]);
    expect(screen.bar.innerHTML).toContain("Done");
    board.next();
    expect(opened[0].note).toBe("Your vote is in. You can change any choice until the meeting.");
  });

  // R-1004
  it("has no change… in the bar for an event, a person or a pair-bond, on a coder's vote and on Patrick's check", () => {
    const person = { ...split2(61), item_kind: ItemKind.Person, opinions: [
      opinion(1, 610, { id: 610, name: "Ann", gender: "female", parents: null }),
      opinion(2, 611, { id: 611, name: "Ann", gender: "male", parents: null }),
    ] };
    const bond = { ...split2(62), item_kind: ItemKind.PairBond, opinions: [
      opinion(1, 620, { id: 620, person_a: 1, person_b: 2, married: true }),
      opinion(2, 621, { id: 621, person_a: 1, person_b: 2, married: false }),
    ] };
    for (const item of [split2(60), person, bond])
      for (const review of [true, false]) {
        const bar = ballot([item as BallotItem], review).screen.bar.innerHTML;
        expect(bar).not.toContain("bl-change");
        expect(bar).not.toContain("change&hellip;");
        expect(bar).toMatch(/id="bl-prev"[\s\S]*id="bl-drop"[\s\S]*id="bl-next"/);
      }
  });

  const written = (id: number): Vote => ({
    id,
    review_item_id: id,
    choice: VoteChoice.Change,
    value: { ...moved, anxiety: "same" },
    reason: null,
  });

  // R-1005
  it("leaves an item voted with change… open until a box is picked, showing what was written beside the boxes but not as chosen", () => {
    const { board, screen, opened } = ballot([split2(63), split2(64)], false, [written(63), voted(64)]);
    expect(screen.caption.innerHTML).toContain('data-list="open">1 open</button>');
    expect(screen.bar.innerHTML).toContain("Next ›");
    expect(screen.bar.innerHTML).not.toContain("Done");
    expect(screen.body.innerHTML).toContain("your opinion");
    expect(screen.body.innerHTML).not.toContain('class="opinion pv on"');
    expect(screen.body.innerHTML).not.toContain("bl-say");
    board.showList("all");
    const row = opened[0].rows.find((one) => one.id === 63)!;
    expect(listed(row, "", "open")).toBe(true);
    expect(row.end).toBe("");
  });

  // R-1005
  it("counts an item voted with change… as voted once a box is picked on it", async () => {
    const { board, screen } = ballot([split2(65)], false, [written(65)]);
    expect(screen.caption.innerHTML).toContain('data-list="open">1 open</button>');
    board.onTap({
      target: { closest: (asked: string) => (asked === ".opinion[data-opinion]" ? { dataset: { opinion: "0" } } : null) },
    });
    await vi.waitFor(() => expect(api.castVote).toHaveBeenCalledWith(65, VoteChoice.Opinion, { coding_id: 1 }, null));
    await vi.waitFor(() => expect(screen.bar.innerHTML).toContain("Done"));
    expect(screen.caption.innerHTML).toContain('data-list="open">0 open</button>');
    expect(screen.body.innerHTML).not.toContain("your opinion");
  });

  // R-0983
  it("puts away the list or How to vote on '<' before it leaves the ballot", () => {
    const { board } = ballot([split2(96)], false);
    expect(board.back()).toBe(false);
    board.list.up = true;
    expect(board.back()).toBe(true);
    expect(board.list.close).toHaveBeenCalled();
    board.list.up = false;
    board.how.up = true;
    expect(board.back()).toBe(true);
    expect(board.how.close).toHaveBeenCalled();
  });

  // R-0980
  it("offers join… and split… to Patrick before the vote opens, and to nobody once it is open", () => {
    const before = ballot([split2(97)], true).screen.bar.innerHTML;
    expect(before).toContain('id="bl-join"');
    expect(before).toContain('id="bl-split"');
    const open = ballot([split2(97)], false).screen.bar.innerHTML;
    expect(open).not.toContain("bl-join");
    expect(open).not.toContain("bl-split");
  });

  // R-0980, R-0254
  it("draws a coder no mark of how sure the model was, no reason, no unsure figure and no unsure or agreed filter", () => {
    const told = split2(98, { pairing_confidence: Confidence.Unsure } as Partial<BallotItem>);
    const { board, screen, opened } = ballot([told, agreed(99)], false);
    expect(screen.caption.innerHTML).not.toContain("unsure");
    expect(board.chip.innerHTML).toBe("");
    board.showList("all");
    expect(opened[0].filters.map(([key]) => key)).toEqual(["all", "open"]);
    expect(opened[0].rows.map((row) => [row.id, row.chip])).toEqual([[98, ""]]);
    expect(ballot([told], true).board.chip.innerHTML).toContain('class="bl-why"');
  });

  // R-0972, R-0980
  it("marks unsure with one mark wherever it shows: the item's chip, the figure under the title and the list's filter", () => {
    const told = split2(88, { pairing_confidence: Confidence.Unsure } as Partial<BallotItem>);
    const { board, screen, opened } = ballot([told], true);
    expect(board.chip.innerHTML).toContain('<span class="tok mark c-unsure">unsure</span>');
    expect(screen.caption.innerHTML).toContain('class="tok bl-fig mark c-unsure" type="button" data-list="unsure">1 unsure');
    board.showList("all");
    expect(opened[0].rows[0].chip).toBe('<span class="tok mark c-unsure">unsure</span>');
  });

  // R-0970, R-0980
  it("lists every entry of the pairing for split…, and takes out only the one tapped, then reads the ballot again", async () => {
    const mother = (coding: number, id: number, name: string): Opinion =>
      ({ coding_id: coding, item_id: id, box: String.fromCharCode(64 + coding), same: String(id), item: { id, name, gender: "female", parents: null } }) as Opinion;
    const her = {
      ...pairing(50, [mother(1, 2, "Julia's mother"), mother(1, 3, "Anthony's mother"), mother(2, 2, "Jim's first wife")]),
      item_kind: ItemKind.Person,
    };
    const { board, shown } = ballot([her], true);
    board.onTap(tapOn("#bl-split"));
    expect(shown[0].match(/data-split=/g)).toHaveLength(3);
    expect(shown[0].match(/<div class="pv-label"><span class="pv-letter">[A-Z]/g)).toHaveLength(2);
    expect(shown[0]).not.toMatch(/opinion \d/);
    expect(shown[0]).toContain('data-split="2:2"');
    expect(tap).toHaveBeenCalledWith(Feature.PairingSplitList);
    await board.split(["1:3"]);
    expect(api.split).toHaveBeenCalledWith(7, [{ coding_id: 1, item_id: 3 }]);
    expect(api.items).toHaveBeenCalledWith(7);
    expect(api.votes).toHaveBeenCalledWith(7);
  });

  // R-0980
  it("shows the sentence the fixed check refused the opening of the vote with, at the top of the list", async () => {
    const said = "Pairing 12 holds an entry that is also in pairing 14";
    vi.mocked(api.openVote).mockRejectedValueOnce(new api.Failed(400, "PATCH /cuts/7", said));
    const { board, opened } = ballot([split2(52)], true);
    await board.openVote();
    expect(opened.at(-1)!.note).toBe(said);
    expect(board.review).toBe(true);
  });

  // R-0994
  it("goes back to Next meeting once the vote is opening, and stays on the ballot with the sentence when refused", async () => {
    const said = "the vote is opening";
    vi.mocked(api.openVote).mockRejectedValueOnce(new api.Failed(409, "PATCH /cuts/7", said));
    const { board, opened } = ballot([split2(52)], true);
    await board.openVote();
    expect(opened.at(-1)!.note).toBe(said);
    expect(board.handlers.onOpening).not.toHaveBeenCalled();
    vi.mocked(api.openVote).mockResolvedValueOnce({} as never);
    await board.openVote();
    expect(board.handlers.onOpening).toHaveBeenCalledOnce();
  });

  const asAdmin = async (run: () => unknown) => {
    window.BOOTSTRAP.user!.admin = true;
    try {
      await run();
    } finally {
      window.BOOTSTRAP.user!.admin = false;
    }
  };
  const lit = (html: string) => html.includes('pv on" data-opinion=');

  // R-0987
  it("pins close the vote in open the vote's place for the admin once the vote is open, and never for a coder", async () => {
    const coder = ballot([split2(53)], false);
    coder.board.showList("all");
    expect(coder.opened[0].foot).toBe("");
    await asAdmin(() => {
      const before = ballot([split2(53)], true);
      before.board.showList("all");
      const open = ballot([split2(53)], false);
      open.board.showList("all");
      expect(open.opened[0].foot).toBe(before.opened[0].foot.replace("open the vote", "close the vote"));
      expect(open.opened[0].foot).toContain(">close the vote to the coders</button>");
      expect(open.opened[0].filters.map(([key]) => key)).toEqual(["all", "open"]);
    });
  });

  // R-0987
  it("closes the vote and brings back Patrick's checking, with his own votes still lit", async () => {
    await asAdmin(async () => {
      const { board, screen } = ballot([split2(54)], false, [voted(54)]);
      vi.mocked(api.cut).mockResolvedValueOnce({ session: "Ann, 3 March", ratified_at: null, vote_opened_at: null } as never);
      vi.mocked(api.items).mockResolvedValueOnce([split2(54)]);
      vi.mocked(api.votes).mockResolvedValueOnce([voted(54)]);
      board.showList("all");
      await board.closeVote();
      expect(api.closeVote).toHaveBeenCalledWith(7);
      expect(toast).toHaveBeenCalledWith("The vote is closed");
      expect(board.review).toBe(true);
      expect(screen.bar.innerHTML).toContain('id="bl-join"');
      expect(lit(screen.body.innerHTML)).toBe(true);
    });
  });

  // R-0987
  it("tells a coder who opens the ballot while the vote is closed that it is not open, and nothing else", async () => {
    const { board, screen } = ballot([], false);
    const titled: string[] = [];
    board.handlers.onTitle = (title: string) => titled.push(title);
    vi.mocked(api.cut).mockResolvedValueOnce({ session: "Ann, 3 March", ratified_at: null, vote_opened_at: null } as never);
    await board.open(7);
    expect(screen.body.innerHTML).toBe('<div class="none">The vote is not open.</div>');
    expect(screen.caption.innerHTML).toBe("");
    expect(screen.bar.innerHTML).toBe("");
    expect(board.review).toBe(false);
    expect(titled).toEqual(["Ballot"]);
  });

  // R-0987
  it("keeps the sentence a refused closing gave at the top of the list", async () => {
    const said = "The meeting has decided an item, so the vote stays open";
    vi.mocked(api.closeVote).mockRejectedValueOnce(new api.Failed(400, "PATCH /cuts/7", said));
    await asAdmin(async () => {
      const { board, opened } = ballot([split2(55)], false);
      await board.closeVote();
      expect(opened.at(-1)!.note).toBe(said);
      expect(board.review).toBe(false);
    });
  });

  // R-0987
  it("shows a coder why a vote closed since the ballot was read was refused, and leaves the box unlit", async () => {
    vi.mocked(api.castVote).mockRejectedValueOnce(new api.Failed(400, "PUT /items/56/vote", "The vote is not open."));
    const { board, screen, opened } = ballot([split2(56)], false);
    await board.vote(VoteChoice.Opinion, { coding_id: 1 });
    expect(opened.at(-1)!.note).toBe("The vote is not open.");
    expect(board.mine.has(56)).toBe(false);
    expect(lit(screen.body.innerHTML)).toBe(false);
  });

  // R-0980, R-0974
  it("shows why a join, a split or a vote's reason was refused at the top of the list", async () => {
    const { board, opened } = ballot([split2(57), split2(58)], true, [voted(57)]);
    const refusal = (said: string) => new api.Failed(400, "", said);
    vi.mocked(api.join).mockRejectedValueOnce(refusal("a pairing holds one kind of item"));
    await board.join(58, Section.All);
    expect(opened.at(-1)!.note).toBe("a pairing holds one kind of item");
    vi.mocked(api.split).mockRejectedValueOnce(refusal("that version is not on this ballot"));
    await board.split(["1:570"]);
    expect(opened.at(-1)!.note).toBe("that version is not on this ballot");
    vi.mocked(api.castVote).mockRejectedValueOnce(refusal("The vote is not open."));
    await board.say("clearer");
    expect(opened.at(-1)!.note).toBe("The vote is not open.");
    expect(opened).toHaveLength(3);
  });

  // R-0980
  it("offers no split when the pairing holds one entry to list", () => {
    const one = split2(51, { not_coded: 1, opinions: [opinion(1, 510, moved)] } as Partial<BallotItem>);
    expect(ballot([one], true).screen.bar.innerHTML).toContain('id="bl-split" type="button" disabled>');
  });
});

const told = (coding: number, id: number, said: number, event: Record<string, unknown>, number = said): Opinion =>
  ({
    coding_id: coding,
    item_id: id,
    person_name: "Ann",
    box: String.fromCharCode(64 + coding),
    same: String(id),
    item: { kind: "shift", person: 1, ...event },
    line: { statement_id: said, who: "Ann", text: "", number },
  }) as unknown as Opinion;

const paired = (id: number, opinions: Opinion[], kind = ItemKind.Event) =>
  toPairing({ id, item_kind: kind, status: ItemStatus.Disputed, opinions } as unknown as BallotItem, new Map());

describe("the join list on the ballot", () => {
  const here = paired(1, [told(1, 1, 20, { dateTime: "1995-01-01", title: "Moved away" })]);
  const before = paired(2, [told(1, 2, 17, { dateTime: "2010-01-01", title: "Quit school" })]);
  const after = paired(3, [told(2, 3, 23, { title: "Fights at home" })]);
  const far = paired(4, [
    told(1, 4, 40, { dateTime: "2005-06-01", title: "Started drinking" }),
    told(2, 5, 41, { dateTime: "1990-01-01", title: "Drank", description: "a lot at the lake" }),
  ]);
  const early = paired(5, [told(1, 6, 2, { dateTime: "1980-01-01", title: "Born" })]);
  const undated = paired(6, [told(1, 7, 60, { dateTime: "1900-01-01", title: "Sick" })]);
  const person = paired(7, [{ coding_id: 1, item_id: 9, box: "A", same: "9", item: { id: 9, name: "Ann" } } as Opinion], ItemKind.Person);
  const all = [far, undated, here, after, early, person, before];

  // R-0974
  it("lists first the pairings within three lines of this one's passage in the conversation's order, then the rest by earliest year, the undated last, each once", () => {
    const list = joinList(here, all);
    const ids = (section: Section) => list[section].map((one) => one.item.id);
    expect(ids(Section.Near)).toEqual([2, 3]);
    expect(ids(Section.All)).toEqual([5, 4]);
    expect(ids(Section.Undated)).toEqual([6]);
    const listed = Object.values(list).flat().map((one) => one.item.id);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).not.toContain(1);
    expect(listed).not.toContain(7);
  });

  // R-0974
  it("measures the same part of the conversation in the cut's lines, not its statement numbers, which skip", () => {
    const sleep = paired(11, [told(1, 11, 6, { title: "Sleep problems began" }, 1)]);
    const ski = paired(12, [told(1, 12, 12, { title: "Up before ski races" }, 4)]);
    const later = paired(13, [told(1, 13, 14, { title: "Fights at home" }, 9)]);
    const list = joinList(ski, [sleep, ski, later]);
    expect(list[Section.Near].map((one) => one.item.id)).toEqual([11]);
    expect(list[Section.Undated].map((one) => one.item.id)).toEqual([13]);
  });

  // R-0974
  it("gives the year a pairing's boxes give, or the range when they give different years, and nothing for a stand-in", () => {
    expect(yearText(here)).toBe("1995");
    expect(yearText(far)).toBe("1990–2005");
    expect(yearText(undated)).toBe("");
  });

  // R-0974
  it("finds a pairing by the words of any of its boxes, the people named and a year", () => {
    const found = findable(far);
    expect(matches(found, "lake")).toBe(true);
    expect(matches(found, "ann 1990")).toBe(true);
    expect(matches(found, "STARTED drink")).toBe(true);
    expect(matches(found, "school")).toBe(false);
    expect(matches(findable(person), "ann")).toBe(true);
  });
});
