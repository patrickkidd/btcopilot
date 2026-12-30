import { expect, test, type Page } from "./fixtures";
import { need, sandboxOnly } from "./sandbox";

// The meeting's numbered list on its own, which takes the place of the
// agreement wire: a tap on any row, the journey the page takes to that row's
// card, and the figures held at the top while the page scrolls under them.
// Nothing here chooses, votes or ratifies, so the walk leaves the fixture as
// it found it.

/** Open the meeting on the cut that is on the table, the way the table walk
 * reaches it. */
async function meeting(page: Page): Promise<void> {
  // the dev server's live-reload socket never lets the network go idle, so the
  // page is ready once its title row is drawn
  await page.goto(need("table"), { waitUntil: "load" });
  await expect(page.locator(".titlerow")).toBeVisible();
  await page.waitForTimeout(1200);
  if (await page.locator("#task-screen").isVisible())
    await page.locator("#task-screen .addbtn").first().click();
  else {
    await page.locator("#account").click();
    await page.waitForTimeout(700);
    await page.locator(".sn-pane.in .sn-row", { hasText: "Next meeting" }).click();
  }
  await page.waitForTimeout(1200);
  if (!(await page.locator("#meeting-screen").isVisible())) {
    await page.locator(".tb-meet").first().click();
    await page.locator(".tb-run").first().click();
    await page.waitForTimeout(1500);
  }
  await expect(page.locator("#meeting-screen")).toBeVisible();
  await expect(page.locator('#meeting-key [data-list="all"]')).toBeVisible();
}

const list = (page: Page) => page.locator(".bl-list");

/** Open the numbered list from the figure under the title. */
async function opened(page: Page): Promise<void> {
  await page.locator('#meeting-key [data-list="all"]').click();
  await expect(list(page)).toBeVisible();
  await page.waitForTimeout(400);
}

/** The ids of the list's rows, in the order the list shows them. */
const rowIds = (page: Page) =>
  list(page)
    .locator("[data-go]")
    .evaluateAll((all) => all.map((d) => Number((d as HTMLElement).dataset.go)));

test.describe(() => {
  sandboxOnly("table");
  test.describe.configure({ timeout: 300_000 });

  // R-0320, R-0981
  test("every row of the meeting's list answers a tap, putting the room on that item", async ({ page }) => {
    await meeting(page);
    await opened(page);
    const ids = await rowIds(page);
    expect(ids.length).toBeGreaterThan(1);
    const silent: number[] = [];
    for (const id of ids) {
      const number = await list(page).locator(`[data-go="${id}"] .pv-jy`).textContent();
      await list(page).locator(`[data-go="${id}"]`).click();
      await page.waitForTimeout(500);
      // the list is put away and the figure names the item the room is on
      const on = await page.locator('#meeting-key [data-list="all"]').textContent();
      if ((await list(page).count()) || on !== `item ${number} ▾`) silent.push(id);
      await opened(page);
    }
    expect(silent).toEqual([]);
  });

  // R-0338, R-0981
  test("a tapped row takes the page to its card on a visible journey", async ({ page }) => {
    await meeting(page);
    await opened(page);
    const ids = await rowIds(page);
    // a row half way down the list, whose card is on the page with room
    // enough below it to come to rest under the band (the list and the page
    // are in one order, so the last row's card ends the page)
    const listed = await page
      .locator("#meeting-body [data-item]")
      .evaluateAll((all) => all.map((n) => Number((n as HTMLElement).dataset.item)));
    const id = ids.filter((one) => listed.includes(one))[Math.floor(ids.length / 2)];
    expect(id).toBeDefined();
    const steps = await page.evaluate(async (item) => {
      const scroller = document.querySelector("#meeting-screen .mscroll") as HTMLElement;
      scroller.scrollTop = 0;
      await new Promise((r) => requestAnimationFrame(r));
      const row = document.querySelector(`.bl-list [data-go="${item}"]`)!;
      const seen: number[] = [];
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const until = performance.now() + 800;
      while (performance.now() < until) {
        seen.push(Math.round(scroller.scrollTop));
        await new Promise((r) => requestAnimationFrame(r));
      }
      return seen;
    }, id!);
    const last = steps[steps.length - 1];
    expect(last).toBeGreaterThan(0);
    // it passed through the places in between rather than jumping there
    expect(new Set(steps.filter((s) => s > 0 && s < last)).size).toBeGreaterThanOrEqual(3);
    // and the card came to rest just under the band held at the top
    const gap = await page.evaluate((item) => {
      const card = document.querySelector(`#meeting-body [data-item="${item}"]`)!;
      const band = document.querySelector("#meeting-screen .mstick")!;
      return card.getBoundingClientRect().top - band.getBoundingClientRect().bottom;
    }, id!);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(24);
  });

  // R-0340, R-0981
  test("the figures that open the list stay at the top while the title scrolls away", async ({
    page,
  }) => {
    await meeting(page);
    const at = await page.evaluate(async () => {
      const scroller = document.querySelector("#meeting-screen .mscroll") as HTMLElement;
      scroller.scrollTop = Math.min(600, scroller.scrollHeight - scroller.clientHeight);
      await new Promise((r) => setTimeout(r, 300));
      const top = scroller.getBoundingClientRect().top;
      const band = document.querySelector("#meeting-screen .mstick")!;
      const first = document.querySelector("#meeting-body > *")!;
      return {
        scrolled: scroller.scrollTop,
        band: band.getBoundingClientRect().top - top,
        head: document.getElementById("meeting-stats")!.getBoundingClientRect().bottom - top,
        beneath: first.getBoundingClientRect().top < band.getBoundingClientRect().bottom,
        held: band.contains(document.querySelector('#meeting-key [data-list="all"]')),
        // no strip of dots: the picture's box above the figures is empty and flat;
        // the cards' own diagrams below draw circles of their own
        strip: document.getElementById("meeting-view")!.childElementCount,
        flat: document.getElementById("meeting-view")!.getBoundingClientRect().height,
      };
    });
    expect(at.scrolled).toBeGreaterThan(100);
    expect(Math.abs(at.band)).toBeLessThanOrEqual(1);
    expect(at.head).toBeLessThanOrEqual(1);
    expect(at.beneath).toBe(true);
    expect(at.held).toBe(true);
    expect(at.strip).toBe(0);
    expect(at.flat).toBe(0);
  });
});
