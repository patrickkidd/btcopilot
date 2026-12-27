import { expect, test } from "./fixtures";
import { shell, stateFor, username } from "./setup";

/** The meeting screen with names of 40 characters and no space in them, on the
 * app's own page with the review answered from fixtures. */

const CUT = 2;
const CODER = "C1234567890123456789012345678901234567.";
const PERSON = "Wolfeschlegelsteinhausenbergerdorffquist";

const opinion = (coding_id: number, title: string) => ({
  coding_id,
  user_id: coding_id,
  coder: coding_id === 1 ? CODER : "D.R.",
  item_id: coding_id * 10,
  box: String(coding_id),
  same: title,
  person_name: PERSON,
  toward_names: [PERSON],
  item: {
    kind: "shift",
    person: 1,
    dateTime: "1994-01-01",
    datePrecision: "year",
    relationship: "conflict",
    relationshipTargets: [1],
    title: `${title} ${PERSON}`,
  },
});

const ITEM = {
  id: 41,
  item_kind: "event",
  status: "disputed",
  coders: 3,
  not_coded: 1,
  people: [{ id: 1, name: PERSON }],
  line: null,
  left_out_box: null,
  opinions: [opinion(1, "Fights with"), opinion(2, "Moves in with")],
};

const vote = (user_id: number, name: string, choice: string, coding_id: number | null, reason: string | null) => ({
  user_id,
  name,
  choice,
  value: coding_id && { coding_id },
  reason,
});

const ANSWERS: Record<string, unknown> = {
  codings: { id: 1 },
  tasks: { task: null, done: [] },
  [`cuts/${CUT}`]: {
    id: CUT,
    diagram_id: 1,
    vote_opened_at: "2026-11-16T00:00:00",
    ratified_at: null,
    meeting_date: null,
    session: "A Sleep Problem",
    agreement: null,
  },
  items: [ITEM],
  tallies: [
    {
      review_item_id: ITEM.id,
      counts: {},
      votes: [
        vote(1, CODER, "opinion", 1, "The fight is what moved, and it is dated in the line above."),
        vote(2, "D.R.", "opinion", 2, "He moved in."),
        vote(3, CODER, "drop", null, null),
      ],
    },
  ],
};

test.describe("long names at the meeting", () => {
  test.use({ storageState: stateFor("moves"), viewport: { width: 393, height: 852 } });

  const roles = (to: string) =>
    shell(
      [
        "from btcopilot.extensions import db",
        "from btcopilot.models import User",
        `User.query.filter_by(username="${username("moves")}").one().roles = "${to}"`,
        "db.session.commit()",
        "",
      ].join("\n"),
    );
  test.beforeEach(() => roles("admin"));
  test.afterEach(() => roles("subscriber"));

  // R-1019, R-0252, R-0318
  test("a 40-character coder or person name stays inside its option, its card and the screen", async ({ page }) => {
    await page.route("**/review/**", (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^\/review\//, "");
      return route.fulfill({ json: ANSWERS[path] ?? [] });
    });
    await page.goto(`/app/meeting/${CUT}`);
    const card = page.locator('.drow[data-item="41"]');
    await expect(card.locator(".swhy")).toHaveCount(2);
    await expect(card).toContainText(CODER);
    await expect(card.locator(".pick")).toContainText(PERSON);

    const spills = await page.locator("#meeting-body").evaluate((body) =>
      [...body.querySelectorAll(".drow *")]
        .filter((one) => one.getBoundingClientRect().right > one.parentElement!.getBoundingClientRect().right + 0.5)
        .map((one) => one.className),
    );
    expect(spills).toEqual([]);
    const wide = await page.locator("#meeting-screen .mscroll").evaluate((list) => list.scrollWidth - list.clientWidth);
    expect(wide).toBe(0);

    // a name of ordinary length keeps its column of 32 pixels and one line
    const short = await card.locator(".swhy .swho", { hasText: "D.R." }).boundingBox();
    expect(short!.width).toBeLessThan(33);
    expect(short!.height).toBeLessThan(20);
    await page.screenshot({ path: process.env.MEETING_SHOT ?? test.info().outputPath("meeting.png") });
  });
});
