import { expect, it, vi } from "vitest";
import { opensTo, readSheet } from "../src/attachment";
import { nameLabel, sideOf, sidesOf, SpeakerType, threadSheet, type Turn } from "../src/spoken";
import { Role } from "../src/types";

vi.stubGlobal("window", { BOOTSTRAP: { user: { username: "c", admin: false, pro: false, coder: true } } });
const { line } = await import("../src/coding");

const turn = (speaker_id: number, speaker_name: string, speaker_type: SpeakerType, speaker_person_id: number | null, text: string): Turn => ({
  speaker_id, speaker_name, speaker_type, speaker_person_id, text,
});
const talk: Turn[] = [
  turn(21, "Dr. Ines Halvorsen", SpeakerType.Expert, null, "When did the move happen? [[ask:the move]]"),
  turn(22, "Tobias Wren", SpeakerType.Subject, 3, "The spring after <Dad> left."),
  turn(23, "Mara Wren", SpeakerType.Subject, 4, "It was the summer."),
];
const sides = (lines: Turn[], about: number | null) => lines.map(sidesOf(lines, about));

const order = (html: string, words: string[]) => words.map((one) => html.indexOf(one));

// R-1017
it("puts the clinician on the coach's side and everyone else on the other", () => {
  expect(sideOf(SpeakerType.Expert)).toBe(Role.Coach);
  expect(sideOf(SpeakerType.Subject)).toBe(Role.User);
});

// R-1017
it("draws a recording as a thread of bubbles, each under its speaker's name, the clinician never as the coach", () => {
  const html = threadSheet("Second visit", "2026-03-04", talk, sidesOf(talk, null));
  expect(html).toContain('<div class="cf-t">Second visit</div>');
  expect(html).toContain("4 Mar 2026");
  expect(html).not.toContain("What the coach read");
  expect(html).not.toContain(">Coach<");
  expect(html).toContain('<div class="spk coach">Dr. Ines Halvorsen</div><div class="bub coach">When did the move happen? [[ask:the move]]</div>');
  expect(html).toContain('<div class="spk user">Tobias Wren</div><div class="bub user">The spring after &lt;Dad&gt; left.</div>');
  expect(html).toContain('<div class="spk user">Mara Wren</div><div class="bub user">It was the summer.</div>');
  const at = order(html, ["Dr. Ines Halvorsen", "Tobias Wren", "Mara Wren"]);
  expect(at).toEqual([...at].sort((a, b) => a - b));
});

// R-1017
it("leaves the date out of a recording that has none", () => {
  const html = threadSheet("Kitchen talk", null, talk.slice(1), sidesOf(talk.slice(1), 4));
  expect(html).not.toContain("rc-v");
});

// R-1017, R-1029
it("never draws a recording's thread all on one side: clinicians, else the diagram's person, else the first speaker apart", () => {
  expect(sides(talk, 4)).toEqual([Role.Coach, Role.User, Role.User]);
  const family = talk.slice(1);
  expect(sides(family, 4)).toEqual([Role.Coach, Role.User]);
  expect(sides(family, 99)).toEqual([Role.Coach, Role.User]);
  expect(sides([...family, family[0]], null)).toEqual([Role.Coach, Role.User, Role.Coach]);
});

// R-1017
it("opens a sent recording as its thread and a document as what the coach read", () => {
  expect(opensTo("the transcript", 41)).toEqual({ recording: 41 });
  expect(opensTo(null, 41)).toEqual({ recording: 41 });
  expect(opensTo("Dear Tobias", null)).toEqual({ text: "Dear Tobias" });
  expect(opensTo(null, null)).toBeNull();
  expect(readSheet("letter.pdf", "Dear Tobias")).toContain("What the coach read");
});

// R-1018
it("draws a recording's line on the coders' screens as said aloud, never parsed as the coach's markup", () => {
  const said = "When did the move happen? [[ask:the move]]";
  expect(line({ client: false, text: said, recorded: true })).toBe(said);
  expect(line({ client: false, text: said })).not.toContain("[[");
  expect(line({ client: true, text: "a < b", recorded: true })).toBe("a &lt; b");
  expect(nameLabel("Mara Wren", Role.User, ' data-turn="7"')).toBe('<div class="spk user" data-turn="7">Mara Wren</div>');
});
