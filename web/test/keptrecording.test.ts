import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { About } from "../src/keptrecording";
import { deviceShelf, UnsentDevice } from "../src/unsentdevice";
import { MemoryLocks, MemoryShelf } from "./shelf";

const about: About = { kind: "audio/mp4", started: 1000, seconds: 0, missed: 0, diagram: 7 };
const WORDS = ["one ", "two ", "three ", "four ", "five ", "six ", "seven ", "eight ", "nine ", "ten ", "eleven ", "twelve"];
const ALL = WORDS.join("");

let memory: MemoryShelf;
let warn: ReturnType<typeof vi.spyOn>;
const device = (who = "ann") => new UnsentDevice(who, async () => memory, new MemoryLocks().page());
const text = (parts: Blob[][]) => new Blob(parts.flat()).text();

beforeEach(() => {
  memory = new MemoryShelf();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function recorded(more: Partial<About> = {}, on = device()) {
  const kept = on.begin({ ...about, ...more });
  WORDS.forEach((word, i) => kept.add(new Blob([word]), i + 1, 0, "audio/mp4"));
  return kept;
}

const sound = new Uint8Array(9_000_000).map((_, i) => i % 251);

function picked() {
  const kept = device().begin({ ...about, title: "Uncle.wav", size: sound.length, stopped: true });
  kept.file(new Blob([sound]));
  return kept;
}

// R-1012, R-1055
it("finds a recording again after the page reloads, every piece in order, with the running time of the last", async () => {
  await recorded().written();
  const [found] = await device().all();
  expect(found.about).toEqual({ ...about, seconds: 12, since: expect.any(Number) });
  expect(await text(await found.sound())).toBe(ALL);
});

// R-1055, R-1056
it("keeps several apart, the oldest first, and never one person's among another's", async () => {
  await recorded({ started: 3000, diagram: 8 }).written();
  await recorded({ started: 2000 }).written();
  await recorded({}, device("bob")).written();
  expect((await device().all()).map((one) => one.about.started)).toEqual([2000, 3000]);
  const [older, newer] = await device().all();
  older.silence();
  await older.written();
  await device().clear(new Set());
  expect((await device().all()).map((one) => one.id)).toEqual([newer.id]);
  expect(await text(await (await device("bob").all())[0].sound())).toBe(ALL);
});

// R-1022
it("keeps a picked file's sound in pieces, and never brings back part of one", async () => {
  await picked().written();
  expect(memory.pieces()).toBe(3);
  const [found] = await device().all();
  expect(Buffer.compare(Buffer.from(await new Blob((await found.sound()).flat()).arrayBuffer()), Buffer.from(sound))).toBe(0);
  memory.kept.delete([...memory.kept.keys()].find((key) => key.endsWith(",0,2]"))!);
  expect(await found.sound()).toEqual([[]]);
});

// R-1055, R-1058
it("lets go of the sound alone once the server holds it, and keeps what is known of the recording", async () => {
  const kept = recorded();
  kept.mark({ row: 4 });
  kept.silence();
  kept.add(new Blob(["late"]), 13, 0, "audio/mp4");
  await kept.written();
  const [found] = await device().all();
  expect([await found.sound(), found.about.row, found.about.seconds]).toEqual([[[]], 4, 13]);
});

// R-1055
it("keeps the start of a recording with no gap when the device runs out of room", async () => {
  memory.room = 2;
  const kept = recorded();
  await kept.written();
  memory.room = Infinity;
  kept.add(new Blob(["late"]), 13, 0, "audio/mp4");
  const [found] = await device().all();
  expect(await text(await found.sound())).toBe("one two ");
  expect(warn).toHaveBeenCalledTimes(1);
});

// R-1055, R-1057
it("keeps each part a recorder that starts again makes apart from the others, across reloads", async () => {
  await recorded().written();
  const [back] = await device().all();
  expect(back.parts).toEqual([1]);
  back.goOn();
  back.mark({ parts: [1, 3] });
  back.add(new Blob(["then"]), 14, 0, "audio/mp4");
  await back.written();
  const [again] = await device().all();
  again.goOn();
  again.add(new Blob(["last"]), 15, 0, "audio/mp4");
  await again.written();
  const [found] = await device().all();
  expect(await Promise.all((await found.sound()).map((part) => new Blob(part).text()))).toEqual([ALL, "then", "last"]);
  expect([found.parts, found.about.seconds]).toEqual([[1, 3, null], 15]);
});

// R-1012
it("is gone from the device once sent, discarded or removed, and not before", async () => {
  const kept = recorded();
  await kept.written();
  expect(memory.pieces()).toBe(12);
  kept.forget();
  kept.mark({ row: 4 });
  await kept.written();
  expect(memory.kept.size).toBe(0);
});

// R-1012
it("goes on recording in memory when the device will not store it, and says so in the console", async () => {
  memory.refuse = true;
  await recorded().written();
  expect(warn.mock.calls[0][0]).toContain("The device does not keep the recording");
  const none = new UnsentDevice("ann", async () => {
    throw new DOMException("No storage on this device", "NotSupportedError");
  }, new MemoryLocks().page());
  await recorded({}, none).written();
  expect(await none.all()).toEqual([]);
});

// R-1056
it("deletes the storage an earlier build of the page left its recordings in", async () => {
  const deleted: string[] = [];
  const refusal = new DOMException("Private browsing", "InvalidStateError");
  vi.stubGlobal("indexedDB", {
    deleteDatabase: (name: string) => void deleted.push(name),
    open: () => {
      throw refusal;
    },
  });
  await expect(deviceShelf()).rejects.toBe(refusal);
  expect(deleted).toEqual(["recording", "recordings"]);
  vi.unstubAllGlobals();
});
