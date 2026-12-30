import { expect, it, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("window", { BOOTSTRAP: { user: { coder: true } } }));

vi.mock("../src/api", async (real) => ({
  ...(await real<typeof import("../src/api")>()),
  onAgenda: vi.fn(),
  coders: vi.fn(async () => []),
  agenda: vi.fn(async () => null),
  allCuts: vi.fn(async () => []),
  openVote: vi.fn(),
  buildPairings: vi.fn(),
  setMeetingDate: vi.fn(),
  nudge: vi.fn(),
  flagRule: vi.fn(),
}));
vi.mock("../src/toast", () => ({ toast: vi.fn() }));
vi.mock("../src/track", async (real) => ({
  ...(await real<typeof import("../src/track")>()),
  tap: vi.fn(),
}));

import * as api from "../src/api";
import { toast } from "../src/toast";
import { Agenda } from "../src/agenda";
import { taskButton } from "../src/task";
import { BallotState, TaskKind, type Cut } from "../src/types";

const agendaOf = (cuts: Partial<Cut>[]) =>
  Object.assign(Object.create(Agenda.prototype), { cuts, spans: new Map() });

const row = (ballot: BallotState, ratified_at: string | null = null) => {
  const cut = { id: 2, owner: "Dana", started: true, ballot, ratified_at } as unknown as Cut;
  return agendaOf([]).cutRow(cut) as string;
};

const OPEN = `<button class="nudge tb-vote" type="button">open the vote</button>`;

const VOTE = taskButton(TaskKind.Vote, 2, true);

// R-0987, R-0980
it("keeps review the ballot on the cut's row while the ballot is built, until the vote opens", () => {
  const review = `<button class="nudge go tb-pairs" type="button" data-cut="2">review the ballot</button>`;
  expect(row(BallotState.Built)).toContain(review);
  expect(row(BallotState.Built)).not.toContain("addbtn");
  expect(row(BallotState.Building)).not.toMatch(/tb-pairs|addbtn/);
  expect(row(BallotState.None)).not.toMatch(/tb-pairs|addbtn/);
});

// R-0999, R-0987
it("draws the coding task's own vote button in place of review the ballot once the vote is open, until ratified", () => {
  expect(VOTE).toBe(`<button class="addbtn" type="button" data-cut="2">vote</button>`);
  expect(row(BallotState.Open)).toContain(VOTE);
  expect(row(BallotState.Open)).not.toContain("tb-pairs");
  expect(row(BallotState.Open, "2026-12-01T00:00:00")).not.toMatch(/tb-pairs|addbtn/);
});

// R-0999
it("opens the ballot from the vote button", async () => {
  const onBallot = vi.fn();
  const agenda = Object.assign(agendaOf([]), { handlers: { onBallot } });
  const vote = { dataset: { cut: "2" } };
  const target = { closest: (sel: string) => (sel.split(", ").includes(".addbtn") ? vote : null) };
  await agenda.onClick({ target });
  expect(onBallot).toHaveBeenCalledWith(2);
});

// R-0998, R-0994
it("says opening the vote under the coders, with the dots, as it says building the ballot", () => {
  const opening = agendaOf([{ ballot: BallotState.Opening }, { ballot: BallotState.Built }]).step();
  expect(opening).toBe(`<div class="plnote dots3">opening the vote</div>`);
  const building = agendaOf([{ ballot: BallotState.Building }, { ballot: BallotState.Built }]).step();
  expect(building).toBe(`<div class="plnote dots3">building the ballot</div>`);
});

const page = (ballot: BallotState) => {
  const cut = { id: 2, owner: "Dana", started: true, ballot, ratified_at: null };
  const body = { innerHTML: "" };
  Object.assign(agendaOf([cut]), { body, coders: [], ratified: [], next: null }).render();
  return body.innerHTML;
};

// R-0998, R-0994
it("keeps the cut's row on the agenda while the vote opens, reading opening the vote with the dots in both places, with no buttons", () => {
  const html = page(BallotState.Opening);
  expect(html).toContain(
    `<div class="sn-row push tb-cut" data-cut="2"><div class="sn-m"><div class="sn-t">Dana</div>` +
      `<div class="sn-s"></div><div class="sn-s dots3">opening the vote</div></div></div>`,
  );
  expect(html.match(/dots3">opening the vote/g)).toHaveLength(2);
  expect(html).not.toMatch(/tb-pairs|tb-vote|tb-build|addbtn/);
  expect(html).not.toContain("Nothing is on the agenda yet.");
});

// R-0998
it("reads building the ballot with the dots in both places while the ballot builds", () => {
  const html = page(BallotState.Building);
  expect(html.match(/dots3">building the ballot/g)).toHaveLength(2);
  expect(html).not.toMatch(/tb-pairs|tb-vote|tb-build|addbtn/);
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

const reads = (cut: Partial<Cut>) => {
  vi.stubGlobal("window", { setTimeout: vi.fn(), clearTimeout: vi.fn() });
  vi.mocked(api.onAgenda).mockResolvedValue([cut as Cut]);
  const body = { innerHTML: "" };
  return { body, agenda: Object.assign(agendaOf([cut]), { body, coders: [], ratified: [], next: null, span: async () => "" }) };
};

// R-0994, R-0992
it("shows the server's sentence over the button when it refuses to open the vote or build the ballot, until the next try or that cut's ballot moves on", async () => {
  const said = "The vote did not open: the pairings no longer hold every version.";
  const built = reads({ id: 2, owner: "Dana", ballot: BallotState.Built, vote_open_failed: true });
  vi.mocked(api.openVote).mockRejectedValueOnce(new api.Failed(400, "PATCH /cuts/2", said));
  await built.agenda.openVote();
  expect(built.body.innerHTML).toContain(`<div class="plnote">${said}</div>${OPEN}`);
  expect(built.body.innerHTML.match(/The vote did not open/g)).toHaveLength(1);
  await built.agenda.openVote();
  expect(built.body.innerHTML).not.toContain(said);

  const votes = "the ballot is building";
  const empty = reads({ id: 2, owner: "Dana", ballot: BallotState.None });
  vi.mocked(api.buildPairings).mockRejectedValueOnce(new api.Failed(409, "POST /items", votes));
  await empty.agenda.build();
  expect(empty.body.innerHTML).toContain(`<div class="plnote">${votes}</div><button class="nudge tb-build"`);

  const why = "the pairings are not built yet";
  const refuse = () => vi.mocked(api.openVote).mockRejectedValueOnce(new api.Failed(400, "PATCH /cuts/2", why));
  for (const ballot of [BallotState.Opening, BallotState.Open]) {
    const { body, agenda } = reads({ id: 2, owner: "Dana", ballot: BallotState.Built });
    refuse();
    await agenda.openVote();
    expect(body.innerHTML).toContain(why);
    vi.mocked(api.onAgenda).mockResolvedValue([{ id: 2, owner: "Dana", ballot } as Cut]);
    await agenda.load(agenda.refused);
    expect(body.innerHTML).not.toContain(why);
  }
  const two = (first: BallotState) =>
    [{ id: 1, owner: "Lee", ballot: first }, { id: 2, owner: "Dana", ballot: BallotState.Built }] as Cut[];
  const { body, agenda } = reads({});
  agenda.cuts = two(BallotState.Built);
  vi.mocked(api.onAgenda).mockResolvedValue(two(BallotState.Opening));
  vi.mocked(api.openVote).mockResolvedValueOnce({} as Cut);
  refuse();
  await agenda.openVote();
  expect(body.innerHTML).toContain(why);
  vi.unstubAllGlobals();
});

// R-0258, R-0276
it("says why when the server refuses a nudge, a meeting date or closing a flagged rule", async () => {
  const load = vi.fn();
  const agenda = Object.assign(agendaOf([{ id: 2, meeting_date: null }]), { load });
  const refusal = (said: string) => new api.Failed(400, "", said);
  vi.mocked(api.nudge).mockRejectedValueOnce(refusal("nudging is switched off"));
  await agenda.nudge();
  expect(toast).toHaveBeenLastCalledWith("nudging is switched off", true);
  vi.mocked(api.setMeetingDate).mockRejectedValueOnce(refusal("no such day"));
  await agenda.onDate({ target: { closest: () => ({ value: "2026-12-30", dataset: { was: "" } }) } });
  expect(toast).toHaveBeenLastCalledWith("no such day", true);
  expect(load).toHaveBeenCalledOnce();
  vi.mocked(api.flagRule).mockRejectedValueOnce(refusal("no rule by that id"));
  const close = (sel: string) => (sel === ".agx" ? { dataset: { rule: "4" } } : null);
  await agenda.onClick({ target: { closest: close } });
  expect(toast).toHaveBeenLastCalledWith("no rule by that id", true);
});
