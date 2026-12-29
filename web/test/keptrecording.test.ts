import { expect, it, vi } from "vitest";
import { type About, KeptRecording } from "../src/keptrecording";
import { rebuilt } from "../src/recorder";
import { MemoryShelf } from "./shelf";

const about: About = {
  kind: "audio/mp4",
  started: new Date(2026, 10, 21, 14, 5).getTime(),
  seconds: 0,
  missed: 0,
  diagram: 7,
  name: "Hartley family",
};

const piece = (text: string) => new Blob([text], { type: "audio/mp4" });

function recorded(memory = new MemoryShelf()) {
  const kept = new KeptRecording(async () => memory);
  kept.begin(about);
  ["one ", "two ", "three ", "four ", "five ", "six ", "seven ", "eight ", "nine ", "ten ", "eleven ", "twelve"].forEach(
    (text, i) => kept.add(piece(text), i + 1, 0, "audio/mp4"),
  );
  return { kept, memory };
}

const sound = new Uint8Array(9_000_000).map((_, i) => i % 251);

function picked(memory = new MemoryShelf()) {
  const kept = new KeptRecording(async () => memory);
  const file = new File([sound], "Uncle.wav", { type: "audio/mp4", lastModified: about.started });
  kept.begin({ ...about, title: file.name, upload: "u1" }, file);
  return { kept, memory };
}

const text = (pieces: Blob[]) => new Blob(pieces).text();

// R-1012
it("keeps every piece of sound in order, with the running time of the last", async () => {
  const { kept } = recorded();
  const found = await kept.find();
  expect(await text(found!.pieces)).toBe("one two three four five six seven eight nine ten eleven twelve");
  expect(found!.about).toEqual({ ...about, seconds: 12 });
});

// R-1012
it("finds the recording again after the page reloads, from the device's storage alone", async () => {
  const { kept, memory } = recorded();
  await kept.written();
  const found = await new KeptRecording(async () => memory).find();
  expect(found!.about.name).toBe("Hartley family");
  expect(found!.about.diagram).toBe(7);
  expect(found!.pieces).toHaveLength(12);
});

// R-1012
it("rebuilds on Keep the same bytes, kind and name Stop would have given", async () => {
  const { kept, memory } = recorded();
  await kept.written();
  const file = rebuilt((await new KeptRecording(async () => memory).find())!);
  expect(await file.text()).toBe("one two three four five six seven eight nine ten eleven twelve");
  expect(file.type).toBe("audio/mp4");
  expect(file.name).toBe("21 Nov 2:05 PM");
  expect(file.lastModified).toBe(about.started);
});

// R-1022
it("keeps the upload and its transcript with the recording, and finds them after a reload", async () => {
  const { kept, memory } = recorded();
  kept.mark({ upload: "u1" });
  expect([kept.holds("u1"), kept.holds("u2")]).toEqual([true, false]);
  kept.mark({ transcript: "t1", attached: 5000 });
  await kept.written();
  const page = new KeptRecording(async () => memory);
  const found = (await page.find())!;
  expect(found.about).toEqual({ ...about, seconds: 12, upload: "u1", transcript: "t1", attached: 5000 });
  expect(found.pieces).toHaveLength(12);
  expect([page.holds("u1"), page.elsewhere(7), page.elsewhere(8)]).toEqual([true, false, true]);
  page.forget();
  expect([await page.find(), page.holds("u1")]).toEqual([null, false]);
});

// R-1022
it("keeps a picked file as it keeps a recording: its sound in pieces, under its own name and date", async () => {
  const { kept, memory } = picked();
  await kept.written();
  const file = rebuilt((await new KeptRecording(async () => memory).find())!);
  expect([file.name, file.type, file.lastModified]).toEqual(["Uncle.wav", "audio/mp4", about.started]);
  expect(Buffer.compare(Buffer.from(await file.arrayBuffer()), Buffer.from(sound))).toBe(0);
  expect(memory.kept.size).toBe(4);
});

// R-1022
it("never brings back part of a picked file, and leaves none of it on the device", async () => {
  const { kept, memory } = picked();
  await kept.written();
  memory.kept.delete(2);
  expect(await new KeptRecording(async () => memory).find()).toBeNull();
  expect(memory.kept.size).toBe(0);
});

// R-1022
it("carries on with the transcript alone when the device had no room for the sound", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const memory = new MemoryShelf();
  memory.room = 2;
  const { kept } = picked(memory);
  await kept.written();
  expect([kept.holds("u1"), kept.last("u1")]).toEqual([false, true]);
  kept.mark({ transcript: "t1" });
  await kept.written();
  const found = (await new KeptRecording(async () => memory).find())!;
  expect([found.about.transcript, found.pieces, memory.kept.size]).toEqual(["t1", [], 1]);
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});

// R-1022
it("leaves nothing on the device of one let go, even when only part of it had been stored", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const memory = new MemoryShelf();
  memory.room = 2;
  const { kept } = picked(memory);
  await kept.written();
  expect(memory.kept.size).toBe(3);
  kept.forget();
  await kept.written();
  expect(memory.kept.size).toBe(0);
  warn.mockRestore();
});

// R-1012
it("is removed once its message is sent, or the person discards it, and not before", async () => {
  const { kept, memory } = recorded();
  await kept.written();
  expect(memory.kept.size).toBe(13);
  kept.forget();
  expect(await kept.find()).toBeNull();
  expect(memory.kept.size).toBe(0);
});

// R-1012
it("keeps one recording at a time: a new one takes the old one's place", async () => {
  const { kept } = recorded();
  kept.begin({ ...about, started: about.started + 60_000 });
  expect(await kept.find()).toBeNull();
  kept.add(piece("again"), 1, 0, "audio/mp4");
  const found = await kept.find();
  expect(await text(found!.pieces)).toBe("again");
  expect(found!.about.started).toBe(about.started + 60_000);
});

// R-1012
it("goes on recording in memory when the device will not store it, and says so in the console", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const memory = new MemoryShelf();
  memory.refuse = true;
  const { kept } = recorded(memory);
  await kept.written();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toContain("kept in memory only");
  expect(await kept.find()).toBeNull();
  const none = new KeptRecording(async () => {
    throw new DOMException("No storage on this device", "NotSupportedError");
  });
  none.begin(about);
  none.add(piece("one"), 1, 0, "audio/mp4");
  await none.written();
  expect(warn).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});
