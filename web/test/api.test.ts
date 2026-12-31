import { afterEach, expect, it, vi } from "vitest";
import {
  call, changeRecording, cut, Dropped, Failed, join, openVote, PATIENCE_MS, RecordingState, say, scribe, split, turnId, unsentRecording, unvote,
} from "../src/api";
import { BallotState } from "../src/types";

const TURN = "0f3c9a2e41b84d6a9c5e7f1a2b3c4d5e";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** An answer that comes back after `ms`, or not at all once the page gives up. */
const answerAfter = (ms: number, json: unknown) =>
  vi.stubGlobal(
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise((done, fail) => {
        if (init.signal!.aborted) return fail(init.signal!.reason);
        const at = setTimeout(
          () => done(new Response(JSON.stringify(json), { status: 200, headers: { "Content-Type": "application/json" } })),
          ms,
        );
        init.signal!.addEventListener("abort", () => {
          clearTimeout(at);
          fail(new DOMException("The operation timed out.", "TimeoutError"));
        });
      }),
  );

// R-0869, R-0883
it("waits for a slow scribe past the page's minute, so what it wrote lands as written, not as not saved", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const written = { lines: [{ verb: "add", text: "Client" }], refused: [], made: [], choices: [] };

  answerAfter(84_000, written);
  const slow = scribe(4, 3, "Client has been sleeping badly since 2019");
  await vi.advanceTimersByTimeAsync(84_000);
  await expect(slow).resolves.toEqual(written);

  answerAfter(84_000, {});
  const other = cut(1).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await other).toBeInstanceOf(Failed);
});

// R-1022
it("ends a request nothing answers at its limit, or as soon as its caller drops it, though WebKit discards a joined signal", async () => {
  vi.useFakeTimers();
  // what WebKit leaves of a signal made by AbortSignal.any(): one that never fires
  vi.spyOn(AbortSignal, "any").mockImplementation(() => new AbortController().signal);
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  answerAfter(PATIENCE_MS * 2, {});
  const ended: unknown[] = [];
  const asked = (signal: AbortSignal) =>
    void unsentRecording(1, signal).catch((error: unknown) => ended.push(error));

  asked(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(PATIENCE_MS);
  expect(ended).toEqual([expect.any(Failed)]);

  const over = new AbortController();
  asked(over.signal);
  over.abort();
  await vi.advanceTimersByTimeAsync(0);
  asked(over.signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(ended.slice(1)).toEqual([expect.any(Dropped), expect.any(Dropped)]);
  expect(vi.getTimerCount()).toBe(0);
});

// R-0760
it("sends the browser's time zone with each message, so the coach's today is the person's", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  });
  await say(null, TURN, "My dad turns 70 tomorrow.");
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  expect(zone).toBeTruthy();
  expect(bodies).toEqual([{ statement: "My dad turns 70 tomorrow.", time_zone: zone, turn_id: TURN }]);
});

// R-0182
it("makes a new turn id in the server's own shape for each message", () => {
  const ids = [turnId(), turnId()];
  expect(ids[0]).toMatch(/^[0-9a-f]{32}$/);
  expect(ids[1]).not.toBe(ids[0]);
});

// R-0738
it("writes with the CSRF token of the newest answer, not the one the page was served with", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const sent: (string | null)[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers).get("X-CSRFToken"));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json", "X-CSRFToken": `fresh-${sent.length}` } });
  });
  await call("GET", "/timeline");
  await call("POST", "/diagrams", { name: "x" });
  await call("POST", "/diagrams", { name: "y" });
  expect(sent).toEqual(["served", "fresh-1", "fresh-2"]);
});

// R-0963, R-0965
it("splits, joins and takes a vote back on the routes the ballot by pairing names", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push(`${init.method} ${url} ${init.body ?? ""}`);
    return new Response('{"items": [], "deleted": []}', { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const entry = [{ coding_id: 3, item_id: 31 }];
  await split(2, entry);
  await join(9, entry);
  await unvote(9);
  expect(sent).toEqual([
    `POST /review/items ${JSON.stringify({ cut_id: 2, opinions: entry })}`,
    `PATCH /review/items/9 ${JSON.stringify({ opinions: entry })}`,
    "DELETE /review/items/9/vote ",
  ]);
});

// R-0994, R-0992
it("asks for the vote to open and reads back a cut whose vote is opening, and one whose opening failed", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const sent: string[] = [];
  const answers = [
    { id: 2, ballot: "opening", vote_open_failed: false },
    { id: 2, ballot: "built", vote_open_failed: true },
  ];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push(`${init.method} ${url} ${init.body ?? ""}`);
    return new Response(JSON.stringify(answers.shift()), { status: 202, headers: { "Content-Type": "application/json" } });
  });
  const opening = await openVote(2);
  expect(opening.ballot).toBe(BallotState.Opening);
  const read = await cut(2);
  expect([read.ballot, read.vote_open_failed]).toEqual([BallotState.Built, true]);
  expect(sent[0]).toBe(`PATCH /review/cuts/2 ${JSON.stringify({ vote_opened_at: true })}`);
});

// R-1055
it("sends Stop so that it outlives the page", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const fetched = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", fetched);
  await changeRecording(1, { state: RecordingState.Stopped });
  await changeRecording(1, { seconds: 20 });
  expect(fetched.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, false]);
});
