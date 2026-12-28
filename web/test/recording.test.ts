import { expect, it } from "vitest";
import type { Suggested } from "../src/api";
import { because, dayOf, drafted, guessed, namedFor, standing, stands, suggestable, Who, type Choice } from "../src/recording";
import type { Person } from "../src/types";

// R-1010
it("dates a recording by the person's own calendar day, not the day in UTC", () => {
  const zone = process.env.TZ;
  process.env.TZ = "America/Anchorage";
  // 15:31 on 21 November in Alaska is already 22 November in UTC
  expect(dayOf(new File(["a"], "x.m4a", { lastModified: Date.UTC(2026, 10, 22, 0, 31) }))).toBe("2026-11-21");
  process.env.TZ = zone;
});

// R-1008
it("says whose words a suggestion rests on only when another speaker said them", () => {
  const voice = { label: "B", said: "Corinne, you were too little to remember", suggestion: null };
  expect(because(voice, { person_id: 5, because: "Thank you, Corinne", speaker: "A" })).toContain("Speaker A said: <q>Thank you, Corinne</q>");
  expect(because(voice, { person_id: 5, because: "Corinne, you were too little", speaker: "B" })).toBe("");
  const alone = because(voice, { person_id: 5, because: "My name is Corinne", speaker: "B" });
  expect(alone).toContain("<q>My name is Corinne</q>");
  expect(alone).not.toContain("said:");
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
  expect(guessed({ person_id: 5, because: "Corinne, you were too little", speaker: "B" })).toEqual({ who: Who.Person, id: 5 });
  expect(guessed({ person_id: null, because: "Thank you both for coming in", speaker: "A" })).toEqual({ who: Who.Clinician });
});

// R-1009
it("takes a recording with no clinician in it, or any mix of speakers", () => {
  const none = new Map<string, Choice>([
    ["A", { who: Who.Person, id: 5 }],
    ["B", { who: Who.Outside, name: "Aunt Rosalie" }],
  ]);
  expect(namedFor(none, new Map())).toEqual({ A: { person_id: 5 }, B: { name: "Aunt Rosalie" } });
  const one = new Map<string, Choice>([["A", { who: Who.Clinician }]]);
  expect(namedFor(one, new Map())).toEqual({ A: { clinician: true } });
});

// R-1010
it("dates a recording by the day its file was made", () => {
  expect(dayOf(new File(["a"], "x.m4a", { lastModified: Date.UTC(2026, 10, 2, 15) }))).toBe("2026-11-02");
});

// R-1022
it("no longer names or suggests a person who has left the diagram since the recording was kept", () => {
  const person = (id: number) => ({ id, name: "Gerald", last_name: null }) as Person;
  const voices: Suggested[] = [
    { label: "A", said: "Thank you both", suggestion: { person_id: null, because: "Thank you both", speaker: "A" } },
    { label: "B", said: "Galway.", suggestion: { person_id: 5, because: "Thank you, Gerald", speaker: "A" } },
  ];
  const draft = drafted(new File(["a"], "Talk.m4a", { lastModified: Date.UTC(2026, 10, 2, 15) }), voices);
  draft.chosen.set("C", { who: Who.New, name: "Rosalie", last: "" });
  expect(standing(draft, [person(5)])).toEqual(draft);
  const left = standing(draft, [person(6)]);
  expect([...left.chosen.keys()]).toEqual(["A", "C"]);
  expect([...left.suggested]).toEqual(["A"]);
  expect([left.title, left.date]).toEqual(["Talk.m4a", "2026-11-02"]);
  expect(suggestable(voices, [person(5)])).toEqual(voices);
  expect(suggestable(voices, [person(6)]).map((one) => one.suggestion)).toEqual([voices[0].suggestion, null]);
  const saved = { voices: { A: { clinician: true }, B: { person_id: 5 } }, title: "Talk", date: "2026-11-02" } as const;
  expect(stands(saved, [person(5)])).toBe(true);
  expect(stands(saved, [person(6)])).toBe(false);
});
