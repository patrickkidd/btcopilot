import { expect, it } from "vitest";
import { Agenda } from "../src/agenda";
import { BallotState, type Cut } from "../src/types";

const row = (ballot: BallotState, ratified_at: string | null = null) => {
  const agenda = Object.assign(Object.create(Agenda.prototype), { spans: new Map() });
  const cut = { id: 2, owner: "Dana", started: true, ballot, ratified_at } as unknown as Cut;
  return agenda.cutRow(cut) as string;
};

// R-0987, R-0980
it("keeps review the ballot on the cut's row while the ballot is built, before and after the vote opens, until ratified", () => {
  const review = `<button class="nudge go tb-pairs" type="button" data-cut="2">review the ballot</button>`;
  expect(row(BallotState.Built)).toContain(review);
  expect(row(BallotState.Open)).toContain(review);
  expect(row(BallotState.Open, "2026-12-01T00:00:00")).not.toContain("tb-pairs");
  expect(row(BallotState.Building)).not.toContain("tb-pairs");
  expect(row(BallotState.None)).not.toContain("tb-pairs");
});
