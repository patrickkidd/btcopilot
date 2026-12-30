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
  erred,
  forget,
  GIVE_UP_MS,
  heard,
  holding,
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
  unsent,
  voicesOf,
} from "../src/attachment";
import { type About, KeptRecording } from "../src/keptrecording";
import { rebuilt } from "../src/recorder";
import { drafted, pickList, Who } from "../src/recording";
import type { Person } from "../src/types";
import { MemoryShelf } from "./shelf";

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
  const clip = clipOf(memo(), null, false);
  clip.sent = 0.4;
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
  const made = new File(["audio"], "28 Dec 1:19 PM.m4a", { type: "audio/mp4" });
  const clip = Object.assign(clipOf(made), { stage: Stage.Named, seconds: 720, voices: [{}, {}] });
  expect(lookOf(clip).name).toBe("Recording");
  expect(lookOf(clip).instead).toBe("");
  expect(drafted(made, []).title).toBe("28 Dec 1:19 PM");
});

// R-1034
it("greys the chip's outline with its mark when the recording is refused or has no speech, and draws its mark at 20px", () => {
  const clip = Object.assign(clipOf(memo()), { seconds: 720, voices: [{}, {}] });
  for (const stage of [Stage.Failed, Stage.Silent]) expect(lookOf({ ...clip, stage }).out).toBe(true);
  expect(lookOf({ ...clip, stage: Stage.Named }).out).toBeFalsy();
  const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
  expect(theme).toContain(".field > .attached.out { border-color: var(--line); }");
  expect(theme).toContain(".att-kind { width: 20px; height: 20px;");
});

// R-1025, R-1022
it("says Waiting beside the ring while a recording waits to try again, a picked file too, so the ring never stands alone", () => {
  for (const made of [true, false]) {
    const clip = Object.assign(clipOf(memo(), null, made), { held: true });
    expect(lookOf(clip).doing).toBe("Waiting\u2026");
    clip.stage = Stage.Transcribing;
    expect(lookOf(clip).doing).toBe("Waiting\u2026");
  }
});

// R-1034
it("draws a recording in the box as one chip in the sent file chip's look, its mark and its length side by side", () => {
  const clip = Object.assign(clipOf(memo()), { stage: Stage.Named, seconds: 720, voices: [{}, {}] });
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
  const clip = Object.assign(clipOf(new File(["a"], "28 Dec 1:19 PM.m4a", { type: "audio/mp4" })), { seconds: 720, voices: [{}, {}] });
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
      " | ?",
      " | 12 min",
    ]),
  );
});

// R-1024
it("puts a mark before the title of what was sent, a recording's whatever its title", () => {
  const talk: api.Heard = { transcription: "t1", voices: {}, title: "28 Dec 1:19 PM", date: "2026-12-28" };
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
it("sends a recording as its transcript and who each speaker is, in the form a file goes in", () => {
  const form = said("This is the talk with my uncle", "America/Phoenix", "7a1e2c3d4b5f60718293a4b5c6d7e8f9", {
    transcription: "t-7",
    voices: { A: { person_id: 5 }, B: { clinician: true } },
    title: "Talk with Uncle Gerald",
    date: "2026-11-02",
  });
  expect(form.get("file")).toBeNull();
  expect(form.get("turn_id")).toBe("7a1e2c3d4b5f60718293a4b5c6d7e8f9");
  expect(form.get("transcription")).toBe("t-7");
  expect(JSON.parse(form.get("voices") as string)).toEqual({ A: { person_id: 5 }, B: { clinician: true } });
  expect(form.get("title")).toBe("Talk with Uncle Gerald");
  expect(form.get("date")).toBe("2026-11-02");
  expect(nameOf(memo())).toBe("Talk with Uncle Gerald.m4a");
});

// R-1015
it("offers recording in the app first, then a file already made", () => {
  expect(MENU.indexOf("Record a conversation")).toBeGreaterThan(-1);
  expect(MENU.indexOf("Record a conversation")).toBeLessThan(MENU.indexOf("Choose a file"));
});

// R-1010
it("deletes the service's copy of a recording left unsent, but never one whose transcription ended in error", async () => {
  vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push(`${init.method} ${url}`);
    return new Response(null, { status: 204 });
  });
  const removed = Object.assign(clipOf(memo()), { id: "tr-1", diagram: 7 });
  forget(removed);
  expect(removed.id).toBe("");
  const failed = Object.assign(clipOf(memo()), { id: "tr-2", diagram: 7 });
  erred(failed);
  forget(failed);
  await new Promise((wait) => setTimeout(wait, 0));
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatch(/^DELETE .*\/transcriptions\/tr-1\?diagram_id=7$/);
  vi.unstubAllGlobals();
});

// R-1012
it("holds a new release back while a recording is made or sits unsent in the box, in any state", () => {
  const clip = clipOf(new File(["a"], "Recording 2026-11-21 14.05.m4a", { type: "audio/mp4" }));
  expect(holding(true, null)).toBe(true);
  expect(holding(false, null)).toBe(false);
  for (const stage of Object.values(Stage)) expect(holding(false, { ...clip, stage })).toBe(true);
});

const lost = () => new api.Failed(0, "GET /transcriptions/t1", "Load failed");
const broke = () => new api.Failed(500, "GET /transcriptions/t1", "KeyError");
const gone = () => new api.Failed(410, "GET /transcriptions/t1", "no longer has it");
const running = (): api.Transcription => ({ status: "processing", utterances: null, audio_seconds: null, price: null, error: null });
const done = (): api.Transcription => ({
  status: "completed",
  utterances: [{ speaker: "A", text: "Where were you born?" }],
  audio_seconds: 150,
  price: 0.01,
  error: null,
});
const refused = (): api.Transcription => ({ ...running(), status: "error", error: "File does not appear to contain audio" });

/** The server and the page stood in for: each upload and each ask answered in
 * turn, the last answer over and over, and every wait taken at once on a
 * clock of its own. */
class Stand implements Means {
  uploads: string[] = [];
  asks: string[] = [];
  waits: number[] = [];
  stages: Stage[] = [];
  unready = 0;
  arrived = false;
  open = true;

  constructor(
    private readonly clip: Clip,
    private readonly answers: (() => api.Transcription | api.Failed | api.Dropped)[],
    private readonly takes: (() => string | api.Failed)[] = [() => `t${this.uploads.length}`],
    private readonly away: (wait: number) => void = () => {},
  ) {}

  private static next<T>(from: (() => T | Error)[]): T {
    const answer = (from.length > 1 ? from.shift()! : from[0])();
    if (answer instanceof Error) throw answer;
    return answer;
  }

  live = () => this.open;
  draw = () => {
    if (this.stages.at(-1) !== this.clip.stage) this.stages.push(this.clip.stage);
  };
  upload = async (clip: Clip) => {
    this.uploads.push(clip.upload);
    return Stand.next<string>(this.takes);
  };
  accepted = () => {};
  ask = async (clip: Clip) => {
    this.asks.push(clip.id);
    return Stand.next<api.Transcription>(this.answers);
  };
  dead = erred;
  refusals: string[] = [];
  refused = (error: api.Failed) => void this.refusals.push(error.said);
  sent = () => {
    this.arrived = true;
    this.open = false;
  };
  pause = async (ms: number) => {
    this.waits.push(ms);
    vi.setSystemTime(Date.now() + ms);
    this.away(this.waits.length);
  };
  ready = async () => void this.unready++;
}

const times = <T>(n: number, one: T): T[] => Array.from({ length: n }, () => one);
const about = (more: Partial<About> = {}): About => ({
  kind: "audio/mp4",
  started: 0,
  seconds: 150,
  missed: 0,
  diagram: 7,
  name: "Hartley family",
  upload: "u1",
  ...more,
});

describe("a recording on its way to its transcript", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // R-1022, R-1062
  it("holds the ring where it stood while the upload waits, and lets it go once the upload is taken", async () => {
    const clip = clipOf(memo());
    const cut = () => {
      clip.sent = 0.42;
      return lost();
    };
    const means = new Stand(clip, [done], [cut, () => "t1"]);
    const looks: ReturnType<typeof lookOf>[] = [];
    means.draw = () => void looks.push(lookOf(clip));
    await transcript(clip, means);
    expect(looks).toMatchObject([
      { sent: 0, held: false },
      { sent: 0.42, held: true, say: "Waiting for a connection" },
      { sent: 1, held: false, say: "Transcribing" },
    ]);
  });

  // R-1022
  it("asks on through failed requests, waiting longer each time up to thirty seconds, and never shows a failure", async () => {
    const clip = clipOf(memo());
    const means = new Stand(clip, [running, broke, ...times(5, lost), broke, done]);
    expect((await transcript(clip, means))!.status).toBe("completed");
    expect(means.waits).toEqual([3000, 3000, 6000, 12_000, 24_000, 30_000, 30_000, 30_000]);
    expect(means.stages).toEqual([Stage.Uploading, Stage.Transcribing]);
    expect(means.uploads).toHaveLength(1);
    expect(new Set(means.asks)).toEqual(new Set(["t1"]));
  });

  // R-1022
  it("shows no failure for a connection lost for hours", async () => {
    const clip = clipOf(memo());
    const means = new Stand(clip, [...times(1000, lost), done]);
    expect(await transcript(clip, means)).not.toBeNull();
    expect(means.stages).not.toContain(Stage.Failed);
  });

  // R-1022
  it("shows no failure for a phone locked or away between two of the server's errors", async () => {
    const clip = clipOf(memo());
    const hour = () => vi.setSystemTime(Date.now() + 3_600_000);
    const means = new Stand(clip, [broke, broke, broke, done], undefined, hour);
    expect(await transcript(clip, means)).not.toBeNull();
    expect(means.stages).not.toContain(Stage.Failed);
  });

  // R-1022
  it("asks again at once when the page is shown again in the middle of a request", async () => {
    const clip = clipOf(memo());
    const means = new Stand(clip, [() => new api.Dropped("GET /transcriptions/t1"), done]);
    expect(await transcript(clip, means)).not.toBeNull();
    expect(means.waits).toEqual([]);
  });

  // R-1022
  it("says so once the server has answered nothing but errors for fifteen minutes, and Try again asks for the same transcript", async () => {
    const clip = clipOf(memo());
    const began = Date.now();
    const means = new Stand(clip, [broke]);
    expect(await transcript(clip, means)).toBeNull();
    expect(clip.stage).toBe(Stage.Failed);
    expect(Date.now() - began).toBeGreaterThanOrEqual(GIVE_UP_MS);
    expect(Date.now() - began).toBeLessThan(GIVE_UP_MS + 60_000);
    const again = new Stand(clip, [done]);
    expect(await transcript(clip, again)).not.toBeNull();
    expect(again.asks).toEqual(["t1"]);
    expect(again.uploads).toEqual([]);
  });

  // R-1022
  it("counts the server's errors from its last good answer", () => {
    const patience = new Patience();
    let now = 0;
    const err = () => patience.failed(broke(), (now += 60_000));
    for (let i = 0; i < 14; i++) expect(err()).not.toBeNull();
    patience.answered();
    for (let i = 0; i < 14; i++) expect(err()).not.toBeNull();
    expect(err()).not.toBeNull();
    expect(err()).toBeNull();
  });

  // R-1022
  it("says so at once when AssemblyAI refused the file, and Try again uploads it under a new id", async () => {
    const clip = clipOf(memo());
    const first = clip.upload;
    const means = new Stand(clip, [running, refused]);
    expect(await transcript(clip, means)).toBeNull();
    expect(clip.stage).toBe(Stage.Failed);
    expect(means.uploads).toEqual([first]);
    const again = new Stand(clip, [done], [() => "t2"]);
    expect(await transcript(clip, again)).not.toBeNull();
    expect(again.uploads).toHaveLength(1);
    expect(again.uploads[0]).not.toBe(first);
    expect(again.asks).toEqual(["t2"]);
  });

  // R-1022
  it("asks anew at once when the page is shown or the connection returns, though the browser never ends the request before", async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const window = new EventTarget();
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", window);
    vi.stubGlobal("navigator", { onLine: true });
    const hung = new Promise<never>(() => {});
    const asked = vi.spyOn(api, "transcription").mockReturnValueOnce(hung).mockReturnValueOnce(hung);
    asked.mockResolvedValue(done());
    const clip = clipOf(memo(), about({ transcript: "t1" }));
    const means = Object.assign(new Stand(clip, [done]), { ask });
    const told = transcript(clip, means);
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    window.dispatchEvent(new Event("online"));
    expect(await told).toEqual(done());
    expect(asked.mock.calls.map(([, , over]) => over!.aborted)).toEqual([true, true, true]);
    expect(means.waits).toEqual([]);
  });

  // R-1022
  it("sends an upload cut off again under the same id, once the page is shown and the connection is back", async () => {
    const clip = clipOf(memo());
    const means = new Stand(clip, [done], [lost, lost, () => "t1"]);
    expect(await transcript(clip, means)).not.toBeNull();
    expect(means.uploads).toEqual(times(3, clip.upload));
    expect(means.unready).toBe(2);
    expect(means.stages).not.toContain(Stage.Failed);
  });

  // R-1022
  it("uploads a whole recording ever less often to a server that answers errors", async () => {
    const clip = clipOf(memo());
    const means = new Stand(clip, [done], [broke]);
    expect(await transcript(clip, means)).toBeNull();
    expect(clip.stage).toBe(Stage.Failed);
    expect(means.uploads.length).toBeLessThan(15);
  });

  // R-1022
  it("says so at once when the file is over the size the server takes", async () => {
    const clip = clipOf(memo());
    const means = new Stand(clip, [done], [() => new api.Failed(413, "POST /transcriptions", "over 500 MB")]);
    expect(await transcript(clip, means)).toBeNull();
    expect(means.uploads).toHaveLength(1);
    expect(clip.stage).toBe(Stage.Failed);
  });

  // R-1022
  it("carries on after a reload with the same transcript, or with the same upload when it had none yet", async () => {
    const back = clipOf(memo(), about({ transcript: "t9" }));
    const means = new Stand(back, [done]);
    expect(await transcript(back, means)).not.toBeNull();
    expect([means.uploads, means.asks]).toEqual([[], ["t9"]]);
    const cut = clipOf(memo(), about());
    const resent = new Stand(cut, [done], [() => "t9"]);
    expect(await transcript(cut, resent)).not.toBeNull();
    expect([resent.uploads, resent.asks]).toEqual([["u1"], ["t9"]]);
  });

  // R-1022
  it("uploads anew once by itself when AssemblyAI no longer has the transcript, never over and over", async () => {
    const back = clipOf(memo(), about({ transcript: "t9" }));
    const means = new Stand(back, [gone, done], [() => "t10"]);
    expect(await transcript(back, means)).not.toBeNull();
    expect(means.asks).toEqual(["t9", "t10"]);
    const never = clipOf(memo(), about({ transcript: "t9" }));
    const twice = new Stand(never, [gone]);
    expect(await transcript(never, twice)).toBeNull();
    expect(twice.uploads).toHaveLength(1);
  });

  // R-1022
  it("never uploads a picked file of which only the name and date came back", async () => {
    const named = clipOf(new File([], "Uncle.m4a"), about({ title: "Uncle.m4a", transcript: "t9" }));
    const means = new Stand(named, [gone]);
    expect(await transcript(named, means)).toBeNull();
    expect(means.uploads).toEqual([]);
    expect(named.stage).toBe(Stage.Failed);
  });

  // R-1022, R-1025
  it("takes a refusal in the 400s as final at once, with the server's words, and tries again only after 408, 429 or an error", async () => {
    const off = () => new api.Failed(400, "POST /transcriptions", "Transcription is not configured on this server");
    const upload = clipOf(memo());
    const refusedUpload = new Stand(upload, [done], [off]);
    expect(await transcript(upload, refusedUpload)).toBeNull();
    expect([refusedUpload.uploads.length, refusedUpload.waits, refusedUpload.refusals]).toEqual([1, [], ["Transcription is not configured on this server"]]);
    expect(lookOf(upload)).toMatchObject({ out: true });
    const asked = clipOf(new File([], "Uncle.m4a"), about({ title: "Uncle.m4a", transcript: "t9" }));
    const refusedAsk = new Stand(asked, [() => new api.Failed(403, "GET /transcriptions/t9", "Not yours")]);
    expect(await transcript(asked, refusedAsk)).toBeNull();
    expect([refusedAsk.asks.length, refusedAsk.refusals]).toEqual([1, ["Not yours"]]);
    for (const status of [408, 429, 503]) {
      const later = clipOf(memo());
      const busy = new Stand(later, [done], [() => new api.Failed(status, "POST /transcriptions", "later"), () => "t1"]);
      expect(await transcript(later, busy)).toEqual(done());
      expect([busy.uploads.length, busy.refusals]).toEqual([2, []]);
    }
  });

  // R-1022
  it("offers Try again only while there is a transcript to ask for or sound to upload", async () => {
    const named = clipOf(new File([], "Uncle.m4a"), about({ title: "Uncle.m4a", transcript: "t9" }));
    expect(await transcript(named, new Stand(named, [broke]))).toBeNull();
    expect(lookOf(named)).toMatchObject({ out: true, again: true });
    expect(await transcript(named, new Stand(named, [gone]))).toBeNull();
    expect(lookOf(named)).toMatchObject({ out: true, again: false });
    const whole = clipOf(memo());
    expect(await transcript(whole, new Stand(whole, [refused]))).toBeNull();
    expect(lookOf(whole)).toMatchObject({ out: true, again: true });
  });

  // R-1022
  it("lets go of a recording whose message was stored though the page never heard so", async () => {
    const back = clipOf(memo(), about({ transcript: "t9", going: true }));
    const means = new Stand(back, [gone]);
    expect(await transcript(back, means)).toBeNull();
    expect([means.arrived, means.uploads, means.stages]).toEqual([true, [], [Stage.Transcribing]]);
  });

  // R-1022
  it("stops once the recording is out of the box", async () => {
    const clip = clipOf(memo());
    const means = new Stand(clip, [lost], undefined, () => (means.open = false));
    expect(await transcript(clip, means)).toBeNull();
    expect(means.asks).toHaveLength(1);
    expect(means.stages).not.toContain(Stage.Failed);
  });

  // R-1035, R-1022
  it("names every speaker with a stand-in when the suggestions fail or never come, skipping a number a person has", async () => {
    vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
    const clip = clipOf(memo());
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
    vi.stubGlobal("fetch", async () => new Response("broke", { status: 500 }));
    expect(await voicesOf(clip, people)).toEqual(expected);
    vi.stubGlobal("fetch", async () => Promise.reject(new DOMException("The operation was aborted.", "AbortError")));
    expect(await voicesOf(clip, people)).toEqual(expected);
    const draft = drafted(memo(), expected.voices);
    expect(draft.chosen.get("B")).toEqual({ who: Who.New, name: "Person 2", last: "", stand: true });
    expect([...draft.suggested]).toEqual(["B", "A"]);
    vi.unstubAllGlobals();
  });
});

describe("a transcribed recording after the page reloads", () => {
  const gerald = { id: 5, name: "Gerald", last_name: "Whitlock" } as Person;
  const voices: api.Suggested[] = [
    { label: "A", said: "Where were you born?", suggestion: null },
    { label: "B", said: "Galway.", suggestion: { who: api.SuggestedWho.Person, person_id: 5, name: null, because: "Thank you, Gerald", said_by: "A", stand_in: false } },
  ];
  const talk = (): api.Transcription => ({
    ...done(),
    utterances: voices.map(({ label, said }) => ({ speaker: label, text: said })),
  });
  let asked: string[] = [];

  beforeEach(() => {
    asked = [];
    vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url}`);
      return init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ voices, unnamed_person_ids: [] });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  /** What a page opened anew finds of what this one kept. */
  async function reloaded(more: Partial<About>): Promise<Clip> {
    const shelf = new MemoryShelf();
    const before = new KeptRecording(async () => shelf);
    before.begin(about({ transcript: "t9" }));
    before.add(new Blob(["sound"]), 150, 0, "audio/mp4");
    before.mark(more);
    await before.written();
    const found = (await new KeptRecording(async () => shelf).find())!;
    return clipOf(rebuilt(found), found.about);
  }

  // R-1022
  it("asks who each speaker seems to be once, and never again after a reload", async () => {
    const first = clipOf(memo());
    const kept: Partial<About> = {};
    await heard(first, talk(), [gerald], (fresh) => Object.assign(kept, fresh));
    expect(asked).toHaveLength(1);
    expect(kept.voices).toEqual(voices);
    const back = await reloaded(kept);
    await heard(back, talk(), [gerald], () => {});
    expect(asked).toHaveLength(1);
    expect(back.voices).toEqual(voices);
    expect(back.stage).toBe(Stage.Naming);
  });

  // R-1035, R-1022
  it("keeps every suggestion, a stand-in too, who has no name and the names heard, across a reload", async () => {
    const stand = { who: api.SuggestedWho.NewPerson, person_id: null, name: "Person 1", because: null, said_by: null, stand_in: true };
    const answered = [voices[1], { label: "A", said: "Where were you born?", suggestion: stand }];
    vi.stubGlobal("fetch", async () => Response.json({ voices: answered, unnamed_person_ids: [3], names_heard: ["Tomas Reyes"] }));
    const first = clipOf(memo());
    const kept: Partial<About> = {};
    await heard(first, talk(), [gerald], (fresh) => Object.assign(kept, fresh));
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
    expect(unsaved.stage).toBe(Stage.Naming);
    expect(unsaved.draft).toEqual(draft);
    const saved = { voices: { A: { clinician: true as const }, B: { person_id: 5 } }, title: "Talk with Gerald", date: "2026-11-02" };
    const named = await reloaded({ voices, draft, saved });
    await heard(named, talk(), [gerald], () => {});
    expect(named.stage).toBe(Stage.Named);
    expect(named.saved).toEqual(saved);
    // made in the app, it is named only once it is sent
    expect(lookOf(named).name).toBe("Recording");
  });

  // R-1008
  it("reads the diagram again once the speakers are suggested, so the person the server made for it is listed as You", async () => {
    const clip = clipOf(memo());
    const own = { id: 1, name: "User", last_name: null } as Person;
    let people: Person[] = [];
    await heard(clip, talk(), people, () => {}, async () => (people = [own]));
    expect(asked).toHaveLength(1);
    expect(pickList(clip.voices[0], undefined, people, 1)).toContain(">You</span>");
  });

  // R-1022
  it("asks again who the speakers are when one of them has left the diagram", async () => {
    const back = await reloaded({ voices, saved: { voices: { B: { person_id: 5 } }, title: "Talk", date: "2026-11-02" } });
    await heard(back, talk(), [], () => {});
    expect(back.saved).toBeNull();
    expect(back.stage).toBe(Stage.Naming);
  });

  // R-1022
  it("names the speakers anew once their transcript is gone, since the next one may tell them apart otherwise", async () => {
    const back = await reloaded({ voices, draft: drafted(memo(), voices), saved: { voices: {}, title: "Talk", date: "2026-11-02" } });
    erred(back);
    expect([back.voices, back.draft, back.saved]).toEqual([[], null, null]);
  });

  // R-1022
  it("deletes AssemblyAI's copy of what was not sent when signing out, and leaves one whose message is on its way", () => {
    const clip = Object.assign(clipOf(memo()), { id: "t1", diagram: 7 });
    unsent(clip, about({ upload: clip.upload, transcript: "t1" }));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^DELETE .*\/transcriptions\/t1\?diagram_id=7$/);
    unsent(clip, about({ transcript: "t9", diagram: 8 }));
    expect(asked.slice(1).map((one) => one.replace(/.*\//, ""))).toEqual(["t1?diagram_id=7", "t9?diagram_id=8"]);
    unsent(null, about({ transcript: "t9", going: true }));
    unsent(clipOf(memo()), null);
    expect(asked).toHaveLength(3);
  });

  // R-1022
  it("leaves no recording on the device or in the box once signed out", async () => {
    vi.stubGlobal("window", { clearInterval: () => {} });
    const shelf = new MemoryShelf();
    const kept = new KeptRecording(async () => shelf);
    const clip = Object.assign(clipOf(memo()), { id: "t1", diagram: 7 });
    kept.begin(about({ upload: clip.upload, transcript: "t1", voices }));
    kept.add(new Blob(["sound"]), 150, 0, "audio/mp4");
    const drop = vi.fn();
    const box: Attachment = Object.assign(Object.create(Attachment.prototype), {
      kept, clip, recorder: { drop, busy: () => false }, picked: new Picked(), run: 0, draw: () => {},
    });
    box.signingOut();
    await kept.written();
    expect(asked).toHaveLength(1);
    expect(box.has()).toBe(true);
    expect(shelf.kept.size).toBe(2);
    box.signedOut();
    await kept.written();
    expect(shelf.kept.size).toBe(0);
    expect(box.has()).toBe(false);
    expect(drop).toHaveBeenCalled();
  });
});

describe("the one recording the box and the device hold", () => {
  let shelf: MemoryShelf;
  let uploads: [string, string, string][];
  let deleted: string[];
  let taken: ((id: string) => void)[];

  beforeEach(() => {
    [shelf, uploads, deleted, taken] = [new MemoryShelf(), [], [], []];
    const deaf = { addEventListener: () => {} };
    vi.stubGlobal("document", { ...deaf, visibilityState: "visible", querySelector: () => ({ content: "served" }) });
    vi.stubGlobal("window", { ...deaf, setInterval: () => 0, clearInterval: () => {} });
    vi.spyOn(api, "startTranscription").mockImplementation(async (_, file, upload) => {
      uploads.push([upload, file.name, await file.text()]);
      return new Promise((done) => taken.push(done));
    });
    vi.spyOn(api, "transcription").mockImplementation(() => new Promise(() => {}));
    vi.spyOn(api, "deleteTranscription").mockImplementation(async (_, id) => void deleted.push(id));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** The box of a page just opened, on the same device; its recorder makes
   * `made`, and answers an offer with `offered`. */
  function opened(offered: File | null = null) {
    const kept = new KeptRecording(async () => shelf);
    const offer = vi.fn(async (_found: unknown, _elsewhere: string | null) => {
      if (!offered) kept.forget();
      return offered;
    });
    const record = async (_: unknown, starting: () => void) => {
      starting();
      kept.begin(about({ upload: undefined, diagram: null }));
      kept.add(new Blob(["made"]), 1, 0, "audio/mp4");
      return new File(["made"], "Recording.m4a", { type: "audio/mp4" });
    };
    const bar = new Set<string>();
    const classList = { toggle: (name: string, on: boolean) => (on ? bar.add(name) : bar.delete(name)) };
    const page = { button: { hidden: false }, bar, waits: [] as (Wait | null)[] };
    const box = Object.assign(Object.create(Attachment.prototype), {
      kept, recorder: { offer, record, busy: () => false }, clip: null, going: null, offering: false,
      picked: new Picked(), run: 0, row: { draw: () => {}, clear: () => {} }, button: page.button,
      field: { parentElement: { classList } }, waits: (why: Wait | null) => page.waits.push(why),
    });
    return { box, kept, offer, page };
  }
  const settle = async (kept: KeptRecording) => {
    await new Promise((wait) => setTimeout(wait, 5));
    await kept.written();
  };
  const wav = () => new File(["picked"], "Uncle.wav", { type: "audio/wav", lastModified: 5000 });
  const RECORDINGS = ["a picked file", "a recording made in the app"];
  const kinds: Record<string, (box: { pick(file: File): void; record(): Promise<void> }) => unknown> = {
    "a picked file": (box) => box.pick(wav()),
    "a recording made in the app": (box) => box.record(),
    "a document": (box) => box.pick(pdf()),
  };

  // R-1022
  it.each(RECORDINGS)(
    "carries on after a reload during its upload, under the same id with one transcript: %s",
    async (kind) => {
      const first = opened();
      kinds[kind](first.box);
      await settle(first.kept);
      const second = opened();
      expect(await second.box.offer()).toBe(true);
      await settle(second.kept);
      expect(uploads).toHaveLength(2);
      expect(uploads[1][0]).toBe(uploads[0][0]);
      expect(uploads[1][2]).toBe(uploads[0][2]);
      expect(second.box.clip.made).toBe(kind === "a recording made in the app");
      expect(second.offer).not.toHaveBeenCalled();
      taken[1]("t1");
      await settle(second.kept);
      const third = opened();
      expect(await third.box.offer()).toBe(true);
      await settle(third.kept);
      expect(uploads).toHaveLength(2);
      expect(third.box.clip.id).toBe("t1");
      expect(deleted).toEqual([]);
    },
  );

  // R-1022, R-1024
  it.each(["a document", ...RECORDINGS].flatMap((earlier) => Object.keys(kinds).map((later) => [earlier, later])))(
    "keeps %s in the box, whole, when %s is to take its place",
    async (earlier, later) => {
      const { box, kept } = opened();
      kinds[earlier](box);
      await settle(kept);
      taken[0]?.("t1");
      await settle(kept);
      const before = [box.clip, box.picked.file];
      kinds[later](box);
      await settle(kept);
      expect([box.clip, box.picked.file]).toEqual(before);
      expect(uploads.length).toBe(earlier === "a document" ? 0 : 1);
      expect(deleted).toEqual([]);
      if (earlier === "a document") return expect(shelf.kept.size).toBe(0);
      const again = opened();
      expect(await again.box.offer()).toBe(true);
      expect([again.box.clip.upload, again.box.clip.id]).toEqual([uploads[0][0], "t1"]);
    },
  );

  // R-1022, R-1024
  it.each(RECORDINGS)(
    "puts one of this diagram that is only on the device back in the box, instead of %s",
    async (later) => {
      const first = opened();
      first.box.pick(wav());
      await settle(first.kept);
      taken[0]("t1");
      await settle(first.kept);
      const next = opened();
      kinds[later](next.box);
      await settle(next.kept);
      expect(next.box.clip.id).toBe("t1");
      expect(deleted).toEqual([]);
    },
  );

  // R-1024
  it("refuses a file dropped on the chat while something is attached or being recorded, and does not light up", async () => {
    const { box, kept } = opened();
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
    await settle(kept);
    expect([box.picked.file.name, box.clip, uploads]).toEqual(["Mom's letter.pdf", null, []]);
  });

  // R-1022
  it("deletes the transcript of an upload answered only after it was taken out", async () => {
    const { box, kept } = opened();
    box.pick(wav());
    await settle(kept);
    box.clear(true);
    box.pick(new File(["other"], "Aunt.wav", { type: "audio/wav" }));
    await settle(kept);
    taken[0]("t1");
    await settle(kept);
    expect(deleted).toEqual(["t1"]);
    expect(kept.now()!.title).toBe("Aunt.wav");
    expect(kept.now()!.transcript).toBeUndefined();
  });

  // R-1023, R-1024
  it("has no paperclip while anything is attached, and asks for words only once it can go", async () => {
    const { box, kept, page } = opened();
    const seen = () => ({ paperclip: !page.button.hidden, attached: page.bar.has("att"), waits: page.waits.at(-1) });
    box.pick(wav());
    await settle(kept);
    for (const [stage, waits] of [
      [Stage.Uploading, Wait.Work],
      [Stage.Transcribing, Wait.Work],
      [Stage.Failed, Wait.Work],
      [Stage.Silent, Wait.Work],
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
    const { box, kept } = opened();
    const asks = vi.fn(async () => null);
    box.naming = asks;
    box.pick(wav());
    await settle(kept);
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

  // R-1012, R-1022
  it("offers a recording made in the app for another diagram before a picked file takes its place, but not a picked one", async () => {
    const elsewhere = async (more: Partial<About>) => {
      const before = new KeptRecording(async () => shelf);
      before.begin(about({ transcript: "t9", ...more }));
      before.add(new Blob(["sound"]), 150, 0, "audio/mp4");
      await before.written();
    };
    await elsewhere({});
    const { box, kept, offer } = opened();
    expect(await box.offer()).toBe(false);
    box.pick(wav());
    await settle(kept);
    expect(offer.mock.calls[0][1]).toBe("Hartley family");
    expect(deleted).toEqual(["t9"]);
    expect(kept.now()!.title).toBe("Uncle.wav");
    await elsewhere({ title: "Aunt.wav", transcript: "t10" });
    const next = opened();
    next.box.pick(wav());
    await settle(next.kept);
    expect(next.offer).not.toHaveBeenCalled();
    expect(deleted).toEqual(["t9", "t10"]);
    expect(next.kept.now()!.title).toBe("Uncle.wav");
  });
});
