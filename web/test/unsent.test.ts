import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Failed, RecordingState } from "../src/api";
import { sendOn } from "../src/attachment";
import { type About, KeptRecording } from "../src/keptrecording";
import { cut, MAX_BYTES, Unsent } from "../src/unsent";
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
    [sound],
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

const file = (size: number) =>
  unsentOf({ title: "Uncle.wav", size, stopped: true }, [new Blob([new Uint8Array(size).fill(65)])]);

// R-1022, R-1024
it("sends a picked file in pieces, and the ring shows the bytes the server holds of it", async () => {
  const unsent = file(9_000_000);
  const shares: number[] = [];
  while (!unsent.up()) {
    await unsent.step();
    shares.push(Math.round(unsent.share() * 100));
  }
  expect(shares).toEqual([0, 0, 44, 89, 100]);
  expect(server.rows.get(1)).toMatchObject({ file_name: "Uncle.wav", title: "Uncle", seconds: null, bytes: 9_000_000, pieces_held: 3 });
});

// R-1022
it("sends less at a time after a piece that did not get through, and more again once one does", async () => {
  const unsent = file(9_000_000);
  await unsent.step();
  await unsent.step();
  let lost = 2;
  server.fault = () => {
    if (lost-- > 0) throw new TypeError("Load failed");
    return null;
  };
  for (let i = 0; i < 2; i++) await expect(unsent.step()).rejects.toBeInstanceOf(Failed);
  const held: number[] = [];
  while (!unsent.up()) {
    await unsent.step();
    held.push(server.rows.get(1)!.bytes);
  }
  expect(held).toEqual([1_000_000, 3_000_000, 7_000_000, 9_000_000]);
});

// R-1061, R-1064
it("refuses a picked file over the size taken in the server's words, before any of it is sent", async () => {
  const unsent = unsentOf({ title: "Uncle.wav", size: MAX_BYTES + 1, stopped: true }, [new Blob(["RIFF"])]);
  await expect(unsent.step()).rejects.toMatchObject({ status: 413, said: expect.stringContaining("over 500 MB") });
  expect(server.asked).toEqual([]);
});

// R-1055, R-1061
it("keeps the server within ten seconds of the recording's length from the first piece on, and gives it the full length at Stop", async () => {
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  for (let i = 1; i <= 35; i++) {
    say(unsent, "a", i + 0.081);
    await settle();
    expect(i + 0.081 - server.rows.get(1)!.seconds!).toBeLessThan(10);
  }
  say(unsent, "a", 35.7);
  unsent.stop();
  while (!unsent.settled()) await unsent.step();
  expect(server.rows.get(1)!.seconds).toBe(35.7);
});

// R-1061
it("counts the time left from the bytes the server may still take and the rate this phone records at, evenly", () => {
  const unsent = unsentOf();
  expect(unsent.left(0)).toBe(62_500);
  unsent.row = { ...server.begin(7, null), bytes_left: 100_000 };
  const lefts: number[] = [];
  // 1,000 bytes a second, give or take
  for (let i = 1; i <= 60; i++) {
    unsent.add(new Blob([new Uint8Array(i % 2 ? 1010 : 990)]), i, 0, "audio/mp4");
    lefts.push(unsent.left(i));
  }
  expect(lefts[0]).toBeCloseTo(12.4, 0);
  expect(lefts[9]).toBeCloseTo(90, 0);
  const steps = lefts.slice(10).map((left, i) => lefts[i + 9] - left);
  expect(steps.every((step) => Math.abs(step - 1) < 0.001)).toBe(true);
});

// R-1053, R-1055, R-1061
it("goes on telling the server of a paused recording every ten seconds, its length standing still", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  say(unsent, "one", 4);
  await settle();
  const before = server.asked.length;
  for (let i = 0; i < 300; i++) {
    vi.setSystemTime(Date.now() + 1000);
    unsent.beat();
    if (i % 10 === 9) await settle();
  }
  const told = server.asked.slice(before);
  expect(told).toEqual(Array.from({ length: 30 }, () => "PATCH /recordings/1"));
  expect(server.rows.get(1)).toMatchObject({ seconds: 4, state: RecordingState.Recording });
  vi.useRealTimers();
});

// R-1055, R-1061
it("can still be sent when the server took less than was recorded: the sound past its limit is let go", async () => {
  const unsent = unsentOf();
  const sending = sendOn(unsent, wait);
  say(unsent, "one ");
  await settle();
  server.rows.get(1)!.bytes_left = 5;
  let refusals = 1;
  server.fault = (request) =>
    request.startsWith("PUT") && refusals-- > 0 ? new Response("over 500 MB", { status: 413 }) : null;
  say(unsent, "two ");
  say(unsent, "three");
  expect((await sending)!.status).toBe(413);
  unsent.stop();
  while (!unsent.settled()) await unsent.step();
  expect([server.sound.get(1), server.transcripts]).toEqual(["one two ", 1]);
});

const partsOf = (id: number) => server.rows.get(id)!.parts.map(({ part, bytes }) => [part, bytes]);

// R-1055, R-1057
it("goes on after a crash: the rest of the part cut off first, then a new part, then what is recorded into it, joined at Stop", async () => {
  Object.assign(server.begin(7, null), { title: "Talk", pieces_held: 1, bytes: 4 });
  server.sound.set(1, "one ");
  const unsent = unsentOf({ row: 1, seconds: 12 }, [new Blob(["one "]), new Blob(["two "])]);
  unsent.goOn();
  void sendOn(unsent, wait);
  say(unsent, "three ", 13);
  await settle();
  say(unsent, "four", 14);
  await settle();
  expect(server.asked).toEqual([
    "GET /recordings/1", "PATCH /recordings/1", "PUT /recordings/1/audio/2", "POST /recordings/1/parts", "PUT /recordings/1/audio/1", "PUT /recordings/1/audio/2",
  ]);
  expect([server.sound.get(1), partsOf(1), unsent.kept.parts]).toEqual(["one two three four", [[1, 8], [2, 10]], [1, 2]]);
  unsent.stop();
  while (!unsent.settled()) await unsent.step();
  expect(server.transcripts).toBe(1);
});

// R-1055, R-1057, R-1068
it("goes on with another device's recording, with none of its sound here, and counts the time left from all of it", async () => {
  const row = server.left(7, { seconds: 20, bytes: 200_000, bytes_left: 100_000 });
  const unsent = new Unsent(
    new KeptRecording(async () => new MemoryShelf(), "ann", "r1", { kind: "", started: 0, seconds: 20, missed: 0, diagram: 7, row: 1, parts: [] }),
  );
  unsent.row = row;
  expect(unsent.up()).toBe(true);
  unsent.goOn();
  void sendOn(unsent, wait);
  await settle();
  expect(partsOf(1)).toEqual([[1, 200_000], [2, 0]]);
  expect(unsent.left(20)).toBeCloseTo(10);
  say(unsent, "more", 21);
  await settle();
  expect([partsOf(1), server.rows.get(1)!.title]).toEqual([[[1, 200_000], [2, 4]], "28 Dec 1:19 PM"]);
});

// R-1055, R-1022
it("asks for a new part again when no answer came, and repairs a gap in it, neither skipping nor repeating sound", async () => {
  let lost = 1;
  server.mute = (request) => request.endsWith("/parts") && lost-- > 0;
  const unsent = unsentOf({ row: 1 });
  Object.assign(server.begin(7, null), { title: "Talk", pieces_held: 1, bytes: 4 });
  server.sound.set(1, "one ");
  unsent.goOn();
  void sendOn(unsent, wait);
  say(unsent, "two ");
  await settle();
  expect(partsOf(1)).toEqual([[1, 4], [2, 0], [3, 4]]);
  unsent.row = { ...unsent.row!, parts: [{ part: 3, pieces_held: 5, bytes: 0 }] };
  say(unsent, "three");
  await settle();
  expect(server.sound.get(1)).toBe("one two three");
});

// R-1055
it("sends its whole copy as a new recording when another device went on before all of this one's sound was in", async () => {
  const unsent = unsentOf();
  void sendOn(unsent, wait);
  say(unsent, "one ");
  await settle();
  await server.fetch("/app/recordings/1/parts", { method: "POST" });
  say(unsent, "two");
  await settle();
  expect([server.sound.get(1), server.sound.get(2), unsent.about.row]).toEqual(["one ", "one two", 2]);
});

// R-1055
it("sends its own part as a recording of its own when the one it goes on with was stopped elsewhere", async () => {
  server.left(7, { state: RecordingState.Transcribing });
  const unsent = unsentOf({ row: 1, seconds: 4, parts: [] }, []);
  unsent.goOn();
  void sendOn(unsent, wait);
  say(unsent, "more");
  await settle();
  expect([server.sound.get(1), server.sound.get(2), partsOf(2)]).toEqual(["made", "more", [[1, 4]]]);
});

// R-1053, R-1055
it("goes on telling the server of a paused recording whose newest part is up", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  Object.assign(server.begin(7, null), { title: "Talk", pieces_held: 1, bytes: 4, seconds: 4 });
  const unsent = unsentOf({ row: 1, seconds: 4 });
  unsent.goOn();
  void sendOn(unsent, wait);
  say(unsent, "two", 5);
  await settle();
  const before = server.asked.length;
  vi.setSystemTime(Date.now() + 11_000);
  unsent.beat();
  await settle();
  expect(server.asked.slice(before)).toEqual(["PATCH /recordings/1"]);
  vi.useRealTimers();
});

// R-1055, R-1057
it("tells the server of one offered here that another device made, without touching its length", async () => {
  const row = server.left(7, { seconds: 65 }, 125_000);
  const unsent = unsentOf({ row: 1, seconds: 60, parts: [] }, []);
  unsent.row = { ...row };
  unsent.alone = true;
  void sendOn(unsent, wait);
  await settle();
  expect(server.asked).toEqual([]);
  unsent.beat();
  await settle();
  expect(server.asked).toEqual(["PATCH /recordings/1"]);
  expect(server.now() - Date.parse(row.updated_at)).toBeLessThan(5000);
  expect(row).toMatchObject({ seconds: 65, title: "28 Dec 1:19 PM" });
  unsent.beat();
  await settle();
  expect(server.asked).toHaveLength(1);
});

// R-1055
it("says a recording is alive with an empty JSON object and nothing else, as the contract has it", async () => {
  const row = server.left(7, { seconds: 65 }, 60_000);
  const unsent = unsentOf({ row: 1, seconds: 65 }, []);
  Object.assign(unsent, { row: { ...row }, alone: true });
  const fetched = vi.fn(server.fetch);
  vi.stubGlobal("fetch", fetched);
  void sendOn(unsent, wait);
  unsent.beat();
  await settle();
  expect(fetched).toHaveBeenCalledOnce();
  const [url, init] = fetched.mock.calls[0];
  expect([url, init.method, init.body]).toEqual(["/app/recordings/1", "PATCH", "{}"]);
  expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
});

// R-1055
it("fails a test whose page sends what the contract does not take", async () => {
  server.left(7);
  const headers = { "Content-Type": "application/json" };
  const patch = (init: RequestInit) => server.fetch("/app/recordings/1", { method: "PATCH", ...init });
  await expect(patch({ headers })).rejects.toThrow("Against doc/API.md");
  await expect(patch({ body: "{}" })).rejects.toThrow("Against doc/API.md");
  await expect(patch({ headers, body: '{"alive": true}' })).rejects.toThrow("unknown alive");
  await expect(patch({ headers, body: '{"state": "recording"}' })).rejects.toThrow("only to stopped");
  expect((await patch({ headers, body: "{}" })).status).toBe(200);
});

// R-1059
it("sends nothing more for one that has expired while its sound is still here, and nothing breaks", async () => {
  server.left(7, { state: RecordingState.Expired });
  const cut = unsentOf({ row: 1, seconds: 4 }, [new Blob(["made"]), new Blob([" more"])]);
  let broke: unknown = null;
  void sendOn(cut, wait).catch((error: unknown) => (broke = error));
  await settle();
  cut.beat();
  await settle();
  expect([broke, server.asked]).toEqual([null, ["GET /recordings/1"]]);
  const stopped = unsentOf({ row: 1, seconds: 4, stopped: true }, [new Blob(["made"]), new Blob([" more"])]);
  await stopped.finish();
  expect([stopped.settled(), server.asked.filter((one) => !one.startsWith("GET"))]).toEqual([true, []]);
});

// R-1055, R-1059
it("sends what is recorded into an expired one, with the sound here before it, as a recording of its own", async () => {
  server.left(7, { state: RecordingState.Expired });
  const unsent = unsentOf({ row: 1, seconds: 4 }, [new Blob(["made"])]);
  const sending = sendOn(unsent, wait);
  await settle();
  unsent.goOn();
  say(unsent, " then", 5);
  await settle();
  unsent.stop();
  await sending;
  expect([server.sound.get(2), unsent.about.row]).toEqual(["made then", 2]);
});
