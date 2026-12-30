import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, expect, it } from "vitest";
import { flagLine } from "../src/rules";
import { BugReports, RuleSource, Spotlight, type Rule } from "../src/types";

const rule = (flagged: boolean): Rule => ({
  id: 7,
  text: "Date a shift by when it began",
  source: {},
  drafted_by: RuleSource.Human,
  flags: [],
  flagged,
  ratified_at: null,
  retired_at: null,
});

const signIn = (admin: boolean) => {
  (globalThis as { window?: unknown }).window = globalThis;
  window.BOOTSTRAP = {
    user: {
      username: "someone",
      admin,
      pro: false,
      coder: true,
      prefs: { spotlight: Spotlight.Unified, bug_reports: BugReports.Ask },
    },
    diagram: null,
    session: null,
    statements: [],
    version: "3.0.0",
    beta: true,
    notes: { part_words: 1500, usd_per_1000_words: 1.95, seconds_per_part: 97 },
  };
};

beforeEach(() => signIn(false));

// R-0346
it("a coder reads that a guideline is flagged, and taps nothing", () => {
  const said = flagLine(rule(true), "rl-flag");
  expect(said).toContain("flagged for the next meeting");
  expect(said).not.toContain("<button");
});

// R-0346
it("a coder sees nothing at all when no flag stands", () => {
  expect(flagLine(rule(false), "rl-flag")).toBe("");
});

// R-0346
it("Patrick gets the tap, on and off", () => {
  signIn(true);
  expect(flagLine(rule(false), "rl-flag")).toContain("flag for next meeting");
  expect(flagLine(rule(false), "rl-flag")).toContain("<button");
  expect(flagLine(rule(true), "rl-flag")).toContain("flagged for the next meeting");
  expect(flagLine(rule(true), "rl-flag")).toContain("<button");
});

// R-0310, R-0278
it("calls them coding guidelines on screen, never the codebook", () => {
  const page = readFileSync(new URL("../../btcopilot/static/web/index.html", import.meta.url), "utf8");
  expect(page).toContain('id="coding-info" type="button" aria-label="Coding guidelines"');
  const sources = readdirSync(new URL("../src", import.meta.url), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => readFileSync(`${d.parentPath}/${d.name}`, "utf8"));
  expect([page, ...sources].filter((text) => /codebook/i.test(text))).toEqual([]);
});
