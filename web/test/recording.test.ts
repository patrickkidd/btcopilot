import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { saveSpeakers, SuggestedWho, type Suggested } from "../src/api";
import {
  dayOf,
  titleField,
  drafted,
  guessed,
  namedFor,
  pickList,
  Recording,
  respoken,
  shown,
  speakerBlock,
  spokenDraft,
  standing,
  stands,
  suggestable,
  nameless,
  nameFirst,
  formTitle,
  given,
  heldFor,
  noName,
  offeredNames,
  unnamed,
  untick,
  type Draft,
  Who,
  type Choice,
} from "../src/recording";
import { Sheet } from "../src/sheet";
import { SpeakerType } from "../src/spoken";
import type { Person } from "../src/types";
import { turn } from "./turn";

const ruth = { id: 5, name: "Ruth", last_name: "Bell" } as Person;
const lena = { id: 6, name: "Lena", last_name: "Ortiz" } as Person;
const pair: Suggested[] = [
  { label: "A", said: "How did the winter go", suggestion: { who: SuggestedWho.Clinician, person_id: null, name: null, because: "How did the winter go", said_by: "A", stand_in: false } },
  { label: "B", said: "Long.", suggestion: { who: SuggestedWho.Person, person_id: 5, name: null, because: "Thank you, Ruth", said_by: "A", stand_in: false } },
];
const heard = [
  { speaker: "A", text: "How did the winter go for the two of you" },
  { speaker: "B", text: "Long. The furnace went out twice." },
  { speaker: "A", text: "And your mother" },
  { speaker: "B", text: "She stayed with us." },
];
const blockOf = (label: string, chosen: [string, Choice][], suggested: string[] = []) => {
  const draft = { chosen: new Map(chosen), suggested: new Set(suggested), title: "", date: "", unnamed: null, heard: [] };
  return speakerBlock(pair.find((one) => one.label === label)!, draft, heard, [ruth, lena], null);
};
const words = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

// R-1010
it("dates a recording by the person's own calendar day, not the day in UTC", () => {
  const zone = process.env.TZ;
  process.env.TZ = "America/Anchorage";
  // 15:31 on 21 November in Alaska is already 22 November in UTC
  expect(dayOf(new File(["a"], "x.m4a", { lastModified: Date.UTC(2026, 10, 22, 0, 31) }))).toBe("2026-11-21");
  process.env.TZ = zone;
});

// R-1008
it("calls the diagram's own person You while the server's placeholder name stands", () => {
  const own = { id: 1, name: "User", last_name: null } as Person;
  expect(shown({ who: Who.Person, id: 1 }, [own], 1)).toBe("You");
  expect(shown({ who: Who.Person, id: 1 }, [{ ...own, name: "Maya", last_name: "Chen" }], 1)).toBe("Maya Chen");
  expect(shown({ who: Who.Person, id: 1 }, [own], 2)).toBe("Someone");
});

// R-1008
it("tells the server each speaker's person, a new person by the id made for them on Save", () => {
  const chosen = new Map<string, Choice>([
    ["A", { who: Who.Person, id: 5 }],
    ["B", { who: Who.New, name: "Gerald", last: "Whitlock" }],
  ]);
  expect(namedFor(chosen, new Map([["B", 91]]))).toEqual({ A: { person_id: 5 }, B: { person_id: 91 } });
});

// R-1008
it("fills each speaker with the app's suggestion, a person in the diagram or the clinician", () => {
  expect(guessed({ who: SuggestedWho.Person, person_id: 5, name: null, because: "Corinne, you were too little", said_by: "B", stand_in: false })).toEqual({ who: Who.Person, id: 5 });
  expect(guessed({ who: SuggestedWho.Clinician, person_id: null, name: null, because: "Thank you both for coming in", said_by: "A", stand_in: false })).toEqual({ who: Who.Clinician, name: "" });
});

// R-1009
it("takes a recording with no clinician in it, or any mix of speakers, a clinician under a typed name or none", () => {
  const none = new Map<string, Choice>([
    ["A", { who: Who.Person, id: 5 }],
    ["B", { who: Who.New, name: "Rosalie", last: "" }],
  ]);
  expect(namedFor(none, new Map([["B", 91]]))).toEqual({ A: { person_id: 5 }, B: { person_id: 91 } });
  const two = new Map<string, Choice>([
    ["A", { who: Who.Clinician, name: "" }],
    ["B", { who: Who.Clinician, name: " Dr. Lena Ortiz " }],
  ]);
  expect(namedFor(two, new Map())).toEqual({ A: { clinician: true }, B: { clinician: true, name: "Dr. Lena Ortiz" } });
});

// R-1010
it("dates a recording by the day its file was made", () => {
  expect(dayOf(new File(["a"], "x.m4a", { lastModified: Date.UTC(2026, 10, 2, 15) }))).toBe("2026-11-02");
});

// R-1022
it("no longer names or suggests a person who has left the diagram since the recording was kept", () => {
  const person = (id: number) => ({ id, name: "Gerald", last_name: null }) as Person;
  const voices: Suggested[] = [
    { label: "A", said: "Thank you both", suggestion: { who: SuggestedWho.Clinician, person_id: null, name: null, because: "Thank you both", said_by: "A", stand_in: false } },
    { label: "B", said: "Galway.", suggestion: { who: SuggestedWho.Person, person_id: 5, name: null, because: "Thank you, Gerald", said_by: "A", stand_in: false } },
  ];
  const draft = drafted(new File(["a"], "Talk.m4a", { lastModified: Date.UTC(2026, 10, 2, 15) }), voices);
  draft.chosen.set("C", { who: Who.New, name: "Rosalie", last: "" });
  expect(standing(draft, [person(5)])).toEqual(draft);
  const left = standing(draft, [person(6)]);
  expect([...left.chosen.keys()]).toEqual(["A", "C"]);
  expect([...left.suggested]).toEqual(["A"]);
  expect([left.title, left.date]).toEqual(["Talk", "2026-11-02"]);
  expect(suggestable(voices, [person(5)])).toEqual(voices);
  expect(suggestable(voices, [person(6)]).map((one) => one.suggestion)).toEqual([voices[0].suggestion, null]);
  const saved = { voices: { A: { clinician: true }, B: { person_id: 5 } }, title: "Talk", date: "2026-11-02" } as const;
  expect(stands(saved, [person(5)])).toBe(true);
  expect(stands(saved, [person(6)])).toBe(false);
});

// R-1026, R-1028
it("offers only the diagram's people to pick, with New person as a button at the foot, and no row that is not a person", () => {
  const html = pickList(pair[1], undefined, [lena, ruth], null);
  const rows = [...html.matchAll(/class="sn-row[^"]*"[^>]*>(.*?)<\/button>/g)].map((one) => words(one[1]));
  expect(rows).toEqual(["Ruth Bell suggested", "Lena Ortiz"]);
  expect(html).toContain('<div class="fs-foot"><button class="fs-new" type="button" data-act="new">+ New person</button></div>');
  expect(html).toContain('placeholder="Find or type a name"');
  expect(html).not.toMatch(/Clear this choice|Someone not in the diagram/);
});

// R-1026
it("clears a chosen speaker with the cross inside its field, and offers no cross before anyone is chosen", () => {
  expect(blockOf("B", [["B", { who: Who.Person, id: 5 }]])).toContain('<button class="rv-clear" type="button" aria-label="Clear Speaker B" data-unset="B"></button>');
  expect(blockOf("B", [])).not.toContain("rv-clear");
  expect(blockOf("B", [])).not.toContain("Clear this choice");
});

// R-1027, R-1033
it("previews a speaker's own statements in the chat's person bubble that opens the thread, with no quote beside the name", () => {
  const html = blockOf("B", [["B", { who: Who.Person, id: 5 }]], ["B"]);
  expect(html).toContain('<button class="bub user rv-hear" type="button" data-hear="B" aria-label="What Speaker B said">');
  expect(html).toContain('<span class="rv-words">Long. The furnace went out twice. She stayed with us.</span>');
  expect(html).not.toContain("How did the winter go");
  expect(html).not.toContain("Thank you, Ruth");
  expect(words(html)).not.toContain("What they said");
});

// R-1027, R-1033
it("cuts a long preview at a whole word before it is fitted to three lines", () => {
  const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
  const draft = { chosen: new Map<string, Choice>(), suggested: new Set<string>(), title: "", date: "", unnamed: null, heard: [] };
  const html = speakerBlock(pair[0], draft, [{ speaker: "A", text: long }], [], null);
  const shown = html.match(/<span class="rv-words">(.*?)<\/span>/)![1];
  expect(shown.endsWith("\u2026")).toBe(true);
  expect(long.startsWith(shown.slice(0, -1))).toBe(true);
  expect(long[shown.length - 1]).toBe(" ");
});

// R-1029
it("says who the clinician is with a tick box on the speaker's line, ticked for a clinician, suggested beside it", () => {
  const person = blockOf("A", [["A", { who: Who.Person, id: 6 }]]);
  expect(person).toContain('<label class="tick"><input type="checkbox" data-tick="A">');
  const clinician = blockOf("A", [["A", { who: Who.Clinician, name: "" }]], ["A"]);
  expect(clinician).toContain('<input type="checkbox" data-tick="A" checked>');
  expect(clinician).toContain('<span class="tick-t">Clinician<span class="rv-sugg">suggested</span></span>');
  expect(clinician).toContain('type="button" data-voice="A">The clinician</button>');
  expect(clinician).not.toContain("Clear Speaker A");
  expect(clinician.match(/suggested/g)).toHaveLength(1);
});

// R-1054
it("lists everyone for a clinician too, with keeping them as the clinician first and the button for their name at the foot", () => {
  const people = [{ id: 5, name: "Ruth", last_name: "Bell" }] as Person[];
  const list = (choice: Choice) => pickList(pair[0], choice, people, null);
  const html = list({ who: Who.Clinician, name: "Dr. Ana Ruiz" });
  expect(html).toMatch(/<div class="sn-grp rv-who"><button class="sn-row push cur" type="button" data-act="clinician">/);
  expect(words(html)).toMatch(/Keep as the clinician\s*Dr\. Ana Ruiz\s*Ruth Bell\s*The clinician's name\s*\+ New person/);
  expect(html).toContain(`<button class="fs-new" type="button" data-act="naming">The clinician's name</button>`);
  expect(words(list({ who: Who.Person, id: 5 }))).not.toMatch(/clinician/);
});

// R-1030
it("reopens a sent recording's speakers as the thread names them, lettered by who speaks first, and saves them by speaker row", async () => {
  const lines = [
    turn(41, "Dr. Lena Ortiz", SpeakerType.Expert, null, "How did the winter go"),
    turn(42, "Ruth Bell", SpeakerType.Subject, 5, "Long."),
    turn(41, "Dr. Lena Ortiz", SpeakerType.Expert, null, "And your mother"),
    turn(43, "The clinician", SpeakerType.Expert, null, "Thank you both."),
  ];
  const { voices, said, draft, ids } = spokenDraft(lines, "Winter", "2026-11-02");
  expect(voices.map((one) => one.label)).toEqual(["A", "B", "C"]);
  expect(said.map((one) => one.speaker)).toEqual(["A", "B", "A", "C"]);
  expect([...draft.chosen]).toEqual([
    ["A", { who: Who.Clinician, name: "Dr. Lena Ortiz" }],
    ["B", { who: Who.Person, id: 5 }],
    ["C", { who: Who.Clinician, name: "" }],
  ]);
  const speakers = respoken({ A: { person_id: 6 }, B: { person_id: 5 }, C: { clinician: true, name: "Dr. Ames" } }, ids);
  expect(speakers).toEqual([
    { id: 41, person_id: 6 },
    { id: 42, person_id: 5 },
    { id: 43, clinician: true, name: "Dr. Ames" },
  ]);
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const asked: [string, string, unknown][] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push([init.method!, url, JSON.parse(init.body as string)]);
    return new Response(JSON.stringify({ id: 9, statements: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  await saveSpeakers(9, speakers);
  expect(asked).toHaveLength(1);
  expect(asked[0][0]).toBe("PATCH");
  expect(asked[0][1]).toMatch(/\/sessions\/9$/);
  expect(asked[0][2]).toEqual({ speakers });
  vi.unstubAllGlobals();
});

// R-1010
it("takes no more than 255 characters in the title field", () => {
  expect(titleField("Talk")).toContain('type="text" maxlength="255" data-name="title"');
});

// R-1031
it("raises a sent recording's thread, and Who is each speaker, to 8px under the app's header row", () => {
  const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
  expect(theme).toContain(".fs-sheet.fl:has(.rc-thread), #recording-sheet { height: calc(100% - 8px); max-height: none; }");
});

// R-1029
it("takes suggested away when a suggested Clinician box is unticked with nobody chosen before it", () => {
  const draft = { chosen: new Map<string, Choice>([["A", { who: Who.Clinician, name: "" }]]), suggested: new Set(["A"]), title: "", date: "", unnamed: null, heard: [] };
  untick(draft, "A");
  expect([...draft.chosen.keys()]).toEqual([]);
  expect([...draft.suggested]).toEqual([]);
  expect(speakerBlock(pair[0], draft, heard, [ruth, lena], null)).not.toContain("suggested");
  const back = { chosen: new Map<string, Choice>([["B", { who: Who.Clinician, name: "Ruth Bell" }]]), suggested: new Set<string>(), title: "", date: "", unnamed: null, heard: [] };
  untick(back, "B", { choice: { who: Who.Person, id: 5 }, suggested: true });
  expect(back.chosen.get("B")).toEqual({ who: Who.Person, id: 5 });
  expect([...back.suggested]).toEqual(["B"]);
});

/** Just enough of an element for a drawer to be raised and lowered over others. */
class Box {
  classes = new Set<string>();
  children: Box[] = [];
  parent: Box | null = null;
  hidden = false;
  inert = false;
  tabIndex = 0;
  innerHTML = "";
  offsetWidth = 0;
  classList = {
    add: (...names: string[]) => names.forEach((one) => this.classes.add(one)),
    remove: (...names: string[]) => names.forEach((one) => this.classes.delete(one)),
    contains: (name: string) => this.classes.has(name),
  };
  set className(value: string) {
    this.classes = new Set(value.split(" ").filter(Boolean));
  }
  setAttribute() {}
  focus() {}
  append(...nodes: Box[]) {
    for (const one of nodes) {
      if (one.parent) one.parent.children = one.parent.children.filter((other) => other !== one);
      one.parent = this;
      this.children.push(one);
    }
  }
}

// R-1030
it("lets the third drawer raised over two others take taps, and gives each back as the one over it goes down", () => {
  vi.stubGlobal("document", { createElement: () => new Box() });
  vi.stubGlobal("HTMLElement", Box);
  vi.stubGlobal("window", { setTimeout: () => 0, clearTimeout: () => {} });
  const host = new Box();
  const [thread, speakers, list] = ["fl", "rs", "rv"].map((kind) => new Sheet(host as unknown as HTMLElement, kind));
  const inert = () => [thread, speakers, list].map((one) => [one.scrim.inert, one.panel.inert]);
  thread.show("");
  speakers.show("");
  list.show("");
  expect(inert()).toEqual([[true, true], [true, true], [false, false]]);
  expect(host.children.slice(-2)).toEqual([list.scrim, list.panel]);
  list.lower();
  expect(inert()).toEqual([[true, true], [false, false], [false, false]]);
  speakers.lower();
  expect(inert()[0]).toEqual([false, false]);
  vi.unstubAllGlobals();
});

// R-1031
it("puts a drawer over the chat above the folded timeline, which stands on a layer of its own", () => {
  const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
  const layer = (rule: string) => Number(theme.slice(theme.indexOf(`\n${rule} {`)).match(/z-index: (\d+)/)![1]);
  const drawers = layer("#chat-screen > :is(.fs-scrim, .fs-sheet)");
  expect(drawers).toBeGreaterThan(layer(".folded > .pic"));
  expect(drawers).toBeGreaterThan(layer(".pic.sliding"));
  expect(drawers).toBeGreaterThan(layer(".view .card"));
});

// R-1008
it("calls the diagram's own person You, and asks their name, while they have no name at all as well as under the placeholder", () => {
  const own = { id: 1, name: "", last_name: null } as Person;
  expect(unnamed(own, 1)).toBe(true);
  expect(shown({ who: Who.Person, id: 1 }, [own], 1)).toBe("You");
  expect(pickList(pair[0], undefined, [own, ruth], 1)).toContain(">You</span>");
  expect(unnamed({ ...own, name: "  " }, 1)).toBe(true);
  expect(unnamed({ ...own, last_name: "Chen" }, 1)).toBe(false);
  expect(unnamed(own, 2)).toBe(false);
});

// R-1008
it("asks a name for every nameless person chosen for a speaker before the save, once each in the speakers' order", () => {
  const blank = { id: 7, name: "", last_name: null } as Person;
  const placeholder = { id: 8, name: "User", last_name: null } as Person;
  const own = { id: 1, name: " ", last_name: null } as Person;
  expect([blank, placeholder, own].map(nameless)).toEqual([true, true, true]);
  expect(nameless(ruth)).toBe(false);
  expect(nameless({ ...blank, last_name: "Min" })).toBe(false);
  expect(shown({ who: Who.Person, id: 7 }, [blank], 1)).toBe("Someone");
  expect(shown({ who: Who.Person, id: 1 }, [own], 1)).toBe("You");
  expect(pickList(pair[0], undefined, [blank, ruth], 1)).toContain(">Someone</span>");
  const people = [ruth, blank, placeholder, own];
  const chosen = new Map<string, Choice>([
    ["C", { who: Who.Person, id: 1 }],
    ["A", { who: Who.Person, id: 5 }],
    ["B", { who: Who.Person, id: 7 }],
    ["D", { who: Who.Clinician, name: "" }],
  ]);
  expect(nameFirst(["A", "B", "C", "D"], chosen, people)).toEqual({ label: "B", id: 7 });
  chosen.set("B", { who: Who.Person, id: 5 });
  expect(nameFirst(["A", "B", "C", "D"], chosen, people)).toEqual({ label: "C", id: 1 });
  chosen.set("C", { who: Who.Person, id: 5 });
  expect(nameFirst(["A", "B", "C", "D"], chosen, people)).toBeNull();
  expect(formTitle(1, 1)).toBe("Your name");
  expect(formTitle(7, 1)).toBe("This person's name");
  expect(formTitle(null, 1)).toBe("New person");
  const kept = { voices: { A: { person_id: 5 }, B: { person_id: 7 } }, title: "Intake", date: "2026-12-29" };
  expect(stands(kept, people)).toBe(false);
  expect(stands(kept, [ruth, { ...blank, name: "Ada" }])).toBe(true);
});

const said = (who: SuggestedWho, person_id: number | null, name: string | null, stand_in = false) => ({
  who, person_id, name, because: stand_in ? null : "", said_by: stand_in ? null : "A", stand_in,
});
const own = { id: 1, name: "Someone", last_name: null } as Person;
const five: Suggested[] = [
  { label: "A", said: "", suggestion: said(SuggestedWho.Person, 1, "Maya Chen") },
  { label: "B", said: "", suggestion: said(SuggestedWho.NewPerson, null, "Ruth Ann Bell") },
  { label: "C", said: "", suggestion: said(SuggestedWho.NewPerson, null, "Person 1", true) },
  { label: "D", said: "", suggestion: said(SuggestedWho.Clinician, null, "Dr. Lena Ortiz") },
  { label: "E", said: "", suggestion: said(SuggestedWho.Person, 5, null) },
];

// R-1035
it("fills every speaker with the server's suggestion: a person, a name heard for a nameless one, someone new, a stand-in, the clinician", () => {
  const draft = drafted(new File(["a"], "Talk.m4a"), five, [1]);
  expect(Object.fromEntries(draft.chosen)).toEqual({
    A: { who: Who.Person, id: 1, name: "Maya Chen" },
    B: { who: Who.New, name: "Ruth", last: "Ann Bell" },
    C: { who: Who.New, name: "Person 1", last: "", stand: true },
    D: { who: Who.Clinician, name: "Dr. Lena Ortiz" },
    E: { who: Who.Person, id: 5 },
  });
  expect([...draft.suggested]).toEqual(["A", "B", "C", "D", "E"]);
  expect(draft.unnamed).toEqual([1]);
  expect(shown(draft.chosen.get("A")!, [own, ruth], 1, noName([1]))).toBe("Maya Chen");
});

// R-1035
it("draws someone new with the plus of New person and says new person and suggested beside them", () => {
  const draft = drafted(new File(["a"], "Talk.m4a"), five, [1]);
  const block = (label: string) => speakerBlock(five.find((one) => one.label === label)!, draft, [], [own, ruth], 1);
  expect(block("B")).toContain('<span class="rv-plus" aria-label="New person">+</span>Ruth Ann Bell</button>');
  expect(block("B")).toContain('<span class="rv-tags"><span class="rv-sugg">suggested</span><span class="rv-sugg">new person</span></span>');
  expect(block("C")).toContain(">+</span>Person 1</button>");
  expect(block("A")).toContain(">Maya Chen</button>");
  expect(block("A")).not.toContain("new person");
  expect(block("D")).toContain('<input type="checkbox" data-tick="D" checked>');
  expect(block("D")).toContain('data-voice="D">Dr. Lena Ortiz</button>');
});

// R-1035
it("offers New person under the name heard, and empty for a stand-in", () => {
  const draft = drafted(new File(["a"], "Talk.m4a"), five, [1]);
  expect(heldFor(draft.chosen.get("B"))).toBe("Ruth Ann Bell");
  expect(heldFor(draft.chosen.get("C"))).toBe("");
  expect(pickList(five[1], draft.chosen.get("B"), [own, ruth], 1, heldFor(draft.chosen.get("B")))).toContain(">+ New person: Ruth Ann Bell</button>");
  expect(pickList(five[2], draft.chosen.get("C"), [own, ruth], 1, heldFor(draft.chosen.get("C")))).toContain(">+ New person</button>");
});

// R-1008, R-1035
it("asks a name only for a chosen person the server lists as nameless and for whom no name was heard", () => {
  const people = [own, ruth, { id: 9, name: "Someone", last_name: null } as Person];
  const draft = drafted(new File(["a"], "Talk.m4a"), five, [1, 9]);
  const labels = five.map((one) => one.label);
  expect(nameFirst(labels, draft.chosen, people, noName(draft.unnamed))).toBeNull();
  draft.chosen.set("E", { who: Who.Person, id: 9 });
  expect(nameFirst(labels, draft.chosen, people, noName(draft.unnamed))).toEqual({ label: "E", id: 9 });
  expect(shown({ who: Who.Person, id: 9 }, people, 1, noName(draft.unnamed))).toBe("Someone");
  expect(shown({ who: Who.Person, id: 1 }, people, 1, noName(draft.unnamed))).toBe("You");
  given(draft, 9);
  expect(nameFirst(labels, draft.chosen, people, noName(draft.unnamed))).toBeNull();
  expect(noName(null)({ id: 2, name: "", last_name: null } as Person)).toBe(true);
});

// R-1035
it("on Save adds each new person and writes a name heard onto the person who had none, then asks nothing of them", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const asked: [string, string, unknown][] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push([init.method!, url, JSON.parse(init.body as string)]);
    return Response.json({ id: init.method === "POST" ? 31 : 1 });
  });
  const draft = drafted(new File(["a"], "Talk.m4a"), five, [1]);
  const seen: Draft[] = [];
  const made = await (Recording.prototype as unknown as { made: (d: Draft, c: (d: Draft) => void) => Promise<Map<string, number>> }).made.call(
    {},
    draft,
    (one) => void seen.push(one),
  );
  expect(asked.map(([method, , body]) => [method, body])).toEqual([
    ["PATCH", { name: "Maya", last_name: "Chen" }],
    ["POST", { name: "Ruth", last_name: "Ann Bell" }],
    ["POST", { name: "Person 1", last_name: null }],
  ]);
  expect(asked[0][1]).toMatch(/\/people\/1/);
  expect(draft.chosen.get("A")).toEqual({ who: Who.Person, id: 1 });
  expect([...made.keys()]).toEqual(["B", "C"]);
  expect(draft.unnamed).toEqual([]);
  expect(seen.length).toBe(3);
  vi.unstubAllGlobals();
});

// R-1008, R-1035
it("asks a name in Change speakers for a nameless person by the list the sent recording carries", () => {
  const lines = [turn(41, "Someone", SpeakerType.Subject, 9, "Hello."), turn(42, "Ruth Bell", SpeakerType.Subject, 5, "Hi.")];
  const people = [ruth, { id: 9, name: "Someone", last_name: null } as Person];
  const { voices, draft } = spokenDraft(lines, "Winter", "2026-11-02", [9]);
  expect(draft.unnamed).toEqual([9]);
  expect(nameFirst(voices.map((one) => one.label), draft.chosen, people, noName(draft.unnamed))).toEqual({ label: "A", id: 9 });
  expect(nameFirst(voices.map((one) => one.label), draft.chosen, people, noName(spokenDraft(lines, "", "").draft.unnamed))).toBeNull();
});

// R-1035
it("offers each name heard that no speaker holds and nobody in the diagram goes by, and gives it back when it is cleared", () => {
  const draft = drafted(new File(["a"], "Talk.m4a"), five, [1], ["Ruth Ann Bell", "Tomas Reyes", "Lena Ortiz", "Inga"]);
  const people = [own, ruth, lena];
  expect(offeredNames(draft, people)).toEqual(["Tomas Reyes", "Inga"]);
  const list = pickList(five[2], draft.chosen.get("C"), people, 1, "", noName([1]), offeredNames(draft, people));
  expect(list).toContain(
    '<div class="fs-foot"><button class="fs-new" type="button" data-heard="Tomas Reyes">+ New person: Tomas Reyes</button>' +
      '<button class="fs-new" type="button" data-heard="Inga">+ New person: Inga</button><button class="fs-new" type="button" data-act="new">+ New person</button></div>',
  );
  draft.chosen.set("C", { who: Who.New, name: "Tomas", last: "Reyes" });
  expect(offeredNames(draft, people)).toEqual(["Inga"]);
  draft.chosen.delete("C");
  expect(offeredNames(draft, people)).toEqual(["Tomas Reyes", "Inga"]);
});
