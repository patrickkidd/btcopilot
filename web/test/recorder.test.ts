import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clipOf, lookOf, sendOn } from "../src/attachment";
import { KeptRecording } from "../src/keptrecording";
import { type Made, clock, ENDED, Ended, endedFor, kindFor, missedFrom, missedLine, leftFor, nameFor, optionsFor, Recorder, sheetFor } from "../src/recorder";
import { drafted } from "../src/recording";
import { Unsent } from "../src/unsent";
import { MemoryServer, MemoryShelf } from "./shelf";

vi.mock("../src/toast", () => ({ toast: vi.fn() }));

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
  const asked = recorder.record(() => expect.unreachable(), () => {});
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
  vi.stubGlobal("window", { setInterval: () => 1, clearInterval: () => {} });
  const recorder: Recorder = Object.assign(Object.create(Recorder.prototype), { sheet: { show } });
  const unsent = { about: { seconds: 65, missed: 0 } } as Unsent;
  void recorder.offer(unsent, false, () => {});
  void recorder.offer(unsent, true, () => {});
  const [[here], [elsewhere]] = show.mock.calls as [[string], [string]];
  expect(here).toContain("Stopped when the page reloaded");
  expect(elsewhere).toBe(here.replace('<span class="rc-v">Stopped when the page reloaded</span>', ""));
  expect(elsewhere).toContain("Recorded 1:05");
  vi.unstubAllGlobals();
});

// R-1055, R-1057, R-1068
it("offers Go on recording first and filled, above Keep and Discard, for one cut off without Stop alone", () => {
  const drawer = endedFor(725, 0, Ended.Reloaded, true);
  expect(drawer).toContain(
    '<div class="cf-btns"><button class="cf-go" type="button" data-act="go-on">Go on recording</button>' +
      '<button class="cf-no" type="button" data-act="keep">Keep</button>' +
      '<button class="cf-no" type="button" data-act="discard">Discard</button></div>',
  );
  expect(endedFor(725, 0, Ended.Lost)).not.toContain("Go on recording");
});

// R-1012
it("offers a recording cut off by a reload with the time recorded and why", () => {
  const drawer = endedFor(12, 0, Ended.Reloaded);
  expect(drawer).toContain("Recorded 0:12");
  expect(drawer).toContain("Stopped when the page reloaded");
  expect(drawer).toContain('data-act="keep">Keep<');
});

// R-1053
it("shows a pause by the title, the time in grey, an empty line in the place of the other, and Resume", () => {
  const [running, paused] = [sheetFor(725, 0, 62_500 - 725), sheetFor(725, 0, 62_500 - 725, true)];
  expect(running).toContain('<div class="cf-t">Recording</div><div class="rc-time">12:05</div>');
  expect(running).toContain('data-act="stop">Stop</button><button class="fs-new" type="button" data-act="pause">Pause</button>');
  expect(paused).toContain('<div class="cf-t">Recording paused</div><div class="rc-time still">12:05</div>');
  expect(paused).toContain('<p class="cf-p">&nbsp;</p>');
  expect(paused).toContain('data-act="stop">Stop</button><button class="fs-new" type="button" data-act="resume">Resume</button>');
});

// R-1061
it("says the time left under the time, in the warning colour in the last five minutes", () => {
  expect(leftFor(61_770)).toBe('<span class="rc-v rc-left">17:09:30 left</span>');
  expect(leftFor(301)).not.toContain("late");
  expect(leftFor(299)).toBe('<span class="rc-v rc-left late">4:59 left</span>');
});

class Media extends EventTarget {
  static isTypeSupported = () => true;
  mimeType = "audio/mp4";
  state = "inactive";
  start = () => void (this.state = "recording");
  pause = () => void (this.state = "paused");
  /** The sound since the last piece, handed over a moment after it is asked for. */
  rest = new Blob([]);
  requestData = () => {
    const data = this.rest;
    this.rest = new Blob([]);
    setTimeout(() => this.dispatchEvent(Object.assign(new Event("dataavailable"), { data })), 0);
  };
  resume = () => void (this.state = "recording");
  stop = () => {
    this.state = "inactive";
    this.dispatchEvent(new Event("stop"));
  };
}

describe("a recorder at work", () => {
  let shown: string[];
  let tracks: EventTarget[];
  let ticks: Map<number, () => void>;
  let page: { visibilityState: string };
  let goesOn: () => void;
  let recorder: Pick<Recorder, "record" | "stop" | "finish" | "offer" | "withdraw"> & { goOn(): Promise<void>; pause(): void; resume(): void; media: Media };
  let unsent: Unsent;
  let made: Promise<Made | null>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    ticks = new Map();
    let timers = 0;
    vi.stubGlobal("window", {
      setInterval: (tick: () => void) => (ticks.set(++timers, tick), timers),
      clearInterval: (id: number) => ticks.delete(id),
    });
    page = { visibilityState: "visible" };
    vi.stubGlobal("document", page);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => {
      const track = Object.assign(new EventTarget(), { stop: () => {} });
      tracks.push(track);
      return { getTracks: () => [track] };
    } } });
    vi.stubGlobal("MediaRecorder", Media);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    [shown, tracks, goesOn] = [[], [], vi.fn(() => unsent.goOn())];
    recorder = Object.assign(Object.create(Recorder.prototype), {
      media: null, lock: null, sheet: { up: true, show: (html: string) => void shown.push(html), lower: () => {}, panel: { querySelector: () => null } },
    });
    made = recorder.record((kind, started) => {
      const about = { kind, started, seconds: 0, missed: 0, diagram: 7 };
      return (unsent = new Unsent(new KeptRecording(async () => new MemoryShelf(), "ann", "r1", about)));
    }, () => goesOn());
    await new Promise((done) => setTimeout(done, 0));
    expect(shown).toHaveLength(1);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const later = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
  const talk = (seconds: number, bytes = 8000) => {
    for (let i = 0; i < seconds; i++) {
      later(1);
      recorder.media.dispatchEvent(Object.assign(new Event("dataavailable"), { data: new Blob([new Uint8Array(bytes)]) }));
    }
  };

  // R-1053
  it("leaves a pause out of the length and never counts it as time missed, and Stop works while paused", async () => {
    talk(12);
    recorder.pause();
    expect(shown.at(-1)).toContain("0:12");
    later(300);
    recorder.resume();
    expect(shown.at(-1)).toBe(shown.at(-2)!.replace("Recording paused", "Recording").replace(" still", "").replace("&nbsp;", "Recording carries on if the phone locks.").replaceAll("resume", "pause").replace("Resume", "Pause"));
    talk(3);
    expect([unsent.about.seconds, unsent.about.missed]).toEqual([15, 0]);
    recorder.pause();
    later(60);
    recorder.stop();
    expect((await made)!.keep).toBe(true);
    expect(unsent.about.seconds).toBe(15);
  });

  // R-1055
  it("hands over the sound since the last piece at Pause, to the server and the device, before the pause is reported", async () => {
    const server = new MemoryServer();
    vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
    vi.stubGlobal("fetch", server.fetch);
    const kept = vi.spyOn(unsent.kept, "add");
    void sendOn(unsent, async () => {});
    const settle = () => new Promise((done) => setTimeout(done, 20));
    talk(2, 1);
    await settle();
    recorder.media.rest = new Blob(["last"]);
    later(0.6);
    recorder.pause();
    await settle();
    expect(server.sound.get(1)).toMatch(/last$/);
    expect(kept).toHaveBeenCalledTimes(3);
    expect(unsent.about).toMatchObject({ seconds: 2.6, missed: 0 });
    expect(server.asked.at(-1)).toMatch(/^PUT/);
    later(10);
    unsent.beat();
    await settle();
    expect(server.asked.at(-1)).toMatch(/^PATCH/);
    expect(server.rows.get(1)!.seconds).toBe(2.6);
  });

  // R-1053, R-1055
  it("is stopped and kept when signing out while paused", async () => {
    talk(2);
    recorder.pause();
    expect(recorder.finish()).toBe(true);
    expect(await made).toEqual({ unsent, keep: true });
  });

  // R-1055, R-1057, R-1068
  it("goes on with one cut off: its time from where it stopped, the time away neither recorded nor missed, and Stop as ever", async () => {
    talk(12);
    recorder.stop();
    await made;
    later(3600);
    const goesOn = vi.fn(() => unsent.goOn());
    const offered = recorder.offer(unsent, false, goesOn);
    expect(shown.at(-1)).toBe(endedFor(12, 0, Ended.Reloaded, true));
    await recorder.goOn();
    expect(goesOn).toHaveBeenCalledOnce();
    expect(shown.at(-1)).toContain('<div class="cf-t">Recording</div><div class="rc-time">0:12</div>');
    talk(3);
    recorder.pause();
    later(60);
    recorder.resume();
    talk(1);
    expect(unsent.about).toMatchObject({ seconds: 16, missed: 0 });
    recorder.stop();
    expect(await offered).toEqual({ unsent, keep: true });
  });

  // R-1055, R-1057
  it("offers Go on recording at once when the microphone is lost, and it is one recording until Stop", async () => {
    talk(12);
    tracks[0].dispatchEvent(new Event("ended"));
    expect(shown.at(-1)).toBe(endedFor(12, 0, Ended.Lost, true));
    later(600);
    await recorder.goOn();
    expect(goesOn).toHaveBeenCalledOnce();
    expect(shown.at(-1)).toContain('<div class="cf-t">Recording</div><div class="rc-time">0:12</div>');
    talk(2);
    tracks[0].dispatchEvent(new Event("ended"));
    expect(recorder.media.state).toBe("recording");
    expect(unsent.about).toMatchObject({ seconds: 14, missed: 0 });
    recorder.stop();
    expect(await made).toEqual({ unsent, keep: true });
  });

  // R-1055, R-1057
  it("goes on telling the server while its drawer waits for an answer, only while the page is shown, and no longer once answered", async () => {
    const beat = vi.spyOn(unsent, "beat");
    const beats = () => {
      beat.mockClear();
      for (const tick of [...ticks.values()]) tick();
      return beat.mock.calls.length;
    };
    page.visibilityState = "hidden";
    expect(beats()).toBe(1);
    tracks[0].dispatchEvent(new Event("ended"));
    expect(beats()).toBe(0);
    page.visibilityState = "visible";
    expect(beats()).toBe(1);
    await recorder.goOn();
    expect(beats()).toBe(1);
    recorder.stop();
    await made;
    expect(beats()).toBe(0);
    void recorder.offer(unsent, true, () => {});
    expect(beats()).toBe(1);
    recorder.media = null!;
    recorder.withdraw(unsent);
    expect(beats()).toBe(0);
  });

  // R-1055, R-1061
  it("offers Keep and Discard alone after an error", () => {
    talk(12);
    recorder.media.dispatchEvent(new Event("error"));
    expect(shown.at(-1)).toBe(endedFor(12, 0, Ended.Broke));
  });

  // R-1055, R-1057
  it("leaves the offer as it was when the microphone is refused, and lets the microphone go when the offer went meanwhile", async () => {
    recorder.stop();
    await made;
    const goesOn = vi.fn();
    const offered = recorder.offer(unsent, true, goesOn);
    const before = shown.length;
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    let grant: (stream: unknown) => void = () => {};
    const getUserMedia = vi.fn(() => new Promise((done) => (grant = done)));
    getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    await recorder.goOn();
    expect([shown.length, goesOn.mock.calls.length]).toEqual([before, 0]);
    const asked = recorder.goOn();
    recorder.withdraw(unsent);
    expect(await offered).toBeNull();
    grant({ getTracks: () => [track] });
    await asked;
    expect([track.stop.mock.calls.length, goesOn.mock.calls.length]).toEqual([1, 0]);
  });

  // R-1061
  it("stops by itself at the longest a recording can be, says so, and offers Keep and Discard", () => {
    unsent.row = { ...new MemoryServer().begin(7, null), bytes_left: 40_000 };
    talk(4);
    expect(shown).toHaveLength(1);
    talk(1);
    expect(recorder.media.state).toBe("inactive");
    expect(shown.at(-1)).toBe(endedFor(5, 0, Ended.Full));
    expect(shown.at(-1)).toContain("Stopped at the longest a recording can be");
  });
});
