import { describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { pairOpinions, quote, toPairing, whoOf, type ListFill } from "../src/ballot";
import { Meeting, choiceOf, markOf, seated, type Side } from "../src/meeting";
import {
  Decision,
  ItemKind,
  ItemStatus,
  type BallotItem,
  VoteChoice,
} from "../src/types";

const item = (id: number, status: ItemStatus, kept?: number): BallotItem => ({
  id,
  cut_id: 1,
  item_kind: ItemKind.Event,
  item_id: null,
  status,
  opinions: [],
  coders: 3,
  not_coded: 0,
  people: [],
  line: null,
  lines: 4,
  kept_coding_id: kept ?? null,
});

const side = (label: string, coding: number): Side => ({
  label,
  names: ["ballot1"],
  votes: [],
  coding,
  entries: [],
  codings: [coding],
});

describe("seated", () => {
  // R-0341
  it("keeps an item where it sat when the room decides on it", () => {
    const first = [
      item(7, ItemStatus.Disputed),
      item(9, ItemStatus.Disputed),
      item(4, ItemStatus.Agreed),
    ];
    const order = seated([], first);
    expect(order).toEqual([7, 9, 4]);
    // 9 is decided, so the sort would now put it after 7 and beside 4.
    const after = [item(7, ItemStatus.Disputed), item(4, ItemStatus.Agreed), item(9, ItemStatus.Decided)];
    expect(seated(order, after)).toEqual([7, 9, 4]);
    expect(seated(order, after).indexOf(9)).toBe(order.indexOf(9));
  });

  // R-0341
  it("seats what the list has newly gained at the end and drops what it lost", () => {
    const order = seated([7, 9], [item(9, ItemStatus.Disputed), item(11, ItemStatus.Disputed)]);
    expect(order).toEqual([9, 11]);
  });
});

describe("markOf", () => {
  // R-0257
  it("says the words of the version the room kept", () => {
    const sides = [side("moved to Arizona", 2), side("moved in 1969", 3)];
    expect(markOf(item(7, ItemStatus.Decided, 3), sides)).toBe("moved in 1969");
  });

  // R-0257
  it("says unresolved when the room left it so, and agreed when the vote settled it", () => {
    expect(markOf(item(7, ItemStatus.Unresolved), [])).toBe("unresolved");
    expect(markOf(item(7, ItemStatus.Agreed), [side("as written", 2)])).toBe("agreed");
  });
});

describe("choiceOf", () => {
  // R-0339, R-0317
  it("lights the choice the reopened card was decided with", () => {
    expect(choiceOf(item(7, ItemStatus.Decided))).toBe(Decision.Keep);
    expect(choiceOf(item(7, ItemStatus.Unresolved))).toBe(Decision.Unresolved);
    expect(choiceOf(item(7, ItemStatus.Disputed))).toBe(null);
  });
});

describe("a quoted line in the meeting", () => {
  // R-0072, R-0270
  it("draws a chip the client sent back as one, never as brackets", () => {
    const line = { statement_id: 9, who: "Client", text: "It was [[event:7|Dad left]] that year.", number: 1 };
    const html = quote(line);
    expect(html).not.toContain("[[");
    expect(html).toContain(">Dad left</button> that year.&rdquo;");
    expect(html).not.toContain("open in transcript");
  });
});

vi.mock("../src/api", async (real) => ({
  ...(await real<typeof import("../src/api")>()),
  decide: vi.fn(),
  ratify: vi.fn(),
}));
vi.mock("../src/track", async (real) => ({
  ...(await real<typeof import("../src/track")>()),
  tap: vi.fn(),
}));

const told = (id: number, status: ItemStatus, readings: string[], year: number): BallotItem =>
  ({
    ...item(id, status),
    coders: readings.length,
    opinions: readings.map((description, at) => ({
      coding_id: id * 10 + at,
      item_id: id * 10 + at,
      coder: `coder${at}`,
      box: status === ItemStatus.Agreed ? "A" : "ABC"[at],
      same: `${status === ItemStatus.Agreed ? 0 : at}`,
      item: { kind: "shift", title: description, description, dateTime: `${year}-05-01`, anxiety: at ? "down" : "up" },
    })),
  }) as unknown as BallotItem;

vi.stubGlobal("window", { BOOTSTRAP: { user: { coder: true } } });

/** The meeting on stand-ins for the elements it writes into. */
function room(items: BallotItem[]) {
  const opened: ListFill[] = [];
  const el = () => ({ innerHTML: "", style: {}, hidden: false, querySelector: () => null, closest: () => null });
  const meeting = Object.assign(Object.create(Meeting.prototype), {
    stats: el(),
    view: el(),
    key: el(),
    sorter: el(),
    body: el(),
    bar: el(),
    handlers: { onTitle() {}, onRatified() {} },
    cut: { id: 7, session: "Ann, 3 March" },
    items,
    tallies: new Map(),
    records: new Map(),
    who: whoOf(items),
    numbers: new Map(),
    order: [],
    settled: 0,
    at: null,
    refused: null,
    sort: "divergence",
    list: { open: (fill: ListFill) => opened.push(fill), up: false, close() {} },
  });
  meeting.number(items);
  meeting.render();
  return { meeting, opened };
}

const items = () => [
  told(1, ItemStatus.Disputed, ["moved", "left"], 1990),
  told(2, ItemStatus.Agreed, ["died", "died"], 1980),
  told(3, ItemStatus.Disputed, ["came back", "returned", "visited"], 2000),
];

describe("the meeting's list", () => {
  // R-0981
  it("replaces the strip of dots with the figures that open the numbered list", () => {
    const { meeting } = room(items());
    expect(meeting.view.innerHTML).toBe("");
    expect(meeting.sorter.innerHTML).toBe("");
    expect(meeting.key.innerHTML).toContain('data-list="all">item 2 ▾</button>');
    expect(meeting.key.innerHTML).toContain('data-list="open">2 need a choice</button>');
  });

  // R-0981
  it("numbers every item once for the whole meeting, whatever order the list and the page are in", () => {
    const { meeting, opened } = room(items());
    meeting.showList("all");
    meeting.sort = "time";
    meeting.order = [];
    meeting.render();
    meeting.showList("all");
    const numbers = (fill: ListFill) => new Map(fill.rows.map((row) => [row.id, row.number]));
    expect(opened[0].rows.map((row) => row.id)).not.toEqual(opened[1].rows.map((row) => row.id));
    expect(numbers(opened[0])).toEqual(numbers(opened[1]));
    expect(numbers(opened[0])).toEqual(new Map([[1, 1], [3, 2], [2, 3]]));
  });

  // R-0986
  it("keeps the sentence a refused keep came back with on the item's card until the next action on it", async () => {
    const refusal = "Keep the couple the parents are in first";
    vi.mocked(api.decide).mockRejectedValueOnce(new api.Failed(400, "PATCH /items/1", refusal));
    const { meeting } = room(items());
    expect(await meeting.decide(meeting.items[0], Decision.Keep, { coding_id: 10 })).toBe(false);
    expect(meeting.body.innerHTML).toContain(refusal);
    await meeting.onTap({
      target: {
        closest: (asked: string) =>
          asked === "[data-item]" ? { dataset: { item: "1" }, classList: { contains: () => false } } : asked === ".cardx" ? {} : null,
      },
    });
    expect(meeting.body.innerHTML).not.toContain(refusal);
  });

  // R-0981
  it("keeps an item's ballot number once the room has kept a version of it, even when the meeting opens after the keep", () => {
    const kept = { ...told(1, ItemStatus.Decided, ["moved", "left"], 1990), kept_coding_id: 11 };
    const { meeting, opened } = room([kept, ...items().slice(1)]);
    meeting.showList("all");
    expect(new Map(opened[0].rows.map((row) => [row.id, row.number]))).toEqual(new Map([[1, 1], [3, 2], [2, 3]]));
    meeting.go(1);
    expect(meeting.key.innerHTML).toContain('data-list="all">item 1 ▾</button>');
  });

  // R-0986
  it("names a kept item by the version the room kept, not the first coder's", () => {
    const kept = { ...told(1, ItemStatus.Decided, ["moved", "left"], 1990), kept_coding_id: 11 };
    const { meeting, opened } = room([kept, ...items().slice(1)]);
    expect(meeting.body.innerHTML).toContain("May 1, 1990 · left</span>");
    expect(meeting.body.innerHTML).not.toContain("May 1, 1990 · moved</span>");
    meeting.showList("all");
    expect(opened[0].rows.find((row) => row.id === 1)!.title).toBe("left");
  });

  // R-0986
  it("names a kept item's list row in the kept coder's own words when another coder wrote the same version", () => {
    const same = told(4, ItemStatus.Decided, ["Blowout with friend", "Conflict with friend"], 1998);
    for (const one of same.opinions) Object.assign(one, { box: "A", same: "0", item: { ...one.item, anxiety: "up" } });
    const kept = { ...same, kept_coding_id: 41 };
    expect(pairOpinions(toPairing(kept, new Map()))).toHaveLength(1);
    const { meeting, opened } = room([kept, ...items()]);
    meeting.showList("all");
    expect(opened[0].rows.find((row) => row.id === 4)!.title).toBe("Conflict with friend");
  });

  // R-0986
  it("keeps the sentence a refused ratification came back with where the ratify control is, until the next action", async () => {
    const refusal = "Cass on the kept event was left unresolved";
    vi.mocked(api.ratify).mockRejectedValueOnce(new api.Failed(400, "PATCH /cuts/7", refusal));
    const { meeting } = room(items());
    const button = { disabled: false, textContent: "", classList: { add() {} } };
    const at = { target: { closest: (asked: string) => (asked === ".mt-ratify" ? button : null) } };
    await meeting.onBar(at);
    expect(meeting.bar.innerHTML).toContain(refusal);
    meeting.render();
    expect(meeting.bar.innerHTML).toContain(refusal);
    await meeting.onTap({ target: { closest: (asked: string) => (asked === "[data-item]" ? { dataset: { item: "1" }, classList: { contains: () => true } } : null) } });
    expect(meeting.bar.innerHTML).not.toContain(refusal);
  });
});

describe("an item every voter picked the same option on", () => {
  const picked = () => {
    const { meeting, opened } = room(items());
    meeting.tallies = new Map([
      [1, { review_item_id: 1, picked_coding_id: 11, votes: [] }],
      [3, { review_item_id: 3, picked_coding_id: null, votes: [] }],
    ]);
    meeting.order = [];
    meeting.render();
    return { meeting, opened };
  };

  // R-1021
  it("needs no choice and is listed among the agreed, named by that option, under its ballot number", () => {
    const { meeting, opened } = picked();
    expect(meeting.key.innerHTML).toContain('data-list="open">1 need a choice</button>');
    expect(meeting.bar.innerHTML).toContain("1 item still need");
    const [, below] = meeting.body.innerHTML.split("Everyone agreed");
    expect(below).toContain(
      '<div class="collapsed" data-item="1"><span>May 1, 1990 · left</span><span class="mark">agreed</span>',
    );
    meeting.showList("all");
    const listed = opened[0].rows.find((row) => row.id === 1)!;
    expect(listed).toMatchObject({ number: 1, title: "left", in: [""], end: "" });
    expect(listed.chip).toContain("agreed");
  });

  // R-1021
  it("still opens with every option, change… and mark unresolved, and the room can keep another option", async () => {
    const { meeting } = picked();
    meeting.go(1);
    const card = meeting.row(meeting.items[0], true);
    expect(meeting.body.innerHTML).toContain(card);
    expect([...card.matchAll(/data-(?:coding|choice)="(\w+)"/g)].map((one) => one[1])).toEqual([
      "10", "11", "change", "unresolved",
    ]);
    vi.mocked(api.decide).mockClear();
    vi.mocked(api.decide).mockRejectedValueOnce(new api.Failed(400, "PATCH /items/1", "no"));
    const parts: Record<string, unknown> = {
      "[data-item]": { dataset: { item: "1" }, classList: { contains: () => false } },
      ".side.tap": { dataset: { coding: "10" } },
    };
    await meeting.onTap({ target: { closest: (asked: string) => parts[asked] ?? null } });
    expect(api.decide).toHaveBeenCalledWith(1, Decision.Keep, { coding_id: 10 });
  });

  // R-1021, R-0981
  it("keeps its ballot number after ratify wrote it in as agreed", () => {
    const ratified = { ...told(1, ItemStatus.Disputed, ["moved", "left"], 1990), status: ItemStatus.Agreed, kept_coding_id: 11 };
    const { meeting, opened } = room([ratified, ...items().slice(1)]);
    meeting.showList("all");
    expect(new Map(opened[0].rows.map((row) => [row.id, row.number]))).toEqual(new Map([[1, 1], [3, 2], [2, 3]]));
    expect(meeting.body.innerHTML).toContain('left</span><span class="mark">agreed</span>');
  });
});

describe("who stands where at the meeting", () => {
  /** Two coders wrote item 5 two ways and a third left it out. */
  const argued = (): BallotItem => {
    const one = told(5, ItemStatus.Disputed, ["moved", "left"], 1990);
    one.opinions.forEach((opinion, at) => (opinion.user_id = at + 1));
    return { ...one, coders: 3, not_coded: 1 };
  };
  const vote = (user: number, name: string, choice: VoteChoice, coding?: number, reason: string | null = null) => ({
    user_id: user,
    name,
    choice,
    value: coding === undefined ? null : { coding_id: coding },
    reason,
  });
  const sideOf = (html: string, label: string) =>
    html.match(new RegExp(`<span class="slab">${label}</span><span class="swho">([^<]*)</span>`))?.[1] ?? null;

  // R-1006
  it("keeps change… on every item's card at the meeting", () => {
    const { meeting } = room([argued()]);
    expect(meeting.row(meeting.items[0])).toContain(`data-choice="${Decision.Change}">change…</button>`);
  });

  // R-0252
  it("names a coder who voted drop on the left-out side and on no other", () => {
    const { meeting } = room([argued()]);
    meeting.tallies = new Map([[5, { review_item_id: 5, votes: [vote(1, "coder0", VoteChoice.Drop)] }]]);
    const html: string = meeting.row(meeting.items[0]);
    expect(sideOf(html, "left this event out")).toBe("coder0 + 1");
    expect(html.match(/coder0/g)).toHaveLength(1);
  });

  // R-0252
  it("puts a coder who left the item out but voted for an opinion on that opinion's side only", () => {
    const { meeting } = room([argued()]);
    meeting.tallies = new Map([[5, { review_item_id: 5, votes: [vote(3, "coder2", VoteChoice.Opinion, 51)] }]]);
    const html: string = meeting.row(meeting.items[0]);
    expect(sideOf(html, "left this event out")).toBeNull();
    expect(html.match(/coder2/g)).toHaveLength(1);
    expect(html).toMatch(/coder1, coder2<\/span>/);
  });

  /** Each row of a card, by what it is labelled with. */
  const rows = (html: string) =>
    new Map(html.split(/<div class="side[ "]/).slice(1).map((row) => [row.match(/class="slab">([^<]*)/)![1], row]));
  const why = (name: string, reason: string) =>
    `<div class="swhy"><span class="swho">${name}</span><span>${reason}</span></div>`;

  // R-1019
  it("shows a voter's reason under the option they chose, their name once, and no row for a voter without one", () => {
    const { meeting } = room([argued()]);
    meeting.tallies = new Map([[5, { review_item_id: 5, votes: [
      vote(1, "coder0", VoteChoice.Opinion, 51, "He says <he> left"),
      vote(2, "coder1", VoteChoice.Opinion, 51),
    ] }]]);
    const html: string = meeting.row(meeting.items[0]);
    const left = [...rows(html)].find(([label]) => label.includes("left") && !label.includes("this"))![1];
    expect(left).toContain(`<span class="swho">coder1</span>${why("coder0", "He says &lt;he&gt; left")}`);
    expect(html.match(/swhy/g)).toHaveLength(1);
    expect(html.match(/coder0/g)).toHaveLength(1);
  });

  // R-1019
  it("shows a drop voter's reason under the left-out line", () => {
    const { meeting } = room([argued()]);
    meeting.tallies = new Map([[5, { review_item_id: 5, votes: [vote(1, "coder0", VoteChoice.Drop, undefined, "Not an event")] }]]);
    const html: string = meeting.row(meeting.items[0]);
    expect(rows(html).get("left this event out")).toContain(`<span class="swho"> + 1</span>${why("coder0", "Not an event")}`);
    expect(html.match(/coder0/g)).toHaveLength(1);
  });

  // R-0252, R-0970
  it("stands a vote under one option when the coder it is for wrote two entries in the item", () => {
    const one = argued();
    one.opinions.push({ ...one.opinions[1], item_id: 99, item: { ...one.opinions[1].item, title: "stayed away", description: "stayed away" } });
    const { meeting } = room([one]);
    const tapped = pairOpinions(toPairing({ ...one, opinions: one.opinions.map((entry) => ({ ...entry, box: `${entry.coding_id}`, same: `${entry.item_id}` })) }, new Map()));
    expect(tapped).toHaveLength(2);
    meeting.tallies = new Map([[5, { review_item_id: 5, votes: [vote(3, "coder2", VoteChoice.Opinion, 51)] }]]);
    const html: string = meeting.row(meeting.items[0]);
    expect(html.match(/data-coding=/g)).toHaveLength(2);
    expect(html.match(/coder2/g)).toHaveLength(1);
    expect(html.match(/coder1/g)).toHaveLength(1);
    expect(html).toMatch(/left[^<]*\n[^<]*stayed away/);
  });

  /** Item 6: coders 1 and 2 wrote one ballot option, B, in their own words;
   * coder 3 wrote option A; a fourth left it out. */
  const merged = (kept?: number): BallotItem => {
    const one = told(6, kept ? ItemStatus.Decided : ItemStatus.Disputed, ["blew up", "argued", "left"], 1990);
    one.opinions.forEach((opinion, at) =>
      Object.assign(opinion, {
        user_id: at + 1,
        box: at < 2 ? "B" : "A",
        same: at < 2 ? "b" : "a",
        item: { ...opinion.item, anxiety: at < 2 ? "up" : "down" },
      }),
    );
    return { ...one, coders: 4, not_coded: 1, kept_coding_id: kept ?? null };
  };
  const codingsOf = (html: string) => [...html.matchAll(/data-coding="(\d+)"/g)].map((one) => Number(one[1]));

  // R-1020, R-0970, R-1019
  it("lists the ballot's options in the ballot's order, each once in its first coder's words, with every voter and reason of it", () => {
    const { meeting } = room([merged()]);
    meeting.tallies = new Map([[6, { review_item_id: 6, votes: [
      vote(2, "coder1", VoteChoice.Opinion, 60, "It was loud"),
      vote(4, "coder3", VoteChoice.Opinion, 61, "Both shouted"),
    ] }]]);
    const html: string = meeting.row(meeting.items[0]);
    const ballot = pairOpinions(toPairing(meeting.items[0], new Map(), meeting.who));
    expect(codingsOf(html)).toEqual(ballot.map((one) => one.codings[0]));
    expect(codingsOf(html)).toEqual([62, 60]);
    expect(html).not.toContain("argued");
    const [, option] = [...rows(html)].find(([label]) => label.includes("blew up"))!;
    expect(option).toContain(
      `<span class="swho">coder0</span>${why("coder1", "It was loud")}${why("coder3", "Both shouted")}`,
    );
  });

  // R-1020, R-0252
  it("leaves off an option nobody stands behind any more", () => {
    const { meeting } = room([merged()]);
    meeting.tallies = new Map([[6, { review_item_id: 6, votes: [
      vote(3, "coder2", VoteChoice.Opinion, 60),
      vote(4, "coder3", VoteChoice.Opinion, 60),
    ] }]]);
    const html: string = meeting.row(meeting.items[0]);
    expect(codingsOf(html)).toEqual([60]);
    expect(html.match(/coder[23]/g)).toHaveLength(2);
  });

  // R-1020, R-0339
  it("shows an option as kept when another of its versions was the one kept, and a tap on it decides nothing", async () => {
    const { meeting } = room([merged(61)]);
    const html: string = meeting.row(meeting.items[0]);
    expect(html).toContain('<div class="side tap on" data-coding="60">');
    expect(html.match(/side tap on/g)).toHaveLength(1);
    expect(meeting.agreed(meeting.items[0])).toMatch(/class="mark">[^<]*blew up/);
    vi.mocked(api.decide).mockClear();
    const parts: Record<string, unknown> = {
      "[data-item]": { dataset: { item: "6" }, classList: { contains: () => false } },
      ".side.tap": { dataset: { coding: "60" } },
    };
    await meeting.onTap({ target: { closest: (asked: string) => parts[asked] ?? null } });
    expect(api.decide).not.toHaveBeenCalled();
  });
});
