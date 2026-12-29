import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/api";
import { said } from "../src/api";
import {
  Attachment,
  type Clip,
  clipChip,
  clipOf,
  erred,
  forget,
  GIVE_UP_MS,
  heard,
  holding,
  MENU,
  fileChip,
  isAudio,
  KINDS,
  type Means,
  nameOf,
  Patience,
  Picked,
  readSheet,
  Stage,
  transcript,
  unsent,
  values,
  voicesOf,
} from "../src/attachment";
import { type About, KeptRecording } from "../src/keptrecording";
import { rebuilt } from "../src/recorder";
import { drafted, Who } from "../src/recording";
import type { Person } from "../src/types";
import { MemoryShelf } from "./shelf";

const pdf = () => new File(["%PDF"], "Mom's letter.pdf", { type: "application/pdf" });

// R-0828
it("keeps one file for the next message, a second pick taking the first one's place, and sends it once", () => {
  const box = new Picked();
  expect(box.take()).toBeNull();
  box.pick(new File(["a"], "notes.md"));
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

// R-1010
it("says where a recording in the box has got as values, not a sentence", () => {
  const clip = clipOf(memo());
  clip.sent = 0.4;
  expect(values(clip, 0)).toEqual(["Uploading 40%"]);
  Object.assign(clip, { stage: Stage.Transcribing, since: 1000 });
  expect(values(clip, 36_000)).toEqual(["Transcribing 0:35"]);
  Object.assign(clip, { stage: Stage.Named, seconds: 46 * 60 + 10, voices: [{}, {}] });
  expect(values(clip, 0)).toEqual(["Length 46 min", "Speakers 2"]);
  expect(clipChip(clip, 0)).toContain("Length 46 min · Speakers 2");
  expect(clipChip(clip, 0)).toContain("Talk with Uncle Gerald.m4a");
  clip.stage = Stage.Failed;
  const failed = clipChip(clip, 0);
  expect(failed).toContain("Could not transcribe");
  expect(failed).toContain('data-act="again"');
  expect(failed).toContain('data-act="remove"');
  clip.stage = Stage.Silent;
  expect(clipChip(clip, 0)).toContain("No speech found");
  expect(clipChip(clip, 0)).not.toContain('data-act="again"');
});

// R-1011
it("sends a recording as its transcript and who each speaker is, in the form a file goes in", () => {
  const form = said("This is the talk with my uncle", "America/Phoenix", "7a1e2c3d4b5f60718293a4b5c6d7e8f9", {
    transcription: "t-7",
    voices: { A: { person_id: 5 }, B: { name: "Aunt Rosalie" } },
    title: "Talk with Uncle Gerald",
    date: "2026-11-02",
  });
  expect(form.get("file")).toBeNull();
  expect(form.get("turn_id")).toBe("7a1e2c3d4b5f60718293a4b5c6d7e8f9");
  expect(form.get("transcription")).toBe("t-7");
  expect(JSON.parse(form.get("voices") as string)).toEqual({ A: { person_id: 5 }, B: { name: "Aunt Rosalie" } });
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
  draw = () => void this.stages.push(this.clip.stage);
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
    vi.useRealTimers();
    vi.restoreAllMocks();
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

  // R-1022
  it("offers Try again only while there is a transcript to ask for or sound to upload", async () => {
    const named = clipOf(new File([], "Uncle.m4a"), about({ title: "Uncle.m4a", transcript: "t9" }));
    expect(await transcript(named, new Stand(named, [broke]))).toBeNull();
    expect(clipChip(named, 0)).toContain('data-act="again"');
    expect(await transcript(named, new Stand(named, [gone]))).toBeNull();
    expect(clipChip(named, 0)).toContain("Could not transcribe");
    expect(clipChip(named, 0)).not.toContain('data-act="again"');
    expect(clipChip(named, 0)).toContain('data-act="remove"');
    const whole = clipOf(memo());
    expect(await transcript(whole, new Stand(whole, [refused]))).toBeNull();
    expect(clipChip(whole, 0)).toContain('data-act="again"');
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

  // R-1022
  it("still asks who each speaker is when the suggestions fail, with none made", async () => {
    vi.stubGlobal("document", { querySelector: () => ({ content: "served" }) });
    vi.stubGlobal("fetch", async () => new Response("broke", { status: 500 }));
    const clip = clipOf(memo());
    clip.utterances = [
      { speaker: "B", text: "Where were you born?" },
      { speaker: "A", text: "Galway." },
      { speaker: "B", text: "When?" },
    ];
    expect(await voicesOf(clip)).toEqual([
      { label: "B", said: "Where were you born?", suggestion: null },
      { label: "A", said: "Galway.", suggestion: null },
    ]);
    vi.unstubAllGlobals();
  });
});

describe("a transcribed recording after the page reloads", () => {
  const gerald = { id: 5, name: "Gerald", last_name: "Whitlock" } as Person;
  const voices: api.Suggested[] = [
    { label: "A", said: "Where were you born?", suggestion: null },
    { label: "B", said: "Galway.", suggestion: { person_id: 5, because: "Thank you, Gerald", speaker: "A" } },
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
      return init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json(voices);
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
    await heard(first, talk(), [gerald], (voices) => (kept.voices = voices));
    expect(asked).toHaveLength(1);
    expect(kept.voices).toEqual(voices);
    const back = await reloaded(kept);
    await heard(back, talk(), [gerald], () => {});
    expect(asked).toHaveLength(1);
    expect(back.voices).toEqual(voices);
    expect(back.stage).toBe(Stage.Naming);
  });

  // R-1022
  it("comes back with the names chosen, its title and date, saved or not", async () => {
    const draft = drafted(memo(), voices);
    draft.chosen.set("A", { who: Who.Outside, name: "Aunt Rosalie" });
    Object.assign(draft, { title: "Talk with Gerald", date: "2026-11-02" });
    const unsaved = await reloaded({ voices, draft });
    await heard(unsaved, talk(), [gerald], () => {});
    expect(unsaved.stage).toBe(Stage.Naming);
    expect(unsaved.draft).toEqual(draft);
    const saved = { voices: { A: { name: "Aunt Rosalie" }, B: { person_id: 5 } }, title: "Talk with Gerald", date: "2026-11-02" };
    const named = await reloaded({ voices, draft, saved });
    await heard(named, talk(), [gerald], () => {});
    expect(named.stage).toBe(Stage.Named);
    expect(named.saved).toEqual(saved);
    expect(clipChip(named, 0)).toContain("Talk with Gerald");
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
      kept, clip, recorder: { drop, busy: () => false }, picked: new Picked(), slot: {}, run: 0,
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
    const box = Object.assign(Object.create(Attachment.prototype), {
      kept, recorder: { offer, record, busy: () => false }, clip: null, going: null, offering: false,
      picked: new Picked(), slot: {}, run: 0,
    });
    return { box, kept, offer };
  }
  const settle = async (kept: KeptRecording) => {
    await new Promise((wait) => setTimeout(wait, 5));
    await kept.written();
  };
  const wav = () => new File(["picked"], "Uncle.wav", { type: "audio/wav", lastModified: 5000 });
  const kinds: Record<string, (box: { pick(file: File): void; record(): Promise<void> }) => unknown> = {
    "a picked file": (box) => box.pick(wav()),
    "a recording made in the app": (box) => box.record(),
    "a document": (box) => box.pick(pdf()),
  };

  // R-1022
  it.each(["a picked file", "a recording made in the app"])(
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

  // R-1022
  it.each(
    ["a picked file", "a recording made in the app"].flatMap((earlier) =>
      Object.keys(kinds).map((later) => [earlier, later]),
    ),
  )("lets %s go completely, transcript and all, when its place is taken by %s", async (earlier, later) => {
    const { box, kept } = opened();
    kinds[earlier](box);
    await settle(kept);
    taken[0]("t1");
    await settle(kept);
    const before = uploads[0][0];
    kinds[later](box);
    await settle(kept);
    expect(deleted).toEqual(["t1"]);
    const again = opened();
    const back = await again.box.offer();
    expect(back).toBe(later !== "a document");
    if (back) expect([again.box.clip.upload, again.box.clip.id]).toEqual([uploads[1][0], ""]);
    else expect(shelf.kept.size).toBe(0);
    expect(uploads.slice(1).map(([id]) => id)).not.toContain(before);
  });

  // R-1022
  it("lets the unsent one go as soon as a new recording starts, since the device keeps only the new one", async () => {
    const { box, kept } = opened();
    box.pick(wav());
    await settle(kept);
    taken[0]("t1");
    await settle(kept);
    box.recorder.record = (_: unknown, starting: () => void) => {
      starting();
      return new Promise(() => {});
    };
    void box.record();
    await settle(kept);
    expect(deleted).toEqual(["t1"]);
    expect(box.has()).toBe(false);
  });

  // R-1022
  it("deletes the transcript of an upload answered only after its place was taken", async () => {
    const { box, kept } = opened();
    box.pick(wav());
    await settle(kept);
    box.pick(new File(["other"], "Aunt.wav", { type: "audio/wav" }));
    await settle(kept);
    taken[0]("t1");
    await settle(kept);
    expect(deleted).toEqual(["t1"]);
    expect(kept.now()!.title).toBe("Aunt.wav");
    expect(kept.now()!.transcript).toBeUndefined();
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
