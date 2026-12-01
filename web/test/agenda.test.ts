import { expect, it, vi } from "vitest";

vi.mock("../src/api", async (real) => ({
  ...(await real<typeof import("../src/api")>()),
  onAgenda: vi.fn(),
  coders: vi.fn(async () => []),
  agenda: vi.fn(async () => null),
  allCuts: vi.fn(async () => []),
  openVote: vi.fn(),
}));
vi.mock("../src/toast", () => ({ toast: vi.fn() }));
vi.mock("../src/track", async (real) => ({
  ...(await real<typeof import("../src/track")>()),
  tap: vi.fn(),
}));

import * as api from "../src/api";
import { toast } from "../src/toast";
import { Agenda } from "../src/agenda";
import { BallotState, type Cut } from "../src/types";

const agendaOf = (cuts: Partial<Cut>[]) =>
  Object.assign(Object.create(Agenda.prototype), { cuts, spans: new Map() });

const row = (ballot: BallotState, ratified_at: string | null = null) => {
  const cut = { id: 2, owner: "Dana", started: true, ballot, ratified_at } as unknown as Cut;
  return agendaOf([]).cutRow(cut) as string;
};

const OPEN = `<button class="nudge tb-vote" type="button">open the vote</button>`;

// R-0987, R-0980
it("keeps review the ballot on the cut's row while the ballot is built, before and after the vote opens, until ratified", () => {
  const review = `<button class="nudge go tb-pairs" type="button" data-cut="2">review the ballot</button>`;
  expect(row(BallotState.Built)).toContain(review);
  expect(row(BallotState.Open)).toContain(review);
  expect(row(BallotState.Open, "2026-12-01T00:00:00")).not.toContain("tb-pairs");
  expect(row(BallotState.Building)).not.toContain("tb-pairs");
  expect(row(BallotState.None)).not.toContain("tb-pairs");
});

// R-0994, R-0992
it("adds no line or button under the coders while the vote opens, the cut's row saying so", () => {
  const step = agendaOf([{ ballot: BallotState.Opening }, { ballot: BallotState.Built }]).step();
  expect(step).toBe("");
});

// R-0994
it("keeps the cut's row on the agenda while the vote opens, reading opening the vote, with no buttons", () => {
  const cut = { id: 2, owner: "Dana", started: true, ballot: BallotState.Opening, ratified_at: null };
  const body = { innerHTML: "" };
  Object.assign(agendaOf([cut]), { body, coders: [], ratified: [], next: null }).render();
  const page = body.innerHTML;
  expect(page).toContain(
    `<div class="sn-row push tb-cut" data-cut="2"><div class="sn-m"><div class="sn-t">Dana</div>` +
      `<div class="sn-s"></div><div class="sn-s">opening the vote</div></div></div>`,
  );
  expect(page.match(/opening the vote/g)).toHaveLength(1);
  expect(page).not.toMatch(/tb-pairs|tb-vote|tb-build/);
  expect(page).not.toContain("Nothing is on the agenda yet.");
});

// R-0994, R-0992
it("says the vote did not open after a failed opening, with the open button back, and nothing of it before", () => {
  const failed = agendaOf([{ ballot: BallotState.Built, vote_open_failed: true }]).step();
  expect(failed).toBe(`<div class="plnote">The vote did not open.</div>${OPEN}`);
  expect(agendaOf([{ ballot: BallotState.Built, vote_open_failed: false }]).step()).toBe(OPEN);
});

// R-0994, R-0992
it("reads Next meeting again while the vote opens, and stops once it is open", async () => {
  const timers = { setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() };
  vi.stubGlobal("window", timers);
  const agenda = Object.assign(agendaOf([]), { span: async () => "", render() {} });
  vi.mocked(api.onAgenda).mockResolvedValueOnce([{ id: 2, ballot: BallotState.Opening } as Cut]);
  await agenda.load();
  expect(timers.setTimeout).toHaveBeenCalledTimes(1);
  vi.mocked(api.onAgenda).mockResolvedValueOnce([{ id: 2, ballot: BallotState.Open } as Cut]);
  await agenda.load();
  expect(timers.setTimeout).toHaveBeenCalledTimes(1);
  vi.unstubAllGlobals();
});

// R-0994, R-0992
it("asks for the vote to open and says nothing over the page, the line under the coders saying where it stands", async () => {
  const agenda = Object.assign(agendaOf([{ id: 2, ballot: BallotState.Built }]), { load: vi.fn() });
  await agenda.openVote();
  expect(api.openVote).toHaveBeenCalledWith(2);
  expect(agenda.load).toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});
