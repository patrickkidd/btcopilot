import { expect, it, vi } from "vitest";
import { clipOf, lookOf } from "../src/attachment";
import { KeptRecording } from "../src/keptrecording";
import { clock, ENDED, Ended, endedFor, kindFor, missedFrom, missedLine, nameFor, optionsFor, Recorder } from "../src/recorder";
import { drafted } from "../src/recording";
import { Unsent } from "../src/unsent";
import { MemoryShelf } from "./shelf";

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
  const about = { kind: "audio/webm", started, seconds: 5, missed: 0, diagram: 7 };
  const unsent = new Unsent(new KeptRecording(async () => new MemoryShelf(), "ann", "r1", about));
  expect(unsent.name).toBe(nameFor(new Date(started)));
  expect(unsent.name).toBe("28 Dec 1:19 PM");
  expect(lookOf(clipOf(unsent)).name).toBe("Recording");
  expect(drafted({ name: unsent.name, lastModified: started }, []).title).toBe("28 Dec 1:19 PM");
});

// R-1024
it("is busy from asking for the microphone on, so nothing goes into the box meanwhile", async () => {
  let refuse: (why: DOMException) => void = () => {};
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => new Promise((_, no) => (refuse = no)) } });
  const recorder: Recorder = Object.assign(Object.create(Recorder.prototype), { sheet: { up: false }, media: null });
  expect(recorder.busy()).toBe(false);
  const asked = recorder.record(() => expect.unreachable());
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

// R-1061
it("gives no reason on a device that did not make the recording, and leaves the rest of the drawer as it is", () => {
  const show = vi.fn();
  const recorder: Recorder = Object.assign(Object.create(Recorder.prototype), { sheet: { show } });
  const unsent = { about: { seconds: 65, missed: 0 } } as Unsent;
  void recorder.offer(unsent, false);
  void recorder.offer(unsent, true);
  const [[here], [elsewhere]] = show.mock.calls as [[string], [string]];
  expect(here).toContain("Stopped when the page reloaded");
  expect(elsewhere).toBe(here.replace('<span class="rc-v">Stopped when the page reloaded</span>', ""));
  expect(elsewhere).toContain("Recorded 1:05");
});

// R-1012
it("offers a recording cut off by a reload with the time recorded and why", () => {
  const drawer = endedFor(12, 0, Ended.Reloaded);
  expect(drawer).toContain("Recorded 0:12");
  expect(drawer).toContain("Stopped when the page reloaded");
  expect(drawer).toContain('data-act="keep">Keep<');
});
