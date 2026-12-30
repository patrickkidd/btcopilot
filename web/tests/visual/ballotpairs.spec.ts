import { expect, test, type Page, type Route } from "./fixtures";
import { shell, stateFor, username } from "./setup";

/** The ballot, on the app's own page with the review answered from fixtures:
 * one pairing per screen, stepped with Back and Next and reached through the
 * count and its numbered list; the opinions without names, a pick and a drop
 * that both un-tap, LEFT OUT as the drop choice, How to vote; before the vote
 * opens, Patrick checks the pairings on the same screen with join… and
 * split…, the model's chip and the agreed filter, none of which a coder ever
 * sees (R-0965, R-0966, R-0967, R-0970, R-0980, R-0981, R-0982, R-0983,
 * R-0985). */

const CUT = 2;
/** A line of the cut, its number counted among the cut's own lines (R-0974). */
const line = (statement_id: number, text: string) => ({
  statement_id,
  who: "Dana",
  text,
  number: statement_id - 49,
});
const LONG = line(
  52,
  "My stepfather and I were never close. Even now a visit with him wears me out, and my " +
    "cousins say the same about him, so it is not only me. I split my weeks between two " +
    "houses as a kid. We moved in with him in 1994.",
);

const event = (fields: Record<string, unknown>) => ({
  kind: "shift",
  dateTime: "1994-01-01",
  datePrecision: "year",
  dateCertainty: "approximate",
  ...fields,
});

/** Three pairings: four coders on one move, two of them alike and one with a
 * joined move and shift; a person; a couple. */
const ITEMS = [
  {
    id: 41,
    item_kind: "event",
    status: "disputed",
    coders: 4,
    not_coded: 0,
    people: [],
    line: LONG,
    left_out_box: null,
    choices_description: "{A} has the move with anxiety up; {B} adds a noted move beside it. {C} has fights with Lou and no date.",
    pairing_reason: `The same move into the stepfather's house, told four ways. ${"moved".repeat(44)}`,
    pairing_confidence: "unsure",
    opinions: [
      { coding_id: 1, item_id: 11, box: "A", same: "up", person_name: "Dana Reyes", line: line(55, "It was tense there."), item: event({ anxiety: "up", title: "Stress at the new house" }) },
      { coding_id: 2, item_id: 21, box: "A", same: "up", person_name: "Dana Reyes", line: line(57, "I stayed out late."), item: event({ anxiety: "up", title: "House was tense" }) },
      { coding_id: 3, item_id: 31, box: "B", same: "up", person_name: "Dana Reyes", line: LONG, item: event({ anxiety: "up", title: "Living with stepfather" }) },
      { coding_id: 3, item_id: 32, box: "B", same: "noted", person_name: "Dana Reyes", line: LONG, item: event({ kind: "noted", title: "Moved into his house" }) },
      {
        coding_id: 4,
        item_id: 41,
        box: "C",
        same: "fights",
        person_name: "Dana Reyes",
        toward_names: ["Lou Reyes"],
        line: LONG,
        item: event({ dateTime: "1900-01-01", relationship: "conflict", relationshipTargets: [70], title: "Fights with stepfather" }),
      },
    ],
  },
  {
    id: 42,
    item_kind: "person",
    status: "disputed",
    coders: 4,
    not_coded: 1,
    people: [],
    line: null,
    left_out_box: "C",
    choices_description: "{A} has Lou as a man; {B} has Lou as a woman. {C} leaves Lou out.",
    pairing_reason: "Lou, named by three.",
    pairing_confidence: "sure",
    opinions: [1, 2, 3].map((coding) => ({
      coding_id: coding,
      item_id: 7,
      box: coding === 3 ? "B" : "A",
      same: "lou",
      line: line(53, "Lou is my stepfather."),
      item: { id: 7, name: "Lou", gender: coding === 3 ? "female" : "male" },
    })),
  },
  {
    id: 43,
    item_kind: "event",
    status: "disputed",
    coders: 4,
    not_coded: 2,
    people: [],
    line: line(60, "Mom died in 2003."),
    left_out_box: "B",
    choices_description: null,
    pairing_reason: "The mother's death.",
    pairing_confidence: "likely",
    opinions: [1, 2].map((coding) => ({
      coding_id: coding,
      item_id: 90 + coding,
      box: "A",
      same: "death",
      person_name: "Mara Reyes",
      line: line(60, "Mom died in 2003."),
      item: event({ kind: "death", dateTime: coding === 1 ? "2003-01-01" : "2003-06-01", datePrecision: coding === 1 ? "year" : "month", anxiety: null }),
    })),
  },
];

/** The cut's conversation as the server sends it to the (i): what Dana and
 * the coach said, lines 50 to 60, nothing any coder wrote (R-0977). */
const TALK = {
  count: 11,
  lines: Array.from({ length: 11 }, (_, at) => {
    const id = 50 + at;
    const said = [LONG, line(55, "It was tense there."), line(57, "I stayed out late.")].find((one) => one.statement_id === id);
    const client = id % 2 === 0 || !!said;
    return {
      id,
      number: at + 1,
      who: client ? "Dana" : "Coach",
      client,
      text: said?.text ?? (client ? `I remember line ${at + 1} well.` : `What happened next, after line ${at}?`),
    };
  }),
};

const cut = (ballot: string) => ({
  id: CUT,
  diagram_id: 1,
  sitting_id: 5,
  start_statement_id: 50,
  end_statement_id: 60,
  meeting_date: null,
  vote_opened_at: ballot === "open" ? "2026-11-16T00:00:00" : null,
  ratified_at: null,
  nudged_at: null,
  session: "A Sleep Problem",
  owner: "Dana",
  end_order: null,
  cut_day: null,
  started: true,
  agreement: null,
  ballot,
  vote_open_failed: false,
  pairing_agent: null,
});

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

/** Answers every request the review screens make, and keeps what was sent. */
async function review(page: Page, state: { ballot: string }): Promise<Sent[]> {
  const sent: Sent[] = [];
  await page.route("**/review/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/review/, "") + url.search;
    const body = request.postData() ? JSON.parse(request.postData()!) : null;
    const json = (answer: unknown, status = 200) => route.fulfill({ status, json: answer });
    if (request.method() !== "GET") sent.push({ method: request.method(), path, body });
    if (path === "/codings") return json({ id: 1 });
    if (path === "/tasks") return json({ task: null, done: [] });
    // the vote opens in the background: the answer says it is opening, and
    // the next read finds it open
    if (path === `/cuts/${CUT}` && request.method() === "PATCH") {
      state.ballot = body.vote_opened_at ? "open" : "built";
      return body.vote_opened_at ? json(cut("opening"), 202) : json(cut(state.ballot));
    }
    if (path === `/cuts/${CUT}`) return json(cut(state.ballot));
    if (path === `/cuts/${CUT}/lines`) return json(TALK);
    if (path.startsWith("/cuts")) return json([cut(state.ballot)]);
    if (path.startsWith("/items?"))
      return json(
        state.ballot === "open"
          ? ITEMS.map((one) => ({ ...one, pairing_reason: null, pairing_confidence: null }))
          : ITEMS.map(({ choices_description: _, ...one }) => one),
      );
    if (path === "/items" && body.opinions)
      return json({
        items: [{ ...ITEMS[0], opinions: ITEMS[0].opinions.filter((one) => one.item_id !== body.opinions[0].item_id) }, { ...ITEMS[0], id: 44, pairing_confidence: "sure", opinions: ITEMS[0].opinions.filter((one) => one.item_id === body.opinions[0].item_id) }],
        deleted: [],
      });
    if (path === "/items") {
      state.ballot = "building";
      return json({ ballot: "building" }, 202);
    }
    if (/^\/items\/\d+$/.test(path)) return json({ items: [], deleted: [] });
    const vote = /^\/items\/(\d+)\/vote$/.exec(path);
    if (vote && request.method() === "PUT") return json({ id: 1, review_item_id: Number(vote[1]), ...body });
    if (vote) return json({ id: 1 });
    if (path.startsWith("/turns"))
      return json({
        turns: [50, 60].map((id) => ({ id, sitting_id: 5 })),
        sittings: [{ id: 5, started: "2026-10-01T10:00:00" }],
      });
    if (path.startsWith("/agenda")) return json({ meeting_date: null, cut_ids: [CUT], flagged_rules: [] });
    return json([]);
  });
  return sent;
}

/** Nothing on the screen spills sideways or out of the card it sits in. */
async function holds(page: Page): Promise<void> {
  const out = await page.evaluate(() => {
    const wide = document.documentElement.scrollWidth > window.innerWidth;
    const spills = [...document.querySelectorAll("#ballot-screen .pv-card *")].filter((one) => {
      const box = one.getBoundingClientRect();
      const card = one.closest(".pv-card")!.getBoundingClientRect();
      return box.width > 0 && (box.left < card.left - 0.5 || box.right > card.right + 0.5);
    }).length;
    const bar = document.querySelector("#ballot-bar")!.getBoundingClientRect();
    return { wide, spills, barBottom: Math.round(bar.bottom), height: window.innerHeight };
  });
  expect(out.wide).toBe(false);
  expect(out.spills).toBe(0);
  expect(out.barBottom).toBe(out.height);
}

function errors(page: Page): string[] {
  const seen: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") seen.push(message.text());
  });
  page.on("pageerror", (error) => seen.push(error.message));
  return seen;
}

/** A reload or a pasted address abandons the reads the page had in flight,
 * which WebKit reports as failed loads and Chromium as failed fetches; only
 * those are let go. */
async function leave(seen: string[], go: () => Promise<unknown>): Promise<void> {
  const from = seen.length;
  await go();
  seen.push(...seen.splice(from).filter((one) => !/: (Load failed|Failed to fetch)$/.test(one)));
}

const caption = (page: Page) => page.locator("#ballot-caption");

/** The way Patrick reaches the ballot: Next meeting from the account menu, then the cut's "review the ballot". */
async function fromNextMeeting(page: Page): Promise<void> {
  await page.goto("/app/");
  await page.locator("#account").click();
  await page.locator(".sn-pane.in .sn-row", { hasText: "Next meeting" }).click();
  await page.locator(".tb-pairs").click();
}

/** Every entry of one kind on screen shows the same places, and each place is
 * accented in every card of that kind or in none (R-0967). */
async function samePlaces(page: Page): Promise<void> {
  const places = await page.evaluate(() =>
    [...document.querySelectorAll("#ballot-screen .pv-entry")].map((entry) => ({
      kind: entry.querySelector(".pv-tag")?.textContent ?? "",
      lit: [...entry.querySelectorAll(".pv-l1 > *, .pv-l2 > :not(.pv-arrow), .pv-l3 > *")].map((one) =>
        one.classList.contains("pv-diff"),
      ),
    })),
  );
  expect(places.length).toBeGreaterThan(1);
  for (const one of places)
    expect(one.lit).toEqual(places.find((other) => other.kind === one.kind)!.lit);
}

/** Scrolled to its end, the pairing's last line stands above the bar. */
async function clear(page: Page): Promise<void> {
  const gap = await page.evaluate(() => {
    const body = document.querySelector("#ballot-body")!;
    body.scrollTop = body.scrollHeight;
    const last = body.lastElementChild!.getBoundingClientRect();
    return document.querySelector("#ballot-bar")!.getBoundingClientRect().top - last.bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(0);
}

test.describe("the vote by pairing", () => {
  test.use({ storageState: stateFor("moves") });

  const list = (page: Page) => page.locator(".bl-list:not(.bl-how)");
  const rows = (page: Page) => list(page).locator(".bl-row:not([hidden])");

  // R-0981, R-0985, R-0965, R-0966, R-0967, R-0252
  test("steps with Back and Next, reaches any item through the count and its numbered list, opinions without names", async ({ page }) => {
    const seen = errors(page);
    await review(page, { ballot: "open" });
    await page.goto(`/app/vote/${CUT}`);
    await expect(page.locator("#title")).toHaveText("Ballot");
    await expect(caption(page)).toContainText("1 of 3 ▾");
    await expect(caption(page)).toContainText("3 open");
    await expect(caption(page)).not.toContainText(/now|unsure/);
    // no strip of dots: the picture's box above the figures is empty and flat
    await expect(page.locator("#ballot-view")).toBeEmpty();
    expect((await page.locator("#ballot-view").boundingBox())?.height ?? 0).toBe(0);
    // the conversation's order: the move, said first, then the stepfather, then the death
    await expect(page).toHaveURL(new RegExp(`/app/vote/${CUT}/41$`));
    const depth = await page.evaluate(() => history.length);
    await page.locator("#bl-next").click();
    await expect(caption(page)).toContainText("2 of 3 ▾");
    // a step changes the pairing in the address in place, and a reload comes back to it
    await expect(page).toHaveURL(new RegExp(`/app/vote/${CUT}/42$`));
    expect(await page.evaluate(() => history.length)).toBe(depth);
    await leave(seen, () => page.reload());
    await expect(caption(page)).toContainText("2 of 3 ▾");
    await expect(page.locator(".pv-tag").first()).toHaveText("person");
    // the name all agree on is plain; the gender they split on is accented in every card
    await expect(page.locator(".pv-l3 .chip.pv-diff")).toHaveText(["male", "female"]);
    await expect(page.locator(".pv-l2 .pv-diff")).toHaveCount(0);
    await samePlaces(page);
    await page.locator("#bl-prev").click();
    await expect(caption(page)).toContainText("1 of 3 ▾");

    // the count opens the list: the cut's name, one numbered row per item, this one lit
    await caption(page).getByText("1 of 3 ▾").click();
    await expect(list(page)).toBeVisible();
    await expect(list(page).locator(".bl-head")).toHaveText("A Sleep Problem");
    await expect(rows(page).locator(".pv-jy")).toHaveText(["1", "2", "3"]);
    await expect(list(page).locator(".bl-row.on .pv-jy")).toHaveText("1");
    // the search is not focused, so a phone's keyboard stays down
    expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
    await list(page).locator("input[type=search]").fill("2003");
    await expect(rows(page)).toHaveCount(1);
    await list(page).locator("input[type=search]").fill("zebra");
    await expect(list(page).locator(".none")).toBeVisible();
    await list(page).locator("input[type=search]").fill("");
    await rows(page).nth(2).click();
    await expect(list(page)).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/app/vote/${CUT}/43$`));
    await expect(caption(page)).toContainText("3 of 3 ▾");
    // a date given to the year and one given to the month, both estimates, read as the year
    await expect(page.locator(".pv-card")).not.toContainText(/Jan|Jun/);

    await page.locator("#bl-prev").click();
    await page.locator("#bl-prev").click();
    // the passage is cut to two lines; the rest is behind its (i)
    await expect(page.locator("#bl-quote.clip")).toBeVisible();
    // two coders said the same thing: four versions read as three boxes, each under its letter, each with its count
    await expect(page.locator(".pv-label")).toHaveText(["A", "B", "C"]);
    await expect(page.locator(".pv-label .pv-letter")).toHaveCount(3);
    await expect(page.locator("#ballot-body")).not.toContainText(/opinion \d/);
    await expect(page.locator(".pv-tag.pv-diff", { hasText: "2 events" })).toHaveCount(1);
    await expect(page.locator(".pv-card")).not.toContainText(/coder 1|ballot1|coders? (said|wrote)|no sure date|separate/);
    await expect(page.locator(".pv-card")).toContainText("no date yet");
    await expect(page.locator(".pv-diff", { hasText: "Lou Reyes" })).toBeVisible();
    // what a coder did not record keeps its place as an empty chip, on the shifts only
    const noted = page.locator(".pv-entry", { has: page.locator(".pv-tag", { hasText: "noted" }) });
    await expect(noted).toHaveCount(1);
    await expect(noted).not.toContainText("recorded");
    await samePlaces(page);
    await holds(page);
    await clear(page);
    // the bar's buttons are 44 pixels tall
    for (const one of await page.locator("#ballot-bar button").all())
      expect(Math.round((await one.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    expect(seen).toEqual([]);
    await page.screenshot({ path: test.info().outputPath("ballot.png") });
  });

  // R-0981, R-0985, R-0965
  test("a vote and taking it back, why asked only after a vote, and Done only once every item has one", async ({ page }) => {
    const seen = errors(page);
    const sent = await review(page, { ballot: "open" });
    await page.goto(`/app/vote/${CUT}/41`);
    await expect(page.locator("#bl-say")).toHaveCount(0);
    const opinion = page.locator(".opinion.pv[data-opinion]").first();
    await opinion.click();
    await expect(opinion).toHaveClass(/ on/);
    await expect(caption(page)).toContainText("2 open");
    await expect(page.locator("#bl-say")).toBeVisible();
    await page.locator(".opinion.pv[data-opinion]").first().click();
    await expect(page.locator(".opinion.pv.on")).toHaveCount(0);
    await expect(caption(page)).toContainText("3 open");
    await expect(page.locator("#bl-say")).toHaveCount(0);

    // a vote on every item: Next becomes Done, and Done opens the list saying the vote is in
    for (const at of [1, 2, 3]) {
      await expect(page.locator("#bl-next")).toHaveText("Next ›");
      await page.locator(".opinion.pv[data-opinion]").first().click();
      await expect(caption(page)).toContainText(`${3 - at} open`);
      if (at < 3) await page.locator("#bl-next").click();
    }
    await expect(page.locator("#bl-next")).toHaveText("Done");
    await page.locator("#bl-next").click();
    await expect(list(page).locator(".bl-note")).toHaveText("Your vote is in. You can change any choice until the meeting.");
    await expect(list(page).locator(".bl-check")).toHaveCount(3);

    const votes = sent.filter((one) => one.path.endsWith("/vote"));
    expect(votes.map((one) => one.method)).toEqual(["PUT", "DELETE", "PUT", "PUT", "PUT"]);
    expect(votes[0].path).toBe("/items/41/vote");
    expect(votes[0].body).toMatchObject({ choice: "opinion" });
    expect(seen).toEqual([]);
  });

  // R-0982
  test("LEFT OUT is an opinion of its own, and a tap on it is the drop choice, taken back either way", async ({ page }) => {
    const seen = errors(page);
    const sent = await review(page, { ballot: "open" });
    await page.goto(`/app/vote/${CUT}/42`);
    const out = page.locator(".opinion.pv-out");
    await expect(page.locator(".pv-label .pv-letter").last()).toHaveText("C");
    await expect(out.locator(".pv-tag")).toHaveText("left out");
    await expect(out.locator(".chip")).toHaveText("1 coder");
    await expect(page.locator("#ballot-body")).not.toContainText("left this out");
    await out.click();
    await expect(out).toHaveClass(/ on/);
    await expect(page.locator("#bl-drop")).toHaveClass(/ on/);
    await page.locator("#bl-drop").click();
    await expect(out).not.toHaveClass(/ on/);
    await expect(page.locator("#bl-drop")).not.toHaveClass(/ on/);
    await page.locator("#bl-drop").click();
    await expect(out).toHaveClass(/ on/);
    await out.click();
    await expect(page.locator("#bl-drop")).not.toHaveClass(/ on/);
    const votes = sent.filter((one) => one.path.endsWith("/vote"));
    expect(votes.map((one) => one.method)).toEqual(["PUT", "DELETE", "PUT", "DELETE"]);
    expect(votes[0].body).toMatchObject({ choice: "drop" });
    expect(seen).toEqual([]);
  });

  // R-0983
  test("the ? opens How to vote, and < puts it or the list away before it leaves the ballot", async ({ page }) => {
    const seen = errors(page);
    await review(page, { ballot: "open" });
    await page.goto(`/app/vote/${CUT}/41`);
    const help = page.locator(".titlerow .bl-help");
    const box = (await help.boundingBox())!;
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([44, 44]);
    const icon = (await help.locator("svg").boundingBox())!;
    expect([Math.round(icon.width), Math.round(icon.height)]).toEqual([24, 24]);
    await help.click();
    const how = page.locator(".bl-how");
    await expect(how.locator(".bl-head")).toHaveText("How to vote");
    await expect(how.locator(".bl-rule")).toHaveCount(7);
    await expect(how).toContainText("Tap the box you agree with. Tap it again to take it back.");
    await page.locator("#coding-back").click();
    await expect(how).toHaveCount(0);
    await expect(page.locator("#ballot-screen")).toBeVisible();
    await caption(page).getByText("1 of 3 ▾").click();
    await expect(list(page)).toBeVisible();
    await page.locator("#coding-back").click();
    await expect(list(page)).toHaveCount(0);
    await expect(page.locator("#ballot-screen")).toBeVisible();
    // with nothing open, < leaves the ballot, and the ? goes with it
    await page.locator("#coding-back").click();
    await expect(page.locator("#ballot-screen")).toBeHidden();
    await expect(help).toBeHidden();
    expect(seen).toEqual([]);
  });

  // R-0977, R-0975, R-0983
  test("an (i) on the passage and beside a box from another line opens the conversation there, only what was said", async ({ page }) => {
    const seen = errors(page);
    const sent = await review(page, { ballot: "open" });
    await page.goto(`/app/vote/${CUT}/41`);
    await expect(caption(page)).toContainText("1 of 3 ▾");
    await placed(page);
    // no words at rest: "open in transcript" is gone and the (i)s carry none
    const body = page.locator("#ballot-body");
    await expect(body).not.toContainText("open in transcript");
    const words = await body.evaluate((one) => {
      const count = (node: HTMLElement) => node.innerText.split(/\s+/).filter(Boolean).length;
      const bare = one.cloneNode(true) as HTMLElement;
      bare.querySelectorAll(".info").forEach((mark) => mark.remove());
      document.body.append(bare);
      const without = count(bare);
      bare.remove();
      return { with: count(one), without };
    });
    expect(words.with).toBe(words.without);

    // the passage's (i): the conversation at its line, outlined, in the chat's own bubbles
    await page.locator("#bl-quote .info").click();
    const card = page.locator(".ctx-card");
    await expect(card.locator(".ab-span")).toHaveText("line 3 of 11");
    // its line number starts where the cluster's about page starts its words
    const edge = await card.locator(".ab-span").evaluate((n) => {
      const about = document.createElement("div");
      about.className = "ss about";
      n.closest(".ctx-card")!.append(about);
      const side = parseFloat(getComputedStyle(about).paddingLeft);
      about.remove();
      return { at: n.getBoundingClientRect().left - n.closest(".ctx-card")!.getBoundingClientRect().left, side };
    });
    expect(edge.at).toBe(edge.side);
    await expect(card.locator(".ctx-box")).toHaveCount(0);
    await opened(page, 52);
    await card.locator(".cardx").click();
    await expect(page.locator(".ctx-clip")).toHaveCount(0);

    // the merged box's two (i)s, each opening its own line with the box on top, whole
    const mark = (id: number) => page.locator(`.ctx-is .info[data-line="${id}"]`);
    await mark(57).click();
    await expect(card.locator(".ab-span")).toHaveText("line 8 of 11");
    await expect(card.locator(".ctx-box .opinion")).toHaveCount(1);
    await expect(card.locator(".ctx-box .pv-words.clip")).toHaveCount(0);
    // the head holds the row written from the line opened, as its coder wrote it
    await expect(card.locator(".ctx-box")).toContainText("House was tense");
    await expect(card.locator(".ctx-box")).not.toContainText("Stress at the new house");
    await opened(page, 57);
    // the app's back arrow puts it away and stays on the pairing
    await page.locator("#coding-back").click();
    await expect(page.locator(".ctx-clip")).toHaveCount(0);
    await expect(caption(page)).toContainText("1 of 3 ▾");
    await mark(55).click();
    await expect(card.locator(".ab-span")).toHaveText("line 6 of 11");
    await expect(card.locator(".ctx-box")).toContainText("Stress at the new house");
    await expect(card.locator(".ctx-box")).not.toContainText("House was tense");
    await opened(page, 55);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({ path: test.info().outputPath(`context-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.keyboard.press("Escape");
    await expect(page.locator(".ctx-clip")).toHaveCount(0);

    // a tap on the box still picks it; the (i)s beside it never vote
    expect(sent.filter((one) => one.path.endsWith("/vote"))).toEqual([]);
    await page.locator(".opinion.pv").first().click();
    await expect(page.locator(".opinion.pv").first()).toHaveClass(/ on/);
    expect(seen).toEqual([]);
  });
});

/** The (i)s stand where the approved screen puts them: the passage's inside
 * it, its words stopping where its target begins; a box's 44 by 44 at the
 * right end of its label, outside the box, 8px clear of the box above, of its
 * own box and of the (i) beside it (R-0977). */
async function placed(page: Page): Promise<void> {
  const out = await page.evaluate(() => {
    const rect = (one: Element) => one.getBoundingClientRect();
    // where the words' room ends: the box less its right padding
    const words = (one: Element) => rect(one).right - parseFloat(getComputedStyle(one).paddingRight);
    const quote = document.querySelector("#bl-quote")!;
    const own = rect(quote.querySelector(".info")!);
    const marks = [...document.querySelectorAll(".ctx-is .info")].map((mark) => {
      const label = mark.closest(".pv-label")!;
      const box = rect(label.nextElementSibling!);
      const above = label.previousElementSibling?.classList.contains("opinion") ? rect(label.previousElementSibling) : null;
      const year = label.nextElementSibling!.querySelector(".pv-l1 > :last-child");
      const at = rect(mark);
      return {
        size: [Math.round(at.width), Math.round(at.height)],
        below: Math.round(box.top - at.bottom),
        over: above ? Math.round(at.top - above.bottom) : null,
        year: year ? at.bottom <= rect(year).top || at.left >= rect(year).right : true,
        left: at.left,
        right: at.right,
      };
    });
    return {
      passage: {
        size: [Math.round(own.width), Math.round(own.height)],
        inside: own.top >= rect(quote).top - 0.5 && own.right <= rect(quote).right + 0.5,
        words: words(quote.querySelector(".qt")!) <= own.left + 0.5,
      },
      marks,
    };
  });
  expect(out.passage).toEqual({ size: [44, 44], inside: true, words: true });
  expect(out.marks).toHaveLength(2);
  for (const one of out.marks) {
    expect(one.size).toEqual([44, 44]);
    expect(one.below).toBeGreaterThanOrEqual(8);
    if (one.over !== null) expect(one.over).toBeGreaterThanOrEqual(8);
    expect(one.year).toBe(true);
  }
  expect(Math.round(out.marks[1].left - out.marks[0].right)).toBe(8);
}

/** The conversation is up at line `id`: every line the person and the coach
 * said and nothing a coder wrote, in the chat's own bubbles, that line
 * outlined and whole in view under the head (R-0975, R-0977). */
async function opened(page: Page, id: number): Promise<void> {
  const card = page.locator(".ctx-card");
  await expect(card).toBeVisible();
  await expect(card.locator(".chat > .bub.line")).toHaveCount(TALK.lines.length);
  await expect(card.locator(".bub.said, .bub.sub, .did, .pv-words.clip")).toHaveCount(0);
  await expect(card.locator(".bub.line.user")).toHaveCount(TALK.lines.filter((one) => one.client).length);
  const sel = card.locator(".bub.line.sel");
  await expect(sel).toHaveAttribute("data-turn", String(id));
  await page.waitForTimeout(400);
  const seen = await sel.evaluate((one) => {
    const chat = one.closest(".chat")!.getBoundingClientRect();
    const at = one.getBoundingClientRect();
    return { outline: getComputedStyle(one).outlineStyle, inView: at.top >= chat.top && at.bottom <= chat.bottom };
  });
  expect(seen).toEqual({ outline: "solid", inView: true });
}

test.describe("Patrick's ballot before the vote opens", () => {
  test.use({ storageState: stateFor("moves") });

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

  // R-0980, R-0963, R-0972, R-0974, R-0987, R-0991, R-0994
  test("before the vote opens, Patrick checks the pairings on the ballot: join… and split…, the model's chip and reason, the unsure and agreed filters", async ({ page }) => {
    const seen = errors(page);
    const state = { ballot: "built" };
    const sent = await review(page, state);
    await fromNextMeeting(page);
    await expect(page.locator("#bl-join")).toBeVisible();
    await expect(page.locator("#bl-split")).toBeVisible();
    await expect(caption(page)).toContainText("1 unsure");
    // how sure the model was, in the title row; its reason is under the cited chat statement, and a tap on the chip opens nothing
    const why = page.locator(".titlerow .bl-why");
    await expect(why).toHaveText("unsure");
    // the item's unsure is the colour of the "1 unsure" figure, in light and in dark
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const paint = async (one: ReturnType<Page["locator"]>) =>
        one.evaluate((n) => [getComputedStyle(n).color, getComputedStyle(n).borderColor]);
      expect(await paint(why.locator(".tok"))).toEqual(await paint(caption(page).getByText("1 unsure")));
    }
    await page.emulateMedia({ colorScheme: "light" });
    const note = page.locator(".bl-card > .quote + .note");
    await expect(note).toHaveText(ITEMS[0].pairing_reason);
    expect(await note.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    await why.click();
    await expect(page.locator(".notes-card")).toHaveCount(0);

    // the list: the unsure and agreed filters, "open the vote to the coders" at its top
    await caption(page).getByText("1 unsure").click();
    const list = page.locator(".bl-list:not(.bl-how)");
    await expect(list.locator("[data-filter]")).toHaveText(["all", "open", "unsure", "agreed"]);
    await expect(list.locator(".bl-row:not([hidden])")).toHaveCount(1);
    await expect(list.locator(".bl-foot")).toHaveText("open the vote to the coders");
    await page.locator("#coding-back").click();

    // join… opens the join list; split… lists the entries and takes the one tapped out
    await page.locator("#bl-join").click();
    await expect(page.locator(".pv-jtop")).toContainText("Join with which pairing?");
    await page.locator(".fs-scrim:visible").click({ position: { x: 10, y: 10 } });
    await page.locator("#bl-split").click();
    await expect(page.locator("[data-split]").first()).toBeVisible();
    await page.locator("[data-split]").first().click();
    await expect.poll(() => sent.some((one) => one.method === "POST" && one.path === "/items")).toBe(true);
    // he stays on the item he was on
    await expect(page).toHaveURL(new RegExp(`/app/vote/${CUT}/41$`));

    // his own vote, then the vote opened from the list: the ballot is the coders' from here on
    await page.locator(".opinion.pv[data-opinion]").first().click();
    await expect(page.locator(".opinion.pv.on")).toHaveCount(1);
    await caption(page).getByText("1 of 3 ▾").click();
    await list.locator(".bl-foot").click();
    await expect.poll(() => sent.some((one) => one.method === "PATCH" && one.path === `/cuts/${CUT}`)).toBe(true);
    // R-0994: the open button leaves the ballot for Next meeting, which he enters the ballot from again
    await expect(page.locator(".tb-meet")).toBeVisible();
    await page.locator("#agenda-body .addbtn").click();
    await expect(page.locator("#bl-join")).toHaveCount(0);
    await expect(page.locator(".titlerow .bl-why")).toHaveCount(0);

    // R-0987: closed again from the same place in the list, his tools come back; then opened again
    await caption(page).getByText("1 of 3 ▾").click();
    const close = list.locator(".bl-foot");
    await expect(close).toHaveText("close the vote to the coders");
    expect(Math.min(...Object.values((await close.boundingBox())!).slice(2))).toBeGreaterThanOrEqual(44);
    await close.click();
    await expect.poll(() => sent.filter((one) => one.method === "PATCH").map((one) => one.body)).toEqual([
      { vote_opened_at: true },
      { vote_opened_at: false },
    ]);
    await expect(page.locator(".toast").filter({ hasText: "The vote is closed" })).toBeVisible();
    await expect(page.locator("#bl-join")).toBeVisible();
    await expect(page.locator("#bl-split")).toBeVisible();
    await expect(page.locator(".titlerow .bl-why")).toHaveText("unsure");
    await caption(page).getByText("1 of 3 ▾").click();
    await expect(list.locator("[data-filter]")).toHaveText(["all", "open", "unsure", "agreed"]);
    await list.locator(".bl-foot").filter({ hasText: "open the vote to the coders" }).click();
    await expect(page.locator(".tb-meet")).toBeVisible();
    await page.locator("#agenda-body .addbtn").click();
    await expect(page.locator("#bl-join")).toHaveCount(0);

    // R-0987, R-0980, R-0999: with the vote open, Next meeting's vote button takes him to the ballot, where he can close it
    await leave(seen, () => page.goto("/app/"));
    await page.locator("#account").click();
    await page.locator(".sn-pane.in .sn-row", { hasText: "Next meeting" }).click();
    await expect(page.locator(".tb-meet")).toBeVisible();
    await expect(page.locator("#agenda-body .tb-pairs")).toHaveCount(0);
    await page.locator("#agenda-body .addbtn").click();
    await caption(page).getByText(/ of 3 ▾/).click();
    await list.locator(".bl-foot").filter({ hasText: "close the vote to the coders" }).click();
    await expect(page.locator("#bl-join")).toBeVisible();
    expect(seen).toEqual([]);
    await page.screenshot({ path: test.info().outputPath("check.png") });
  });

  // R-0980, R-0254, R-0987, R-0992, R-0996
  test("once the vote is open, the admin's ballot draws none of the admin's marks", async ({ page }) => {
    const seen = errors(page);
    await review(page, { ballot: "open" });
    await page.goto(`/app/vote/${CUT}/41`);
    await expect(caption(page)).toContainText("1 of 3 ▾");
    await expect(page.locator("#bl-join, #bl-split, .titlerow .bl-why")).toHaveCount(0);
    await expect(caption(page)).not.toContainText("unsure");
    await expect(page.locator("#ballot-screen")).not.toContainText(ITEMS[0].pairing_reason);
    // R-0992, R-0996: the text on the choices under the cited chat statement, each box by the letter on its box
    const note = page.locator(".bl-card > .quote + .note");
    await expect(note).toHaveText("A has the move with anxiety up; B adds a noted move beside it. C has fights with Lou and no date.");
    await expect(note.locator(".pv-letter")).toHaveText(["A", "B", "C"]);
    const look = (one: ReturnType<Page["locator"]>) =>
      one.evaluate((n) => ["width", "height", "borderRadius", "backgroundColor", "color", "fontSize"].map((key) => getComputedStyle(n)[key as "color"]));
    const [, , round, fill, ink] = await look(page.locator(".pv-label .pv-letter").first());
    expect(await look(page.locator(".pv-label .pv-letter").first())).toEqual(["22px", "22px", round, fill, ink, "14px"]);
    expect(await look(note.locator(".pv-letter").first())).toEqual(["18px", "18px", round, fill, ink, "12px"]);
    await page.locator("#bl-next").click();
    await page.locator("#bl-next").click();
    await expect(page.locator(".bl-card .note")).toHaveCount(0);
    await caption(page).getByText("3 of 3 ▾").click();
    const list = page.locator(".bl-list:not(.bl-how)");
    await expect(list.locator("[data-filter]")).toHaveText(["all", "open"]);
    await expect(list.locator(".tok.mark")).toHaveCount(0);
    // R-0987: his one tool while the vote is open is closing it again
    await expect(list.locator(".bl-foot")).toHaveText("close the vote to the coders");
    expect(seen).toEqual([]);
  });

  // R-0963
  test("the home-screen card never covers the bar's buttons on the ballot before or after the vote opens", async ({ page }) => {
    test.skip(page.viewportSize()!.width > 1024, "the card shows only on a handheld");
    await page.addInitScript(() => Object.defineProperty(navigator, "maxTouchPoints", { get: () => 5 }));
    const state = { ballot: "built" };
    await review(page, state);
    for (const ballot of ["built", "open"]) {
      state.ballot = ballot;
      const address = `/app/vote/${CUT}/41`;
      await page.goto(address);
      await expect(page.locator("#ballot-bar .btn").first()).toBeVisible();
      if (!(await page.locator(".hs-card").isVisible())) await page.locator("#homescreen").click();
      await expect(page.locator(".hs-card")).toBeVisible();
      const covered = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>("#ballot-bar button")].filter((one) => {
          const box = one.getBoundingClientRect();
          const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return !one.contains(top);
        }).length,
      );
      expect(covered).toBe(0);
    }
  });
});
