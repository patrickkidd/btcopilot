import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecordingState } from "../src/api";
import { sendOn } from "../src/attachment";
import { type About, KeptRecording } from "../src/keptrecording";
import { cut, Unsent } from "../src/unsent";
import { MemoryServer, MemoryShelf } from "./shelf";

let server: MemoryServer;
let waits: number[];

beforeEach(() => {
  server = new MemoryServer();
  waits = [];
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  vi.stubGlobal("fetch", server.fetch);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const unsentOf = (more: Partial<About> = {}, sound: Blob[] = []) =>
  new Unsent(
    new KeptRecording(async () => new MemoryShelf(), "ann", "r1", { kind: "audio/mp4", started: 0, seconds: 0, missed: 0, diagram: 7, ...more }),
    sound,
  );
const say = (unsent: Unsent, words: string, seconds = 1) => unsent.add(new Blob([words]), seconds, 0, "audio/mp4");
const wait = async (ms: number) => {
  waits.push(ms);
  await new Promise((done) => setTimeout(done, 0));
};
const settle = () => new Promise((done) => setTimeout(done, 20));

// R-1055
it("cuts the bytes the server does not hold out of the pieces, whatever their sizes", async () => {
  const parts = ["ab", "cde", "f", "ghij"].map((one) => new Blob([one]));
  expect(await cut(parts, 0, 99).text()).toBe("abcdefghij");
  expect(await cut(parts, 3, 4).text()).toBe("defg");
  expect(await cut(parts, 10, 4).text()).toBe("");
});

// R-1055
it("sends a recording as it is made, one request at a time, and tells its running time every ten seconds", async () => {
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  await settle();
  expect(server.asked).toEqual([]);
  for (let i = 1; i <= 21; i++) {
    say(unsent, `${i} `, i);
    await settle();
  }
  expect(server.sound.get(1)).toBe(Array.from({ length: 21 }, (_, i) => `${i + 1} `).join(""));
  expect(server.rows.get(1)).toMatchObject({ state: RecordingState.Recording, seconds: 21 });
  expect(server.asked.filter((one) => one.startsWith("PATCH"))).toHaveLength(3);
  expect(server.busiest).toBe(1);
});

// R-1055, R-1022
it("starts with no connection, and sends what waited together once it is back", async () => {
  let off = true;
  server.fault = () => {
    if (off) throw new TypeError("Load failed");
    return null;
  };
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  for (const word of ["one ", "two ", "three"]) say(unsent, word);
  await settle();
  expect(waits.length).toBeGreaterThan(1);
  off = false;
  await settle();
  expect(server.sound.get(1)).toBe("one two three");
  expect(server.asked.filter((one) => one.startsWith("PUT"))).toHaveLength(1);
});

// R-1055
it("neither skips nor repeats sound when an answer never arrives, or the server holds less than it said", async () => {
  let lost = 1;
  server.mute = (request) => request.startsWith("PUT") && lost-- > 0;
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  say(unsent, "one ");
  await settle();
  say(unsent, "two ");
  await settle();
  // the server came back from a crash without the last piece
  Object.assign(server.rows.get(1)!, { pieces_held: 1, bytes: 4 });
  server.sound.set(1, "one ");
  say(unsent, "three");
  await settle();
  expect(server.sound.get(1)).toBe("one two three");
});

// R-1055
it("keeps recording through a 401, and goes on once signed in again", async () => {
  let out = true;
  server.fault = () => (out ? new Response("Unauthorized", { status: 401 }) : null);
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  say(unsent, "one ");
  await settle();
  out = false;
  await settle();
  expect(server.sound.get(1)).toBe("one ");
});

// R-1055, R-1064
it("stops sending on a refusal, while the recording goes on and all of it is still here", async () => {
  server.fault = (request) => (request.startsWith("PUT") ? new Response("over 500 MB", { status: 413 }) : null);
  const unsent = unsentOf();
  const sending = sendOn(unsent, wait);
  say(unsent, "one ");
  await sending;
  say(unsent, "two");
  expect([waits, unsent.up(), unsent.whole()]).toEqual([[], false, true]);
  server.fault = () => null;
  unsent.stop();
  await unsent.finish();
  expect(server.sound.get(1)).toBe("one two");
});

// R-1055
it("sends its whole copy as a new recording when another device stopped it before all of this one's sound was in", async () => {
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  say(unsent, "one ");
  await settle();
  server.rows.get(1)!.state = RecordingState.Transcribing;
  say(unsent, "two");
  await settle();
  expect([...server.sound.values()]).toEqual(["one ", "one two"]);
  expect(unsent.about.row).toBe(2);
});

// R-1055
it("sends on after a crash from the bytes the server holds, though the phone cut its pieces otherwise", async () => {
  Object.assign(server.begin(7, null), { pieces_held: 2, bytes: 5 });
  server.sound.set(1, "one t");
  const unsent = unsentOf({ row: 1, stopped: true }, [new Blob(["one "]), new Blob(["two "]), new Blob(["three"])]);
  await unsent.finish();
  expect([server.sound.get(1), server.transcripts]).toEqual(["one two three", 1]);
});
