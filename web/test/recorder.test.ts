import { expect, it, vi } from "vitest";
import { clipOf, lookOf } from "../src/attachment";
import { clock, ENDED, Ended, endedFor, kindFor, missedFrom, missedLine, nameFor, optionsFor, rebuilt, Recorder } from "../src/recorder";
import { drafted } from "../src/recording";

// R-1012
it("asks for 64,000 bits per second of audio, the kind unchanged", () => {
  expect(optionsFor("audio/mp4")).toEqual({ mimeType: "audio/mp4", audioBitsPerSecond: 64_000 });
  expect(optionsFor("")).toEqual({ audioBitsPerSecond: 64_000 });
});

// R-1012
it("offers Keep and Discard with the time recorded and why, when the microphone ends early", () => {
  const drawer = endedFor(125, 0, Ended.Lost);
  expect(drawer).toContain("Recorded 2:05");
  expect(drawer).toContain("Stopped when the microphone was lost");
  expect(drawer).toContain('data-act="keep">Keep<');
  expect(drawer).toContain('data-act="discard">Discard<');
  expect(drawer).not.toContain("Missed");
});

// R-1012
it("records MP4 where the browser can, else WebM", () => {
  expect(kindFor((kind) => kind === "audio/mp4" || kind === "audio/webm")).toBe("audio/mp4");
  expect(kindFor((kind) => kind === "audio/webm")).toBe("audio/webm");
  expect(kindFor(() => false)).toBe("");
});

// R-1024
it("calls a recording by the day and time it started in the drawer and as its title, and only Recording in the box", () => {
  const started = new Date(2026, 11, 28, 13, 19).getTime();
  const about = { kind: "audio/webm", started, seconds: 5, missed: 0, diagram: 7, name: "Hartley family" };
  const file = rebuilt({ about, pieces: [new Blob(["sound"])] });
  expect(file.name).toBe(nameFor(new Date(started)));
  expect(file.name).toBe("28 Dec 1:19 PM");
  expect(lookOf(clipOf(file)).name).toBe("Recording");
  expect(drafted(file, []).title).toBe("28 Dec 1:19 PM");
});

// R-1024
it("is busy from asking for the microphone on, so nothing goes into the box meanwhile", async () => {
  let refuse: (why: DOMException) => void = () => {};
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise((_, no) => (refuse = no)) } });
  const recorder: Recorder = Object.assign(Object.create(Recorder.prototype), { sheet: { up: false }, media: null });
  expect(recorder.busy()).toBe(false);
  const asked = recorder.record({ diagram: 7, name: "Hartley family" }, () => {});
  expect(recorder.busy()).toBe(true);
  refuse(new DOMException("denied", "NotAllowedError"));
  await expect(asked).rejects.toThrow("denied");
  expect(recorder.busy()).toBe(false);
  vi.unstubAllGlobals();
});

// R-1012
it("shows the running time, the time missed while hidden, and why a recording stopped early, as values", () => {
  expect(clock(0)).toBe("0:00");
  expect(clock(35.7)).toBe("0:35");
  expect(clock(12 * 60 + 40)).toBe("12:40");
  expect(clock(3723)).toBe("1:02:03");
  expect(missedLine(22.4)).toBe("Missed 0:22 while this screen was hidden");
  expect(missedFrom([0, 1000, 2000, 3000])).toBe(0);
  expect(missedFrom([0, 1000, 2100, 25_000, 26_000])).toBeCloseTo(21.9);
  expect(ENDED[Ended.Lost]).toBe("Stopped when the microphone was lost");
});

// R-1012
it("offers a recording cut off by a reload with the time recorded, why, and the diagram it was made in when another is open", () => {
  const drawer = endedFor(12, 0, Ended.Reloaded);
  expect(drawer).toContain("Recorded 0:12");
  expect(drawer).toContain("Stopped when the page reloaded");
  expect(drawer).toContain('data-act="keep">Keep<');
  expect(drawer).not.toContain("Recorded in the diagram");
  expect(endedFor(12, 0, Ended.Reloaded, "Hartley family")).toContain("Recorded in the diagram Hartley family");
});
