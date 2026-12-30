import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { said } from "../src/api";
import { Kind, ROW, UNNAMED, Wait } from "../src/attachedrow";
import {
  ask,
  Attachment,
  type Clip,
  clipOf,
  dropsOn,
  GIVE_UP_MS,
  heard,
  MENU,
  fileChip,
  isAudio,
  KINDS,
  kindOf,
  kindSent,
  lookOf,
  type Means,
  nameOf,
  Patience,
  Picked,
  readSheet,
  Stage,
  transcript,
  voicesOf,
} from "../src/attachment";
import { type About, KeptRecording } from "../src/keptrecording";
import { drafted, pickList, Who } from "../src/recording";
import { store } from "../src/store";
import type { Person } from "../src/types";
import { Unsent } from "../src/unsent";
import { UnsentDevice } from "../src/unsentdevice";
import { toast } from "../src/toast";
import { MemoryLocks, MemoryServer, MemoryShelf } from "./shelf";

vi.mock("../src/toast", () => ({ toast: vi.fn() }));

const pdf = () => new File(["%PDF"], "Mom's letter.pdf", { type: "application/pdf" });

// R-0828
it("keeps the one file for the next message, and sends it once", () => {
  const box = new Picked();
  expect(box.take()).toBeNull();
  box.pick(pdf());
  expect(box.file!.name).toBe("Mom's letter.pdf");
  expect(box.take()!.name).toBe("Mom's letter.pdf");
  expect(box.file).toBeNull();
  expect(box.take()).toBeNull();
});

// R-0828
it("sends the words, the time zone and the file as one form", () => {
  const form = said("Here is her letter", "America/Anchorage", "0f3c9a2e41b84d6a9c5e7f1a2b3c4d5e", pdf());
  expect(form.get("statement")).toBe("Here is her letter");
  expect(form.get("time_zone")).toBe("America/Anchorage");
  expect(form.get("turn_id")).toBe("0f3c9a2e41b84d6a9c5e7f1a2b3c4d5e");
  expect((form.get("file") as File).name).toBe("Mom's letter.pdf");
});

// R-0829, R-0830
it("shows the file's name still while it is read, and once read a chip that opens what the coach read", () => {
  const reading = fileChip("Mom's letter.pdf");
  expect(reading).toContain('class="chip file reading"');
  expect(reading).toContain("disabled");
  expect(reading).toContain("Mom&#39;s letter.pdf");
  const read = fileChip("Mom's letter.pdf", "Dear Ann,");
  expect(read).not.toContain("reading");
  expect(read).not.toContain("disabled");
  const untaken = fileChip("Mom's letter.pdf", null, true);
  expect(untaken).toContain('class="chip file untaken"');
  expect(untaken).toContain("disabled");
  expect(readSheet("<b>.md", "1 < 2")).toContain("1 &lt; 2");
  expect(readSheet("<b>.md", "1 < 2")).toContain("&lt;b&gt;.md");
});

const memo = () => new File(["audio"], "Talk with Uncle Gerald.m4a", { type: "audio/mp4" });

const about = (more: Partial<About> = {}): About => ({
  kind: "audio/mp4", started: new Date(2026, 11, 28, 13, 19).getTime(), seconds: 150, missed: 0, diagram: 7, stopped: true, ...more,
});

/** A stopped recording with this sound, made in the app unless `file` is one picked. */
const clipFor = (file: File | null, more: Partial<About> = {}, sound: Blob[] = [file ?? new Blob(["audio"])]) => {
  const picked = file ? { title: file.name, size: file.size, started: file.lastModified } : {};
  return clipOf(new Unsent(new KeptRecording(async () => new MemoryShelf(), "ann", "r1", about({ ...picked, ...more })), [sound]));
};

const rowOf = (more: Partial<api.UnsentRecording> = {}) =>
  Object.assign(new MemoryServer().begin(7, null), more);

// R-1007
it("lets the iPhone's Files picker choose a recording by its file ending, any audio type still allowed", () => {
  const kinds = KINDS.split(",");
  for (const kind of [
    ".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".opus", ".wma", ".amr", ".aif", ".aiff", ".caf", ".qta",
    "audio/*",
  ])
    expect(kinds).toContain(kind);
});

// R-1010, R-1011
it("takes a recording through the same picker as any other document", () => {
  for (const kind of [".pdf", ".txt", ".m4a", ".mp3", "audio/*"]) expect(KINDS.split(",")).toContain(kind);
  expect(isAudio(memo())).toBe(true);
  expect(isAudio(new File(["a"], "Voice 014.M4A"))).toBe(true);
  expect(isAudio(pdf())).toBe(false);
});

// R-1010, R-1024, R-1062
it("draws where a picked recording has got under its own name: one ring, the speakers to name, then its length", () => {
  const clip = clipFor(memo());
  clip.unsent.row = rowOf({ bytes: 2 });
  expect(lookOf(clip)).toMatchObject({ name: "Talk with Uncle Gerald", sent: 0.4, say: "Uploading" });
  expect(lookOf(clip).doing).toBeUndefined();
  clip.stage = Stage.Transcribing;
  expect(lookOf(clip)).toMatchObject({ sent: 1, held: false, say: "Transcribing" });
  clip.held = true;
  expect(lookOf(clip)).toMatchObject({ sent: 1, held: true, say: "Waiting for a connection" });
  Object.assign(clip, { stage: Stage.Naming, held: false, seconds: 46 * 60 + 10, voices: [{}, {}] });
  expect(lookOf(clip).values).toBe(UNNAMED);
  expect(lookOf(clip).opens).toBe("Recording, 2 speakers not named yet. Say who each speaker is");
  clip.stage = Stage.Named;
  expect(lookOf(clip).values).toBe('<span class="att-v">46 min</span>');
  clip.stage = Stage.Failed;
  expect(lookOf(clip)).toMatchObject({ out: true, again: true });
  clip.stage = Stage.Silent;
  expect(lookOf(clip)).toMatchObject({ out: true, instead: "No speech", name: "Talk with Uncle Gerald" });
  expect(lookOf(clip).again).toBeUndefined();
  expect(lookOf(clip).values).toBeUndefined();
});

// R-1025
it("names a recording made in the app only once it is sent: its title then is its day and time, never shown in the box", () => {
  const clip = Object.assign(clipFor(null), { stage: Stage.Named, seconds: 720, voices: [{}, {}] });
  expect(lookOf(clip).name).toBe("Recording");
  expect(lookOf(clip).instead).toBe("");
  expect(drafted({ name: clip.unsent.name, lastModified: 0 }, []).title).toBe("28 Dec 1:19 PM");
});

// R-1034
it("greys the chip's outline with its mark when the recording is refused or has no speech, and draws its mark at 20px", () => {
  const clip = Object.assign(clipFor(memo()), { seconds: 720, voices: [{}, {}] });
  for (const stage of [Stage.Failed, Stage.Silent, Stage.Expired]) expect(lookOf({ ...clip, stage }).out).toBe(true);
  expect(lookOf({ ...clip, stage: Stage.Named }).out).toBeFalsy();
  const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
  expect(theme).toContain(".field > .attached.out { border-color: var(--line); }");
  expect(theme).toContain(".att-kind { width: 20px; height: 20px;");
});

// R-1025, R-1022
it("says Waiting beside the ring while a recording waits to try again, a picked file too, so the ring never stands alone", () => {
  for (const made of [true, false]) {
    const clip = Object.assign(clipFor(made ? null : memo()), { held: true });
    expect(lookOf(clip).doing).toBe("Waiting\u2026");
    clip.stage = Stage.Transcribing;
    expect(lookOf(clip).doing).toBe("Waiting\u2026");
  }
});

// R-1034
it("draws a recording in the box as one chip in the sent file chip's look, its mark and its length side by side", () => {
  const clip = Object.assign(clipFor(null), { stage: Stage.Named, seconds: 720, voices: [{}, {}] });
  const look = lookOf(clip);
  expect([look.doing ?? look.instead ?? look.name, look.values]).toEqual(["", '<span class="att-v">12 min</span>']);
  const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
  expect(theme).toContain(".field > .attached { grid-area: slot; justify-self: start; display: flex; align-items: center; max-width: calc(100% - 8px); height: 34px; margin: 4px; border: 1px solid var(--data); border-radius: 17px; }");
  expect(theme).toContain(".att-name:empty + .att-vals { margin-left: 0; }");
});

// R-1023, R-1024, R-1025
it("draws no name, date, time or count in the box for a recording made in the app, only what it is doing", () => {
  const words = (html: string) => html.replace(/<[^>]*>/g, "").trim();
  expect(words(ROW)).toBe("×");
  const clip = Object.assign(clipFor(null), { seconds: 720, voices: [{}, {}] });
  const drawn = Object.values(Stage).flatMap((stage) =>
    [false, true].map((held) => {
      const look = lookOf({ ...clip, stage, held });
      return [look.doing ?? look.instead ?? look.name, words(look.values ?? "")];
    }),
  );
  expect(new Set(drawn.map((one) => one.join(" | ")))).toEqual(
    new Set([
      "Uploading\u2026 | ",
      "Transcribing\u2026 | ",
      "Waiting\u2026 | ",
      " | ",
      "No speech | ",
      "Expired | ",
      " | ?",
      " | 12 min",
    ]),
  );
});

// R-1024
it("puts a mark before the title of what was sent, a recording's whatever its title", () => {
  const talk: api.Heard = { recording: 12, title: "28 Dec 1:19 PM" };
  expect([kindSent(talk), kindSent(pdf())]).toEqual([Kind.Recording, Kind.Page]);
  const [recording, page] = [fileChip(talk.title, null, false, kindSent(talk)), fileChip("Mom's letter.pdf")];
  const mark = (chip: string) => chip.match(/<svg class="att-kind".*?<\/svg>(?=<span>)/)![0];
  expect(mark(recording)).not.toBe(mark(page));
});

// R-0828, R-1011, R-1024
it("marks a recording, a photo and a document apart by the file's name", () => {
  const named = (name: string, type = "") => kindOf({ name, type });
  expect([named("a.M4A"), named("talk", "audio/mp4"), named("b.HEIC"), named("c.pdf"), named("d.txt")]).toEqual([
    Kind.Recording, Kind.Recording, Kind.Photo, Kind.Page, Kind.Page,
  ]);
});

// R-1011
it("sends a recording as its id, in the form a file goes in", () => {
  const form = said("This is the talk with my uncle", "America/Phoenix", "7a1e2c3d4b5f60718293a4b5c6d7e8f9", {
    recording: 12,
    title: "Talk with Uncle Gerald",
  });
  expect(form.get("file")).toBeNull();
  expect(form.get("turn_id")).toBe("7a1e2c3d4b5f60718293a4b5c6d7e8f9");
  expect(form.get("recording")).toBe("12");
  expect(nameOf(memo())).toBe("Talk with Uncle Gerald.m4a");
});

// R-1015
it("offers recording in the app first, then a file already made", () => {
  expect(MENU.indexOf("Record a conversation")).toBeGreaterThan(-1);
  expect(MENU.indexOf("Record a conversation")).toBeLessThan(MENU.indexOf("Choose a file"));
});

const silent = (): never => {
  throw new TypeError("Load failed");
};
const broke = () => new Response("KeyError", { status: 500 });
const serve = (server: MemoryServer) => {
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible", querySelector: () => ({ content: "served" }) }));
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {} }));
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("fetch", server.fetch);
};

/** The page stood in for: every wait taken at once on a clock of its own. */
class Stand implements Means {
  waits: number[] = [];
  looks: ReturnType<typeof lookOf>[] = [];
  refusals: string[] = [];
  unready = 0;
  gone = false;
  open = true;

  constructor(
    private readonly clip: Clip,
    private readonly away: (wait: number) => void = () => {},
  ) {}

  live = () => this.open;
  draw = () => void this.looks.push(lookOf(this.clip));
  ask = (clip: Clip) => api.unsentRecording(clip.unsent.row!.id);
  refused = (error: api.Failed) => void this.refusals.push(error.said);
  left = () => void (this.gone = true);
  pause = async (ms: number) => {
    this.waits.push(ms);
    vi.setSystemTime(Date.now() + ms);
    this.away(this.waits.length);
  };
  ready = async () => void this.unready++;

  /** What the box said, each once in turn. */
  get said(): string[] {
    return this.looks.map((one) => one.say).filter((say, i, all) => say !== all[i - 1]);
  }
}

describe("a stopped recording on its way to its transcript", () => {
  let server: MemoryServer;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    server = new MemoryServer();
    serve(server);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Fails the first `times` requests that match, each as `how` says. */
  const failing = (match: RegExp, times: number, how: () => Response) => {
    let left = times;
    server.fault = (request) => (match.test(request) && left-- > 0 ? how() : null);
  };

  // R-1055, R-1022
  it("goes to the server, is stopped, and is read until its transcript is in, one request after the other", async () => {
    const clip = clipFor(null);
    const means = new Stand(clip);
    expect(await transcript(clip, means)).toMatchObject({ state: "transcribed", price: 0.01, seconds: 150 });
    expect(server.asked).toEqual([
      "POST /recordings", "PATCH /recordings/1", "PUT /recordings/1/audio/1", "PATCH /recordings/1", "GET /recordings/1",
    ]);
    expect(server.sound.get(1)).toBe("audio");
    expect(server.rows.get(1)).toMatchObject({ title: "28 Dec 1:19 PM", recorded_on: "2026-12-28", file_name: null });
    expect(means.said).toEqual(["Uploading", "Transcribing"]);
    expect(server.busiest).toBe(1);
  });

  // R-1022, R-1062
  it("holds the ring where it stood while the upload waits, and says transcribing once all the sound is up", async () => {
    const clip = clipFor(memo());
    failing(/PUT/, 1, silent);
    const means = new Stand(clip);
    await transcript(clip, means);
    expect(means.said).toEqual(["Uploading", "Waiting for a connection", "Transcribing"]);
    expect(means.looks.every((look) => look.sent === (look.say === "Transcribing" ? 1 : 0))).toBe(true);
    expect(means.unready).toBe(1);
    expect(server.sound.get(1)).toBe("audio");
  });

  // R-1022
  it("asks on through failed requests, waiting longer each time up to thirty seconds, and never shows a failure", async () => {
    const clip = clipFor(null);
    failing(/GET/, 7, silent);
    const means = new Stand(clip);
    expect(await transcript(clip, means)).not.toBeNull();
    expect(means.waits).toEqual([3000, 6000, 12_000, 24_000, 30_000, 30_000, 30_000]);
    expect(server.transcripts).toBe(1);
  });

  // R-1022
  it("shows no failure for a connection lost for hours, before or after Stop", async () => {
    for (const match of [/POST|PUT/, /GET/]) {
      const clip = clipFor(null);
      failing(match, 1000, silent);
      const means = new Stand(clip);
      expect(await transcript(clip, means)).not.toBeNull();
      expect(means.said).not.toContain("Could not be transcribed");
    }
  });

  // R-1022
  it("shows no failure for a phone locked or away between two of the server's errors", async () => {
    const clip = clipFor(null);
    failing(/GET/, 3, broke);
    const means = new Stand(clip, () => vi.setSystemTime(Date.now() + 3_600_000));
    expect(await transcript(clip, means)).not.toBeNull();
  });

  // R-1022
  it("says so once the server has answered nothing but errors for fifteen minutes, and Try again asks for the same transcript", async () => {
    const clip = clipFor(null);
    const began = Date.now();
    failing(/GET/, Infinity, broke);
    expect(await transcript(clip, new Stand(clip))).toBeNull();
    expect(clip.stage).toBe(Stage.Failed);
    expect(Date.now() - began).toBeGreaterThanOrEqual(GIVE_UP_MS);
    expect(Date.now() - began).toBeLessThan(GIVE_UP_MS + 60_000);
    server.fault = () => null;
    clip.unsent.again();
    expect(await transcript(clip, new Stand(clip))).not.toBeNull();
    expect(server.transcripts).toBe(1);
  });

  // R-1022
  it("counts the server's errors from its last good answer", () => {
    const patience = new Patience();
    let now = 0;
    const err = () => patience.failed({ silent: false }, (now += 60_000));
    for (let i = 0; i < 14; i++) expect(err()).not.toBeNull();
    patience.answered();
    for (let i = 0; i < 15; i++) expect(err()).not.toBeNull();
    expect(err()).toBeNull();
  });

  // R-1022
  it("says so at once when the transcription failed, and Try again starts a new transcript of the sound the server holds", async () => {
    const clip = clipFor(null, { voices: [{ label: "A", said: "", suggestion: null }] });
    server.transcribed = false;
    const means = new Stand(clip, () => (server.rows.get(1)!.state = api.RecordingState.Failed));
    expect(await transcript(clip, means)).toBeNull();
    expect(lookOf(clip)).toMatchObject({ out: true, again: true, say: "Could not be transcribed" });
    expect([clip.voices, clip.unsent.about.voices]).toEqual([[], undefined]);
    server.transcribed = true;
    clip.unsent.again();
    expect(await transcript(clip, new Stand(clip))).not.toBeNull();
    expect(server.transcripts).toBe(2);
    expect(server.asked.filter((one) => one.startsWith("PUT"))).toHaveLength(1);
  });

  // R-1022
  it("reads the row when Stop gets no answer, and never starts a second transcript", async () => {
    const clip = clipFor(null);
    let stops = 0;
    server.mute = (request) => request.startsWith("PATCH") && ++stops === 2;
    expect(await transcript(clip, new Stand(clip))).not.toBeNull();
    expect(server.transcripts).toBe(1);
    expect(server.asked.filter((one) => one.startsWith("PATCH"))).toHaveLength(2);
  });

  // R-1022
  it("tries again by itself, with no round arrow, when Stop's answer was lost and the sending then failed", async () => {
    const clip = clipFor(null);
    let stops = 0;
    server.mute = (request) => {
      if (!request.startsWith("PATCH") || ++stops !== 2) return false;
      server.rows.get(1)!.state = api.RecordingState.Failed;
      return true;
    };
    const means = new Stand(clip);
    expect(await transcript(clip, means)).not.toBeNull();
    expect(means.said).not.toContain("Could not be transcribed");
    expect([server.transcripts, means.waits.length]).toEqual([2, 2]);
  });

  // R-1022, R-1057
  it("tries again by itself after the page closed before Stop was answered and the sending failed, until the rules give up", async () => {
    const clip = clipFor(null);
    let stops = 0;
    server.mute = (request) => {
      if (!request.startsWith("PATCH") || ++stops !== 2) return false;
      server.rows.get(1)!.state = api.RecordingState.Failed;
      return true;
    };
    const closing = new Stand(clip, () => (closing.open = false));
    expect(await transcript(clip, closing)).toBeNull();
    const reopened = () => clipFor(null, clip.unsent.about, []);
    server.fault = (request) => (request.startsWith("PATCH") ? broke() : null);
    const gave = reopened();
    const giving = new Stand(gave);
    expect(await transcript(gave, giving)).toBeNull();
    expect([giving.waits.length > 5, gave.stage]).toEqual([true, Stage.Failed]);
    server.fault = () => null;
    const done = clipFor(null, gave.unsent.about, []);
    const said = new Stand(done);
    expect(await transcript(done, said)).toBeNull();
    expect([said.waits, done.stage, server.transcripts]).toEqual([[], Stage.Failed, 1]);
    const back = reopened();
    const means = new Stand(back);
    expect(await transcript(back, means)).not.toBeNull();
    expect(means.said).not.toContain("Could not be transcribed");
    expect(server.transcripts).toBe(2);
  });

  // R-1022
  it("waits while the server is still sending it on, begun by a Stop that got no answer", async () => {
    const clip = clipFor(null, { row: 1 }, []);
    server.begin(7, null).state = api.RecordingState.Stopped;
    const means = new Stand(clip, (n) => n === 3 && (server.rows.get(1)!.state = api.RecordingState.Transcribing));
    expect(await transcript(clip, means)).not.toBeNull();
    expect(means.waits).toEqual([3000, 3000, 3000]);
    expect(means.said).toEqual(["Transcribing"]);
    expect(server.transcripts).toBe(0);
  });

  // R-1022
  it("asks a service that refuses the sending ever less often", async () => {
    const clip = clipFor(null);
    failing(/PATCH/, Infinity, broke);
    clip.unsent.row = Object.assign(server.begin(7, null), { title: "Talk", bytes: 5, pieces_held: 1 });
    expect(await transcript(clip, new Stand(clip))).toBeNull();
    expect(server.asked.length).toBeLessThan(15);
  });

  // R-1022
  it("asks anew at once when the page is shown or the connection returns, though the browser never ends the request before", async () => {
    const hung = new Promise<never>(() => {});
    const clip = clipFor(null, { row: 1 }, []);
    clip.unsent.row = Object.assign(server.begin(7, null), { state: api.RecordingState.Transcribing });
    const asked = vi.spyOn(api, "unsentRecording").mockReturnValueOnce(hung).mockReturnValueOnce(hung);
    asked.mockResolvedValue(rowOf({ state: api.RecordingState.Transcribed }));
    const means = Object.assign(new Stand(clip), { ask });
    const told = transcript(clip, means);
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    window.dispatchEvent(new Event("online"));
    expect(await told).toMatchObject({ state: "transcribed" });
    expect(asked.mock.calls.map(([, over]) => over!.aborted)).toEqual([true, true, true]);
    expect(means.waits).toEqual([]);
  });

  // R-1022, R-1064
  it("takes a refusal in the 400s as final at once, with the server's words, and tries again only after 408, 429 or an error", async () => {
    const clip = clipFor(memo());
    failing(/PUT/, 1, () => new Response("over 500 MB", { status: 413 }));
    const means = new Stand(clip);
    expect(await transcript(clip, means)).toBeNull();
    expect([means.refusals, means.waits]).toEqual([["over 500 MB"], []]);
    expect(lookOf(clip)).toMatchObject({ out: true, again: true });
    for (const status of [408, 429, 503]) {
      const later = clipFor(memo());
      failing(/PUT/, 1, () => new Response("later", { status }));
      const busy = new Stand(later);
      expect(await transcript(later, busy)).not.toBeNull();
      expect([busy.waits[0], busy.refusals]).toEqual([3000, []]);
    }
  });

  // R-1022, R-1057
  it("carries on after a reload from its row: the sound still to go, or the transcript under way", async () => {
    Object.assign(server.begin(7, null), { title: "Talk", bytes: 3, pieces_held: 1 });
    server.sound.set(1, "aud");
    const cut = clipFor(null, { row: 1 });
    expect(await transcript(cut, new Stand(cut))).not.toBeNull();
    expect(server.sound.get(1)).toBe("audio");
    const back = clipFor(null, { row: 1 }, []);
    server.asked = [];
    expect(await transcript(back, new Stand(back))).not.toBeNull();
    expect([server.asked, server.transcripts]).toEqual([["GET /recordings/1"], 1]);
  });

  // R-1022
  it("leaves the box when it is no longer on the server and none of its sound is here: it was sent, or removed elsewhere", async () => {
    const clip = clipFor(null, { row: 9, going: true }, []);
    const means = new Stand(clip);
    expect(await transcript(clip, means)).toBeNull();
    expect([means.gone, means.refusals]).toEqual([true, []]);
  });

  // R-1055
  it("never drops one the server no longer has while its sound is still here: Try again sends all of it as a new one", async () => {
    const clip = clipFor(null, { row: 9 });
    const means = new Stand(clip);
    expect(await transcript(clip, means)).toBeNull();
    expect([means.gone, clip.stage]).toEqual([false, Stage.Failed]);
    clip.unsent.again();
    expect(await transcript(clip, new Stand(clip))).not.toBeNull();
    expect([...server.sound.values()]).toEqual(["audio"]);
  });

  // R-1022
  it("stops once the recording is out of the box", async () => {
    const clip = clipFor(null);
    failing(/GET/, Infinity, silent);
    const means = new Stand(clip, () => (means.open = false));
    expect(await transcript(clip, means)).toBeNull();
    expect(means.waits).toHaveLength(1);
    expect(clip.stage).toBe(Stage.Transcribing);
  });

  // R-1035, R-1022
  it("names every speaker with a stand-in when the suggestions fail or never come, skipping a number a person has", async () => {
    const clip = clipFor(memo());
    clip.utterances = [
      { speaker: "B", text: "Where were you born?" },
      { speaker: "A", text: "Galway." },
      { speaker: "B", text: "When?" },
    ];
    const people = [{ id: 4, name: "Person", last_name: "1" }] as Person[];
    const stand = (name: string) => ({ who: api.SuggestedWho.NewPerson, person_id: null, name, because: null, said_by: null, stand_in: true });
    const expected = {
      voices: [
        { label: "B", said: "Where were you born?", suggestion: stand("Person 2") },
        { label: "A", said: "Galway.", suggestion: stand("Person 3") },
      ],
      unnamed: null,
      heard: [],
    };
    for (const how of [broke, silent]) {
      server.fault = how;
      expect(await voicesOf(clip, people)).toEqual(expected);
    }
    const draft = drafted(memo(), expected.voices);
    expect(draft.chosen.get("B")).toEqual({ who: Who.New, name: "Person 2", last: "", stand: true });
    expect([...draft.suggested]).toEqual(["B", "A"]);
  });
});

describe("a transcribed recording after the page reloads", () => {
  const gerald = { id: 5, name: "Gerald", last_name: "Whitlock" } as Person;
  const voices: api.Suggested[] = [
    { label: "A", said: "Where were you born?", suggestion: null },
    { label: "B", said: "Galway.", suggestion: { who: api.SuggestedWho.Person, person_id: 5, name: null, because: "Thank you, Gerald", said_by: "A", stand_in: false } },
  ];
  const talk = () =>
    rowOf({ state: api.RecordingState.Transcribed, seconds: 150, price: 0.01, utterances: voices.map(({ label, said }) => ({ speaker: label, text: said })) });
  let asked = 0;
  let answer: object;

  beforeEach(() => {
    asked = 0;
    answer = { voices, unnamed_person_ids: [], names_heard: [] };
    vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
    vi.stubGlobal("fetch", async () => {
      asked += 1;
      return Response.json(answer);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** What a page opened anew finds of what this one kept, its sound gone. */
  async function reloaded(more: Partial<About>): Promise<Clip> {
    const shelf = new MemoryShelf();
    const locks = new MemoryLocks().page();
    const before = new UnsentDevice("ann", async () => shelf, locks).begin(about({ row: 9 }));
    before.mark(more);
    await before.written();
    const [found] = await new UnsentDevice("ann", async () => shelf, locks).all();
    return clipOf(new Unsent(found, await found.sound()));
  }

  // R-1022
  it("asks who each speaker seems to be once, and never again after a reload", async () => {
    const first = clipFor(memo());
    const kept: Partial<About> = {};
    await heard(first, talk(), [gerald], (fresh) => Object.assign(kept, fresh));
    expect([asked, kept.voices, first.price]).toEqual([1, voices, 0.01]);
    const back = await reloaded(kept);
    await heard(back, talk(), [gerald], () => {});
    expect([asked, back.voices, back.stage]).toEqual([1, voices, Stage.Naming]);
  });

  // R-1035, R-1022
  it("keeps every suggestion, a stand-in too, who has no name and the names heard, across a reload", async () => {
    const stand = { who: api.SuggestedWho.NewPerson, person_id: null, name: "Person 1", because: null, said_by: null, stand_in: true };
    answer = { voices: [voices[1], { label: "A", said: "Where were you born?", suggestion: stand }], unnamed_person_ids: [3], names_heard: ["Tomas Reyes"] };
    const kept: Partial<About> = {};
    await heard(clipFor(memo()), talk(), [gerald], (fresh) => Object.assign(kept, fresh));
    const back = await reloaded(kept);
    await heard(back, talk(), [gerald], () => {});
    expect(back.draft!.chosen.get("A")).toEqual({ who: Who.New, name: "Person 1", last: "", stand: true });
    expect(back.draft!.chosen.get("B")).toEqual({ who: Who.Person, id: 5 });
    expect([...back.draft!.suggested]).toEqual(["B", "A"]);
    expect(back.draft!.unnamed).toEqual([3]);
    expect(back.draft!.heard).toEqual(["Tomas Reyes"]);
  });

  // R-1022
  it("comes back with the names chosen, its title and date, saved or not", async () => {
    const draft = drafted(memo(), voices);
    draft.chosen.set("A", { who: Who.Clinician, name: "" });
    Object.assign(draft, { title: "Talk with Gerald", date: "2026-11-02" });
    const unsaved = await reloaded({ voices, draft });
    await heard(unsaved, talk(), [gerald], () => {});
    expect([unsaved.stage, unsaved.draft]).toEqual([Stage.Naming, draft]);
    const saved = { voices: { A: { clinician: true as const }, B: { person_id: 5 } }, title: "Talk with Gerald", date: "2026-11-02" };
    const named = await reloaded({ voices, draft, saved });
    await heard(named, talk(), [gerald], () => {});
    expect([named.stage, named.saved]).toEqual([Stage.Named, saved]);
    // made in the app, it is named only once it is sent
    expect(lookOf(named).name).toBe("Recording");
  });

  // R-1008
  it("reads the diagram again once the speakers are suggested, so the person the server made for it is listed as You", async () => {
    const clip = clipFor(memo());
    const own = { id: 1, name: "User", last_name: null } as Person;
    let people: Person[] = [];
    await heard(clip, talk(), people, () => {}, async () => (people = [own]));
    expect(asked).toBe(1);
    expect(pickList(clip.voices[0], undefined, people, 1)).toContain(">You</span>");
  });

  // R-1022
  it("asks again who the speakers are when one of them has left the diagram", async () => {
    const back = await reloaded({ voices, saved: { voices: { B: { person_id: 5 } }, title: "Talk", date: "2026-11-02" } });
    await heard(back, talk(), [], () => {});
    expect([back.saved, back.stage]).toEqual([null, Stage.Naming]);
  });
});

describe("the recordings the box, the device and the server hold", () => {
  let server: MemoryServer;
  let shelf: MemoryShelf;
  let locks: MemoryLocks;
  let pages: { close: () => void }[];
  let diagram: number;
  const boxes: { signedOut: () => void }[] = [];

  beforeEach(() => {
    [server, shelf, locks, pages, diagram] = [new MemoryServer(), new MemoryShelf(), new MemoryLocks(), [], 7];
    server.transcribed = false;
    serve(server);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(store, "id").mockImplementation(() => diagram);
    vi.spyOn(store, "refresh").mockResolvedValue(true);
  });
  afterEach(async () => {
    // every page lets go, and whatever waits wakes to find it so
    for (const box of boxes.splice(0)) box.signedOut();
    window.dispatchEvent(new Event("online"));
    await settle();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const settle = () => new Promise((wait) => setTimeout(wait, 20));

  /** The box of a page just opened, on the same device. Its recorder records
   * until `stop`; an offer is answered with `keep`. The page before it is
   * closed, unless it is `beside` it. */
  function opened(who = "ann", keep = true, beside = false) {
    if (!beside) for (const page of pages.splice(0)) page.close();
    const tab = locks.page();
    pages.push(tab);
    const bar = new Set<string>();
    const classList = { toggle: (name: string, on: boolean) => (on ? bar.add(name) : bar.delete(name)) };
    const page = { button: { hidden: false }, bar, waits: [] as (Wait | null)[] };
    let stop = () => {};
    let media = false;
    const recorder = {
      busy: () => media,
      making: () => media,
      full: vi.fn(),
      finish: () => media && (stop(), true),
      offer: vi.fn(async (unsent: Unsent, _elsewhere: boolean, _goesOn: () => void): Promise<{ unsent: Unsent; keep: boolean } | null> => ({ unsent, keep })),
      withdraw: vi.fn(),
      goesOn: () => {},
      record: (begin: (kind: string, started: number) => Unsent, goesOn: () => void) => {
        recorder.goesOn = goesOn;
        media = true;
        const unsent = begin("audio/mp4", about().started);
        unsent.add(new Blob(["made"]), 1, 0, "audio/mp4");
        return new Promise((done) => (stop = () => ((media = false), done({ unsent, keep: true }))));
      },
    };
    const box = Object.assign(Object.create(Attachment.prototype), {
      device: new UnsentDevice(who, async () => shelf, tab), recorder, clip: null, aside: [], going: null, gathered: null, offering: null,
      recording: null, making: null, followed: new Set(), asking: null, open: false, looks: 0, past: new Set(), unasked: vi.fn(), leaving: new Set(), picked: new Picked(), row: { draw: () => {}, clear: () => {} }, button: page.button,
      field: { parentElement: { classList } }, waits: (why: Wait | null) => page.waits.push(why),
      naming: async () => null,
    });
    boxes.push(box);
    const record = async () => {
      box.recording = box.record();
      await settle();
    };
    return { box, page, recorder, record, stop: async () => (stop(), settle()) };
  }
  const wav = () => new File(["picked"], "Uncle.wav", { type: "audio/wav", lastModified: 5000 });
  const kinds = {
    "a picked file": async ({ box }: ReturnType<typeof opened>) => {
      box.pick(wav());
      await settle();
    },
    "a recording made in the app": async (page: ReturnType<typeof opened>) => {
      await page.record();
      await page.stop();
    },
    "a document": async ({ box }: ReturnType<typeof opened>) => {
      box.pick(pdf());
      await settle();
    },
  };
  type KindName = keyof typeof kinds;
  const RECORDINGS: KindName[] = ["a picked file", "a recording made in the app"];

  // R-1055, R-1057
  it.each(RECORDINGS)("is back in the box after a reload, with no question and one transcript: %s", async (kind) => {
    await kinds[kind](opened());
    expect(shelf.pieces()).toBe(0);
    const next = opened();
    expect(await next.box.offer()).toBe(true);
    await settle();
    expect(next.box.clip.made).toBe(kind === "a recording made in the app");
    expect(next.box.clip.stage).toBe(Stage.Transcribing);
    expect(next.recorder.offer).not.toHaveBeenCalled();
    expect([server.rows.size, server.transcripts]).toEqual([1, 1]);
  });

  // R-1055
  it.each([true, false])("offers one still being made when the page reloaded, and keeps or discards it: %s", async (keep) => {
    await opened().record();
    expect(server.sound.get(1)).toBe("made");
    const next = opened("ann", keep);
    expect(await next.box.offer()).toBe(keep);
    await settle();
    expect(next.recorder.offer).toHaveBeenCalledOnce();
    expect(next.recorder.offer.mock.calls[0][1]).toBe(false);
    expect([server.rows.size, server.transcripts]).toEqual(keep ? [1, 1] : [0, 0]);
    if (!keep) expect(shelf.kept.size).toBe(0);
  });

  // R-1022, R-1024
  it.each(["a document" as KindName, ...RECORDINGS].flatMap((earlier) => (Object.keys(kinds) as KindName[]).map((later) => [earlier, later] as const)))(
    "keeps %s in the box when %s is to take its place",
    async (earlier, later) => {
      const page = opened();
      await kinds[earlier](page);
      const before = [page.box.clip, page.box.picked.file];
      await kinds[later](page);
      expect([page.box.clip, page.box.picked.file]).toEqual(before);
      expect(server.rows.size).toBe(earlier === "a document" ? 0 : 1);
    },
  );

  // R-1061
  it("keeps each recording in its own diagram: opening another deletes none and offers none", async () => {
    const page = opened();
    await page.record();
    await page.stop();
    const first = page.box.clip;
    page.box.clear();
    diagram = 8;
    expect(await page.box.offer()).toBe(false);
    await kinds["a recording made in the app"](page);
    expect(page.recorder.offer).not.toHaveBeenCalled();
    expect([...server.rows.values()].map((row) => row.diagram_id)).toEqual([7, 8]);
    page.box.clear();
    diagram = 7;
    expect(await page.box.offer()).toBe(true);
    expect(page.box.clip).toBe(first);
  });

  // R-1055
  it("goes on sending one whose diagram was left before all of its sound was up", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    const page = opened();
    await kinds["a recording made in the app"](page);
    page.box.clear();
    diagram = 8;
    server.fault = () => null;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(server.sound.get(1)).toBe("made");
    expect(server.transcripts).toBe(1);
  });

  // R-1055
  it("sends on after a reload what is still only on the phone, whichever diagram is open", async () => {
    server.fault = silent;
    await kinds["a recording made in the app"](opened());
    server.fault = () => null;
    diagram = 8;
    const next = opened();
    expect(await next.box.offer()).toBe(false);
    await settle();
    expect([server.rows.get(1)!.diagram_id, server.sound.get(1), server.transcripts]).toEqual([7, "made", 1]);
  });

  // R-1022
  it("deletes on the server and the device only what the person removed, though its first request was still under way", async () => {
    const page = opened();
    page.box.pick(wav());
    await new Promise((wait) => setTimeout(wait, 0));
    page.box.clear(true);
    await settle();
    expect([server.rows.size, shelf.kept.size, page.box.has()]).toEqual([0, 0, false]);
  });

  // R-1057
  it("deletes on the server what the person removed with no connection, once there is one, though the page reloaded", async () => {
    const page = opened();
    await kinds["a picked file"](page);
    server.fault = silent;
    page.box.clear(true);
    await settle();
    expect([server.rows.size, page.box.has(), shelf.pieces()]).toEqual([1, false, 0]);
    server.fault = () => null;
    const next = opened();
    expect(await next.box.offer()).toBe(false);
    await settle();
    expect([server.rows.size, shelf.kept.size]).toEqual([0, 0]);
  });

  // R-1022
  it("shows the speakers chosen but not saved again after a reload on the same phone, asking for no new suggestions", async () => {
    server.transcribed = true;
    vi.spyOn(store, "current").mockReturnValue({ record: { people: [] } } as never);
    const first = opened();
    first.box.naming = async (...asked: unknown[]) => {
      const [, , draft, changed] = asked as [unknown, unknown, ReturnType<typeof drafted>, (one: unknown) => void];
      draft.chosen.set("A", { who: Who.Clinician, name: "Dr. Hale" });
      changed(draft);
      return null;
    };
    await kinds["a recording made in the app"](first);
    const next = opened();
    const naming = vi.fn(async () => null);
    next.box.naming = naming;
    await next.box.offer();
    await settle();
    const [, , draft] = naming.mock.calls[0] as unknown as [unknown, unknown, ReturnType<typeof drafted>];
    expect(draft.chosen.get("A")).toEqual({ who: Who.Clinician, name: "Dr. Hale" });
    expect(server.asked.filter((one) => one.endsWith("/voices"))).toHaveLength(1);
  });

  // R-1022, R-1055
  it("keeps on the server what was not sent at sign-out, one being made too, and nothing on the device", async () => {
    const page = opened();
    await page.record();
    await page.box.signingOut();
    expect(page.box.has()).toBe(true);
    page.box.signedOut();
    await settle();
    expect(server.asked.some((one) => one.startsWith("DELETE"))).toBe(false);
    expect([server.sound.get(1), server.transcripts]).toEqual(["made", 1]);
    expect([shelf.kept.size, page.box.has()]).toEqual([0, false]);
  });

  // R-1055
  it("signs out once the server holds all the sound, without waiting for Stop to be answered", async () => {
    let stops = 0;
    const page = opened();
    await page.record();
    server.fault = (request) => (request.startsWith("PATCH") ? (stops++, new Promise(() => {})) : null);
    await page.box.signingOut();
    expect([server.sound.get(1), stops > 0]).toEqual(["made", true]);
  });

  // R-1055, R-1056
  it.each([403, 413, 0, 500])("signs out over sound the server does not take (%s), and keeps it on the phone for that person alone", async (status) => {
    vi.mocked(toast).mockClear();
    server.fault = (request) =>
      !request.startsWith("PUT") ? null : status ? new Response("Forbidden", { status }) : silent();
    const page = opened();
    await page.record();
    page.box.clear();
    diagram = 8;
    await page.box.signingOut();
    page.box.signedOut();
    await settle();
    expect(page.box.has()).toBe(false);
    expect(shelf.pieces()).toBe(1);
    const other = opened("bob");
    diagram = 7;
    other.box.opened();
    await settle();
    expect([other.box.has(), other.recorder.offer.mock.calls.length]).toEqual([false, 0]);
    const asked = server.asked.length;
    await other.box.signingOut();
    other.box.signedOut();
    await settle();
    expect([shelf.pieces(), server.asked.length]).toEqual([1, asked]);
    server.fault = () => null;
    const back = opened();
    back.box.opened();
    await settle();
    expect(back.box.clip.stage).toBe(Stage.Transcribing);
    expect([server.sound.get(1), server.transcripts, shelf.pieces()]).toEqual(["made", 1, 0]);
  });

  // R-1055
  it("shows a refused one again, with its arrow, when the same person signs in again and it is still refused", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? new Response("Forbidden", { status: 403 }) : null);
    const page = opened();
    await page.record();
    await page.box.signingOut();
    page.box.signedOut();
    await settle();
    const back = opened();
    back.box.opened();
    await settle();
    expect(lookOf(back.box.clip)).toMatchObject({ out: true, again: true });
  });

  // R-1055, R-1056
  it("leaves at sign-out what another tab still holds the only copy of, and what is still to be deleted on the server", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    await opened().record();
    const second = opened("ann", true, true);
    server.fault = (request) => (/PUT|DELETE/.test(request) ? silent() : null);
    second.box.pick(wav());
    await settle();
    second.box.clear(true);
    await settle();
    await second.box.signingOut();
    second.box.signedOut();
    await settle();
    expect(shelf.pieces()).toBe(1);
    server.fault = () => null;
    pages[0].close();
    diagram = 8;
    void opened().box.offer();
    await settle();
    expect([...server.rows.keys()]).toEqual([1]);
  });

  // R-1055, R-1061
  it("shows and offers nothing in a second tab of a recording the first is making, and offers it once the first is closed", async () => {
    await opened().record();
    const second = opened("ann", true, true);
    expect(await second.box.offer()).toBe(false);
    expect(second.recorder.offer).not.toHaveBeenCalled();
    pages[0].close();
    await settle();
    expect(second.recorder.offer).toHaveBeenCalledOnce();
    expect([second.box.has(), server.rows.size]).toEqual([true, 1]);
  });;

  // R-1056
  it("never shows a person what another left on the same phone", async () => {
    server.fault = silent;
    await kinds["a recording made in the app"](opened("ann"));
    const other = opened("bob");
    expect(await other.box.offer()).toBe(false);
    other.box.signedOut();
    await settle();
    expect(shelf.pieces()).toBe(1);
  });

  const { Transcribing, Transcribed } = api.RecordingState;
  const spoken = { state: Transcribed, seconds: 150, price: 0.01, utterances: new MemoryServer().utterances };
  const empty = () => vi.spyOn(store, "current").mockReturnValue({ record: { people: [] } } as never);

  // R-1057, R-1061
  it("brings back what another device of the person's made, with the title and day given there", async () => {
    empty();
    server.left(7, spoken);
    server.left(8, spoken);
    const { box } = opened();
    box.opened();
    await settle();
    expect(box.clip).toMatchObject({ made: true, stage: Stage.Naming, seconds: 150, draft: { title: "28 Dec 1:19 PM", date: "2026-12-28" } });
    expect(box.clip.unsent.about.row).toBe(1);
  });

  // R-1061, R-1022
  it("comes back named when its speakers were saved on another device, asking for no suggestions", async () => {
    empty();
    server.left(7, { ...spoken, voices: { A: { clinician: true }, B: { clinician: true, name: "Dr. Hale" } } });
    const { box } = opened();
    box.opened();
    await settle();
    expect([box.clip.stage, box.clip.voices.length]).toEqual([Stage.Named, 2]);
    expect(box.clip.draft.chosen.get("B")).toEqual({ who: Who.Clinician, name: "Dr. Hale" });
    expect(server.asked.some((one) => one.endsWith("/voices"))).toBe(false);
  });

  // R-1057
  it("asks for the list until the server answers, and again when the page is shown", async () => {
    server.left(7, { state: Transcribing });
    server.fault = (request) => (request === "GET /recordings" ? broke() : null);
    const { box } = opened();
    box.opened();
    await settle();
    expect(box.has()).toBe(false);
    server.fault = () => null;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(box.clip.stage).toBe(Stage.Transcribing);
  });

  // R-1061
  it("shows one chip at a time: the box's own stays, and the next follows once it is sent or removed", async () => {
    server.left(7, { state: Transcribing });
    server.left(7, { state: Transcribing });
    const page = opened();
    await kinds["a picked file"](page);
    const row = () => page.box.clip?.unsent.about.row;
    page.box.opened();
    await settle();
    expect(row()).toBe(3);
    for (const next of [1, 2, undefined]) {
      page.box.clear(true);
      await settle();
      expect(row()).toBe(next);
    }
    expect(server.rows.size).toBe(0);
  });

  // R-1061
  it("lets the chip go, and the drawer open on it, once its recording was sent or removed on another device", async () => {
    empty();
    server.left(7, spoken);
    const { box } = opened();
    box.naming = () => new Promise(() => {});
    box.opened();
    await settle();
    expect(box.has()).toBe(true);
    server.rows.clear();
    await box.look();
    expect([box.has(), box.unasked.mock.calls.length]).toEqual([false, 1]);
  });

  // R-1055
  it("never lets go of one whose sound is still here because the list does not hold it", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    const page = opened();
    await kinds["a recording made in the app"](page);
    await page.box.look();
    expect(page.box.has()).toBe(true);
  });

  // R-1057
  it("does not bring back one sent or removed while the list was on its way", async () => {
    const page = opened();
    await kinds["a picked file"](page);
    let answer: (list: Response) => void = () => {};
    const stale = Response.json([...server.rows.values()]);
    server.fault = (request) => (request === "GET /recordings" ? new Promise((done) => (answer = done)) : null);
    const looked = page.box.look();
    await settle();
    page.box.clear(true);
    await settle();
    answer(stale);
    await looked;
    expect(page.box.has()).toBe(false);
  });

  // R-1061
  it("shows nothing of a recording another device is making, and offers it once no sound has come for two minutes", async () => {
    const row = server.left(7, {}, 100_000);
    const page = opened();
    page.box.opened();
    await settle();
    expect(page.recorder.offer).not.toHaveBeenCalled();
    row.updated_at = new Date(server.now() - 125_000).toISOString();
    await page.box.look();
    await settle();
    expect(page.recorder.offer).toHaveBeenCalledOnce();
    expect([page.box.clip.stage, server.transcripts, server.rows.size]).toEqual([Stage.Transcribing, 1, 1]);
  });

  // R-1061
  it("takes the offer down when the device that made it goes on, and when another one kept it", async () => {
    const row = server.left(7, { seconds: 65 }, 125_000);
    const page = opened();
    let answer: (made: null) => void = () => {};
    page.recorder.offer.mockImplementation(() => new Promise((done) => (answer = done)));
    page.recorder.withdraw.mockImplementation(() => answer(null));
    page.box.opened();
    await settle();
    expect(page.recorder.offer.mock.calls[0]).toMatchObject([{ about: { seconds: 65 } }, true, expect.any(Function)]);
    row.updated_at = new Date(server.now()).toISOString();
    await page.box.look();
    await settle();
    expect([page.recorder.withdraw.mock.calls.length, page.recorder.offer.mock.calls.length, page.box.has()]).toEqual([1, 1, false]);
    row.updated_at = new Date(server.now() - 125_000).toISOString();
    await page.box.look();
    await settle();
    expect(page.recorder.offer).toHaveBeenCalledTimes(2);
    row.state = Transcribing;
    await page.box.look();
    await settle();
    expect([page.box.clip.stage, server.transcripts]).toEqual([Stage.Transcribing, 0]);
  });

  // R-1055
  it("loses nothing when the first device comes back with more sound than another one kept", async () => {
    const first = opened();
    await first.record();
    server.rows.get(1)!.updated_at = new Date(server.now() - 125_000).toISOString();
    shelf = new MemoryShelf();
    const other = opened("ann", true, true);
    other.box.opened();
    await settle();
    expect(server.transcripts).toBe(1);
    first.box.making.add(new Blob([" more"]), 2, 0, "audio/mp4");
    await settle();
    await first.stop();
    expect([...server.sound.values()]).toEqual(["made", "made more"]);
  });

  // R-1057, R-1061
  it("shows a picked file cut off on its way, once two minutes are past, with the arrow that picks it again from the start", async () => {
    const row = server.left(7, { file_name: "Uncle.wav", title: "Uncle" }, 60_000);
    const { box } = opened();
    box.opened();
    await settle();
    expect(box.has()).toBe(false);
    row.updated_at = new Date(server.now() - 125_000).toISOString();
    await box.look();
    await settle();
    expect(lookOf(box.clip)).toMatchObject({ name: "Uncle", out: true, again: true });
    expect(server.transcripts).toBe(0);
    server.left(7, { state: Transcribing });
    box.refill(box.clip, wav());
    await settle();
    expect([[...server.rows.keys()], server.sound.get(3), server.transcripts]).toEqual([[2, 3], "picked", 1]);
    expect(box.clip.unsent.about.row).toBe(3);
  });

  // R-1057
  it("shows the same after a reload when the device kept only part of the file", async () => {
    const put = shelf.put.bind(shelf);
    shelf.put = (key, value) => put(key, key[1] === "about" ? { ...(value as About), size: 9 } : value);
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    await kinds["a picked file"](opened());
    Object.assign(server.rows.get(1)!, { bytes: 2, pieces_held: 1 });
    server.fault = () => null;
    const { box } = opened();
    box.opened();
    await settle();
    expect(lookOf(box.clip)).toMatchObject({ out: true, again: true });
    expect(server.transcripts).toBe(0);
  });

  // R-1059
  it("says a recording has expired in the chip of No speech, and the cross alone clears it", async () => {
    empty();
    server.left(7, { state: api.RecordingState.Expired });
    const { box } = opened();
    box.opened();
    await settle();
    const silentLook = lookOf({ ...box.clip, stage: Stage.Silent });
    expect(lookOf(box.clip)).toEqual({ ...silentLook, instead: "Expired", say: "Expired" });
    box.clear(true);
    await settle();
    expect([box.has(), server.rows.size]).toEqual([false, 0]);
  });

  // R-1059
  it.each([
    ["stopped", true],
    ["still being made", false],
  ])("shows Expired for one %s whose sound is still here, takes any offer of it down, and signs out over it", async (_how, stopped) => {
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    const first = opened();
    await first.record();
    if (stopped) await first.stop();
    server.rows.get(1)!.state = api.RecordingState.Expired;
    server.rows.get(1)!.bytes = 1;
    server.fault = () => null;
    server.asked = [];
    const page = opened();
    page.recorder.offer.mockImplementation(() => new Promise((done) => page.recorder.withdraw.mockImplementation(() => done(null))));
    page.box.opened();
    await settle();
    expect([page.box.clip?.stage, server.rows.size]).toEqual([Stage.Expired, 1]);
    expect(server.asked.some((one) => /PUT|parts/.test(one))).toBe(false);
    expect(page.box.holding()).toBe(false);
    await page.box.signingOut();
    page.box.clear(true);
    await settle();
    expect([page.box.has(), server.rows.size, shelf.kept.size]).toEqual([false, 0, 0]);
  });

  // R-1056, R-1059, R-1061
  it.each([
    ["a recording made in the app", 31, 0],
    ["a recording made in the app", 29, 1],
    ["a picked file", 31, 0],
    ["a picked file", 29, 1],
  ] as const)("lets go of %s the server refused, %s days after, and asks nothing for it", async (kind, days, left) => {
    server.fault = (request) => (request.startsWith("PUT") ? new Response("Forbidden", { status: 403 }) : null);
    await kinds[kind](opened());
    expect(shelf.pieces()).toBe(1);
    diagram = 8;
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + days * 86_400_000);
    server.asked = [];
    await opened().box.offer();
    await settle();
    expect([shelf.pieces(), shelf.kept.size, server.asked.length > 0]).toEqual([left, left * 2, left === 1]);
  });

  // R-1055, R-1056
  it("still sends sound the server never refused, however old, and never lets go of it for having been signed out", async () => {
    for (const how of [() => silent(), () => new Response("Unauthorized", { status: 401 })]) {
      server.fault = how;
      shelf = new MemoryShelf();
      await kinds["a recording made in the app"](opened());
      const now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 31 * 86_400_000);
      server.fault = () => null;
      server.rows.clear();
      await opened().box.offer();
      await settle();
      expect([...server.rows.keys()].map((id) => server.sound.get(id))).toEqual(["made"]);
      clock.mockRestore();
    }
  });

  // R-1056, R-1059
  it("lets go of the sound of one the server says has expired, whose chip the list still brings", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    await kinds["a recording made in the app"](opened());
    Object.assign(server.rows.get(1)!, { state: api.RecordingState.Expired, bytes: 1 });
    server.fault = () => null;
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 31 * 86_400_000);
    await opened().box.offer();
    await settle();
    const { box } = opened();
    box.opened();
    await settle();
    expect([shelf.pieces(), box.clip.stage]).toEqual([0, Stage.Expired]);
  });

  // R-1059
  it("lets an expired one go once it was removed on another device, though its sound is still here", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    await kinds["a recording made in the app"](opened());
    Object.assign(server.rows.get(1)!, { state: api.RecordingState.Expired, bytes: 1 });
    server.fault = () => null;
    const { box } = opened();
    box.opened();
    await settle();
    expect(box.clip.stage).toBe(Stage.Expired);
    server.rows.clear();
    await box.look();
    await settle();
    expect([box.has(), shelf.kept.size]).toEqual([false, 0]);
  });

  // R-1059
  it("expires in the box, whether the list or a refusal says so", async () => {
    empty();
    const row = server.left(7, spoken);
    const { box } = opened();
    box.opened();
    await settle();
    row.state = api.RecordingState.Expired;
    await box.look();
    await settle();
    expect([box.clip.stage, box.clip.voices]).toEqual([Stage.Expired, []]);
    const stopped = server.left(8, { state: api.RecordingState.Stopped });
    diagram = 8;
    server.fault = (request) => {
      if (!request.startsWith("PATCH")) return null;
      stopped.state = api.RecordingState.Expired;
      return new Response("That recording expired on 30 December 2026.", { status: 410 });
    };
    const other = opened();
    other.box.opened();
    await settle();
    expect(other.box.clip.stage).toBe(Stage.Expired);
  });

  // R-1055, R-1057
  it.each([
    ["stopped", true],
    ["still being made", false],
  ])("is back in the box at the next sign-in when signed out with one %s", async (_how, stopped) => {
    const page = opened();
    await page.record();
    if (stopped) await page.stop();
    await page.box.signingOut();
    page.box.signedOut();
    await settle();
    expect(shelf.kept.size).toBe(0);
    const { box, recorder } = opened();
    box.opened();
    await settle();
    expect([box.clip.stage, box.clip.unsent.about.row, server.transcripts]).toEqual([Stage.Transcribing, 1, 1]);
    expect(recorder.offer).not.toHaveBeenCalled();
    const other = opened("bob");
    expect(await other.box.offer()).toBe(false);
  });

  // R-1055
  it("is back in its own diagram's box when its message failed after another diagram was opened", async () => {
    empty();
    server.left(7, { ...spoken, voices: { A: { clinician: true }, B: { clinician: true } } });
    const { box } = opened();
    box.opened();
    await settle();
    const attached = box.take();
    box.clear();
    diagram = 8;
    box.refused(attached);
    await settle();
    expect(box.has()).toBe(false);
    box.clear();
    diagram = 7;
    box.opened();
    await settle();
    expect(box.clip.stage).toBe(Stage.Named);
  });

  // R-1055
  it("holds a new release back only while a recording is made or its sound is only on the device", async () => {
    const page = opened();
    expect(page.box.holding()).toBe(false);
    await page.record();
    expect(page.box.holding()).toBe(true);
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    page.box.making.add(new Blob([" more"]), 2, 0, "audio/mp4");
    await page.stop();
    expect(page.box.holding()).toBe(true);
    server.fault = () => null;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect([page.box.clip.stage, page.box.holding()]).toEqual([Stage.Transcribing, false]);
  });

  // R-1055, R-1064
  it("holds no release back for one refused in another diagram, unless this page alone has its sound", async () => {
    for (const room of [Infinity, 0]) {
      diagram = 7;
      shelf = new MemoryShelf();
      shelf.room = room;
      server.fault = (request) => (request.startsWith("PUT") ? new Response("over 500 MB", { status: 413 }) : null);
      const page = opened();
      await kinds["a picked file"](page);
      expect(page.box.holding()).toBe(true);
      page.box.clear();
      diagram = 8;
      expect(page.box.holding()).toBe(room === 0);
    }
  });

  // R-1057, R-1061
  it("shows the chip as soon as the list is read, on a device that waits for the speaker suggestions of a finished transcript", async () => {
    empty();
    server.left(7, spoken);
    let suggest: (answer: Response) => void = () => {};
    server.fault = (request) => (request.endsWith("/voices") ? new Promise((done) => (suggest = done)) : null);
    const { box, page } = opened();
    const [draw, naming] = [vi.fn(), vi.fn(async () => null)];
    box.row.draw = draw;
    box.naming = naming;
    box.opened();
    await settle();
    expect(draw.mock.lastCall![0]).toMatchObject({ doing: "Transcribing\u2026", sent: 1 });
    expect([page.button.hidden, page.bar.has("att"), page.waits.at(-1), naming.mock.calls.length]).toEqual([true, true, Wait.Work, 0]);
    suggest(broke());
    await settle();
    expect(naming).toHaveBeenCalledOnce();
    expect(page.waits.at(-1)).toBe(Wait.Names);
  });

  /** The offer is taken up with Go on recording: its recorder hears `words`,
   * until the page is closed or `stop`. */
  const goingOn = (page: ReturnType<typeof opened>, words: string) => {
    let stop = () => {};
    page.recorder.offer.mockImplementation((unsent, _elsewhere, goesOn) => {
      goesOn();
      unsent.add(new Blob([words]), unsent.about.seconds + 1, 0, "audio/mp4");
      return new Promise((done) => (stop = () => done({ unsent, keep: true })));
    });
    return { stop: async () => (stop(), settle()) };
  };

  // R-1055, R-1057, R-1068
  it("goes on with one cut off by a reload, again after a second one, and Stop sends one recording", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? silent() : null);
    await opened().record();
    server.fault = () => null;
    const second = opened();
    goingOn(second, " then");
    void second.box.offer();
    await settle();
    expect(server.sound.get(1)).toBe("made then");
    const third = opened();
    const last = goingOn(third, " last");
    void third.box.offer();
    await settle();
    expect(third.box.has()).toBe(false);
    await last.stop();
    expect([server.sound.get(1), server.rows.get(1)!.parts.length, server.transcripts, server.rows.size]).toEqual(["made then last", 3, 1, 1]);
    expect([third.box.clip.stage, shelf.pieces()]).toEqual([Stage.Transcribing, 0]);
  });

  // R-1055, R-1057
  it("goes on in a new part after the microphone was lost, also once the server had refused a piece", async () => {
    const page = opened();
    await page.record();
    server.fault = (request) => (request.startsWith("PUT") ? new Response("no", { status: 400 }) : null);
    page.box.making.add(new Blob([" more"]), 2, 0, "audio/mp4");
    await settle();
    server.fault = () => null;
    page.recorder.goesOn();
    page.box.making.add(new Blob([" then"]), 3, 0, "audio/mp4");
    await settle();
    expect(server.rows.get(1)!.parts.map((one) => one.bytes)).toEqual([9, 5]);
    await page.stop();
    expect([server.sound.get(1), server.transcripts, server.rows.size]).toEqual(["made more then", 1, 1]);
  });

  /** The offer stays up, unanswered, until it is withdrawn. */
  const waiting = (page: ReturnType<typeof opened>) => {
    let answer: (made: null) => void = () => {};
    page.recorder.offer.mockImplementation(() => new Promise((done) => (answer = done)));
    page.recorder.withdraw.mockImplementation(() => answer(null));
    return () => page.recorder.offer.mock.calls.at(-1)![0];
  };

  // R-1055, R-1057
  it("keeps an offer waiting here from the person's other devices, and its own word to the server does not take it down", async () => {
    const row = server.left(7, { seconds: 65 }, 125_000);
    const page = opened();
    const offered = waiting(page);
    page.box.opened();
    await settle();
    offered().beat();
    await settle();
    await page.box.look();
    expect(page.recorder.withdraw).not.toHaveBeenCalled();
    shelf = new MemoryShelf();
    const third = opened("ann", true, true);
    third.box.opened();
    await settle();
    expect([third.recorder.offer.mock.calls.length, third.box.has()]).toEqual([0, false]);
    Object.assign(row, { bytes: 9, updated_at: new Date(server.now()).toISOString() });
    await page.box.look();
    expect(page.recorder.withdraw).toHaveBeenCalledOnce();
  });

  // R-1055, R-1059
  it.each([
    ["expired", api.RecordingState.Expired],
    ["removed", null],
  ])("shows nothing when the server answers a waiting offer that its recording has %s, and the next list settles the box", async (_how, state) => {
    vi.mocked(toast).mockClear();
    const row = server.left(7, { seconds: 65 }, 125_000);
    const page = opened();
    const offered = waiting(page);
    page.box.opened();
    await settle();
    if (state) row.state = state;
    else server.rows.clear();
    offered().beat();
    await settle();
    offered().beat();
    await settle();
    expect(server.asked.filter((one) => one.startsWith("PATCH"))).toHaveLength(1);
    expect([page.recorder.withdraw.mock.calls.length, page.box.has(), vi.mocked(toast).mock.calls]).toEqual([0, false, []]);
    await page.box.look();
    await settle();
    expect(page.recorder.withdraw).toHaveBeenCalled();
    expect(page.box.clip?.stage).toBe(state ? Stage.Expired : undefined);
  });

  // R-1055, R-1057
  it("says nothing of one left here before the list has shown that no other device goes on with it", async () => {
    await opened().record();
    await server.fetch("/app/recordings/1/parts", { method: "POST" });
    server.rows.get(1)!.updated_at = new Date(server.now()).toISOString();
    const page = opened();
    const offered = waiting(page);
    void page.box.offer();
    await settle();
    const before = server.asked.length;
    offered().beat();
    await settle();
    expect(server.asked.length).toBe(before);
    await page.box.look();
    expect(page.recorder.withdraw).toHaveBeenCalledOnce();
    // the device that went on with it died too: this one's word to the server is its own
    server.rows.get(1)!.updated_at = new Date(server.now() - 125_000).toISOString();
    const later = opened();
    waiting(later);
    later.box.opened();
    await settle();
    later.recorder.offer.mock.calls[0][0].beat();
    await settle();
    await later.box.look();
    expect(later.recorder.withdraw).not.toHaveBeenCalled();
  });

  // R-1055, R-1061, R-1068
  it("goes on with one another device left, whose own offer goes down and whose new sound is not lost", async () => {
    const first = opened();
    await first.record();
    server.rows.get(1)!.updated_at = new Date(server.now() - 125_000).toISOString();
    shelf = new MemoryShelf();
    const other = opened("ann", true, true);
    const { stop } = goingOn(other, " more");
    other.box.opened();
    await settle();
    expect(other.recorder.offer.mock.calls[0][1]).toBe(true);
    expect(server.rows.get(1)!.parts.length).toBe(2);
    first.box.making.add(new Blob([" mine"]), 2, 0, "audio/mp4");
    await settle();
    await stop();
    expect([server.sound.get(1), server.sound.get(2)]).toEqual(["made more", "made mine"]);
  });

  // R-1061
  it("takes the offer down on the device that made it while another one goes on with it", async () => {
    await opened().record();
    const back = opened();
    let answer: (made: null) => void = () => {};
    back.recorder.offer.mockImplementation(() => new Promise((done) => (answer = done)));
    back.recorder.withdraw.mockImplementation(() => answer(null));
    void back.box.offer();
    await settle();
    await server.fetch("/app/recordings/1/parts", { method: "POST" });
    await back.box.look();
    await settle();
    expect([back.recorder.withdraw.mock.calls.length, back.box.has(), server.rows.size]).toEqual([1, false, 1]);
  });

  // R-1055
  it("is kept with all its parts when signing out while it goes on", async () => {
    await opened().record();
    const back = opened();
    const { stop } = goingOn(back, " then");
    back.recorder.finish = () => (void stop(), true);
    void back.box.offer();
    await settle();
    await back.box.signingOut();
    expect([server.sound.get(1), server.transcripts]).toEqual(["made then", 1]);
  });

  // R-1061
  it("stops the recording when the server refuses a piece of it for its size", async () => {
    server.fault = (request) => (request.startsWith("PUT") ? new Response("over 500 MB", { status: 413 }) : null);
    const page = opened();
    await page.record();
    expect(page.recorder.full).toHaveBeenCalledWith(page.box.making);
  });

  // R-1022, R-1058
  it("sends its id once named, and comes back into the box when the message is refused", async () => {
    server.transcribed = true;
    vi.spyOn(store, "current").mockReturnValue({ record: { people: [] } } as never);
    const page = opened();
    const saved = { voices: { A: { clinician: true as const } }, title: "Talk", date: "2026-11-02" };
    page.box.naming = async (...asked: unknown[]) => {
      await (asked[5] as (one: typeof saved) => Promise<void>)(saved);
      return saved;
    };
    await kinds["a recording made in the app"](page);
    expect(server.rows.get(1)).toMatchObject({ voices: saved.voices, title: "Talk", recorded_on: "2026-11-02" });
    const attached = page.box.take();
    expect(attached).toEqual({ recording: 1, title: "Talk" });
    page.box.refused(attached);
    await settle();
    expect(page.box.clip.stage).toBe(Stage.Named);
    page.box.sent(page.box.take());
    await settle();
    expect([page.box.has(), shelf.kept.size]).toEqual([false, 0]);
  });

  // R-1024
  it("refuses a file dropped on the chat while something is attached or being recorded, and does not light up", async () => {
    const { box } = opened();
    const on: Record<string, (e: unknown) => void> = {};
    const lit = new Set<string>();
    const screen = {
      addEventListener: (kind: string, heard: (e: unknown) => void) => (on[kind] = heard),
      classList: {
        toggle: (name: string, is: boolean) => (is ? lit.add(name) : lit.delete(name)),
        remove: (name: string) => lit.delete(name),
      },
    };
    dropsOn(screen as unknown as HTMLElement, () => box.vacant(), (file) => box.pick(file));
    const drop = (file: File) => {
      const dataTransfer = { types: ["Files"], files: [file], dropEffect: "copy" };
      const preventDefault = vi.fn();
      on.dragover({ dataTransfer, preventDefault });
      const seen = [lit.has("dropping"), dataTransfer.dropEffect];
      on.drop({ dataTransfer, preventDefault });
      expect(preventDefault).toHaveBeenCalledTimes(2);
      return seen;
    };
    box.recorder.busy = () => true;
    expect(drop(pdf())).toEqual([false, "none"]);
    expect(box.has()).toBe(false);
    box.recorder.busy = () => false;
    expect(drop(pdf())).toEqual([true, "copy"]);
    expect(box.picked.file.name).toBe("Mom's letter.pdf");
    for (const file of [wav(), new File(["a"], "notes.md")]) expect(drop(file)).toEqual([false, "none"]);
    await settle();
    expect([box.picked.file.name, box.clip, server.asked]).toEqual(["Mom's letter.pdf", null, []]);
  });

  // R-1023, R-1024
  it("has no paperclip while anything is attached, and asks for words only once it can go", async () => {
    const { box, page } = opened();
    const seen = () => ({ paperclip: !page.button.hidden, attached: page.bar.has("att"), waits: page.waits.at(-1) });
    box.pick(wav());
    await settle();
    for (const [stage, waits] of [
      [Stage.Uploading, Wait.Work],
      [Stage.Transcribing, Wait.Work],
      [Stage.Failed, Wait.Work],
      [Stage.Silent, Wait.Work],
      [Stage.Expired, Wait.Work],
      [Stage.Naming, Wait.Names],
      [Stage.Named, null],
    ] as const) {
      box.clip.stage = stage;
      box.draw();
      expect(seen()).toEqual({ paperclip: false, attached: true, waits });
    }
    box.clear(true);
    expect(seen()).toEqual({ paperclip: true, attached: false, waits: null });
    box.pick(pdf());
    expect(seen()).toEqual({ paperclip: false, attached: true, waits: null });
    const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
    expect(theme).toContain("#inbar.att.wait > .field > [contenteditable]:empty { display: none; }");
    expect(theme).toContain(".att-say { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);");
  });

  // R-1024
  it("asks who each speaker is only once the transcript is in, though an earlier page kept the suggestions", async () => {
    const { box } = opened();
    const asks = vi.fn(async () => null);
    box.naming = asks;
    box.pick(wav());
    await settle();
    box.clip.voices = [{ label: "A", said: "Where were you born?", suggestion: null }];
    for (const stage of [Stage.Uploading, Stage.Transcribing, Stage.Failed]) {
      box.clip.stage = stage;
      box.askWho();
    }
    expect(asks).not.toHaveBeenCalled();
    box.clip.stage = Stage.Naming;
    box.askWho();
    expect(asks).toHaveBeenCalledOnce();
  });
});
