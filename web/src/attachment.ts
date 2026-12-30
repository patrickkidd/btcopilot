import * as api from "./api";
import { AttachedRow, Kind, kindMark, lengthOf, type Look, UNNAMED, Wait } from "./attachedrow";
import { closeX, esc } from "./dom";
import { dragScroll } from "./drag";
import { type About, KeptRecording } from "./keptrecording";
import { Recorder, rebuilt } from "./recorder";
import { bare, type Draft, drafted, fullName, respoken, type Saved, spokenDraft, stands } from "./recording";
import { Sheet } from "./sheet";
import { sidesOf, threadSheet } from "./spoken";
import { Part, store } from "./store";
import { toast } from "./toast";
import type { Person, Utterance } from "./types";

/** iOS greys out every file in the Files picker for "audio/*" alone; the
 * endings let it pick them. */
export const AUDIO = [
  ".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".opus", ".wma", ".amr", ".aif", ".aiff", ".caf", ".qta", ".webm",
];

/** What the picker offers; the server says what it takes and refuses the rest
 * in its own words. A recording is one more kind of document (R-1011). */
export const KINDS =
  ".pdf,.jpg,.jpeg,.png,.heic,.heif,.txt,.text,.md,.markdown,application/pdf,image/jpeg,image/png,image/heic,image/heif,text/plain,text/markdown," +
  [...AUDIO, "audio/*"].join(",");

/** What a file is, by its name. */
export function kindOf(file: Pick<File, "name" | "type">): Kind {
  if (file.type.startsWith("audio/") || AUDIO.some((ending) => file.name.toLowerCase().endsWith(ending)))
    return Kind.Recording;
  return /\.(jpe?g|png|heic|heif)$/i.test(file.name) ? Kind.Photo : Kind.Page;
}

export const isAudio = (file: File) => kindOf(file) === Kind.Recording;

/** A text file the page can count before it is sent; a PDF or a photo is read
 * on the server and is not counted here. */
const counted = (file: File) => /\.(txt|md)$/i.test(file.name) || /^text\//.test(file.type);

/** How long between asking whether the transcript is ready. */
export const POLL_MS = 3000;

/** The longest wait before asking again after a request that failed. */
const LONGEST_MS = 30_000;

/** How long the server answers nothing but errors before the box says the
 * recording could not be transcribed (R-1022). */
export const GIVE_UP_MS = 15 * 60_000;

/** How long an upload waits for the page to be shown and the connection to be
 * back before it is sent again anyway. */
const UNREADY_MS = 60_000;

/** The server's answers that asking again cannot change: AssemblyAI no longer
 * has the transcript, and the file is over the size taken. */
const GONE = 410;
/** The refusals that mean try again later; every other one in the 400s is final. */
const LATER = new Set([408, 429]);

/** The file a message carries: its mark and its name as a chip on one line,
 * dimmed while the server reads it, and once read a tap shows what the coach
 * was given. One its turn could not take stays dimmed, no longer said to be
 * reading (R-0830). The file itself is never kept or shown again. */
export const fileChip = (
  name: string,
  text: string | null = null,
  untaken = false,
  kind = kindOf({ name, type: "" }),
): string =>
  `<div class="file"><button class="chip file${text !== null ? "" : untaken ? " untaken" : " reading"}" type="button"` +
  `${text === null ? " disabled" : ""}>${kindMark(kind)}<span>${esc(name)}</span></button></div>`;

/** What the coach read from a document, in the sheet a tap on its chip
 * raises; a sent recording opens as a thread instead (R-1017). */
export const readSheet = (name: string, text: string): string =>
  `${closeX()}<div class="cf-t">${esc(name)}</div><p class="cf-p">What the coach read</p>` +
  `<div class="fl-text">${esc(text)}</div>`;

/** What a tap on a sent message's chip opens: a recording's thread
 * (R-1017), or what the coach read from a document; nothing while it is
 * still being read. */
export type Opens = { recording: number } | { text: string };

export const opensTo = (text: string | null, recording: number | null): Opens | null =>
  recording !== null ? { recording } : text !== null ? { text } : null;

/** The one file the next message carries. */
export class Picked {
  file: File | null = null;

  pick(file: File): void {
    this.file = file;
  }

  /** The file goes with the message, and the box is left without one. */
  take(): File | null {
    const file = this.file;
    this.file = null;
    return file;
  }
}

/** Where a recording in the box has got. */
export enum Stage {
  Uploading = "uploading",
  Transcribing = "transcribing",
  Failed = "failed",
  Silent = "silent",
  Naming = "naming",
  Named = "named",
}

/** A recording in the box, from the upload to its speakers named. */
export interface Clip {
  file: File;
  /** Whether `file` holds the sound: when the device would not store it, only
   * its name and date come back once the page reloads. */
  whole: boolean;
  /** The id its upload goes under, the same one each time it is sent again. */
  upload: string;
  /** Its message was sent before the page reloaded, and no answer had come. */
  going: boolean;
  stage: Stage;
  /** How much of the upload has gone, from 0 to 1. */
  sent: number;
  /** Recorded in the app, not picked: it has no name until it is sent. */
  made: boolean;
  /** Its last request had no answer, or the server's error: it waits to ask
   * again, and carries on by itself. */
  held: boolean;
  id: string;
  /** The diagram open when it was put in, which every call about it names. */
  diagram: number | null;
  seconds: number | null;
  /** The dollars transcribing it cost, once transcribed. */
  price: number | null;
  utterances: Utterance[];
  voices: api.Suggested[];
  /** The drawer that says who each speaker is went down without Save. */
  passed: boolean;
  draft: Draft | null;
  saved: Saved | null;
}

/** Who the speakers are no longer holds once their transcript is gone, or the
 * recording has moved to another diagram with other people in it. */
const UNSAID = { voices: undefined, draft: undefined, saved: undefined };

/** `about` is what the device kept of it, when the page has reloaded since;
 * only a picked file is kept with its own name. */
export const clipOf = (file: File, about: About | null = null, made = about?.title === undefined): Clip => ({
  file,
  whole: file.size > 0,
  upload: about?.upload ?? api.turnId(),
  going: !!about?.going,
  stage: Stage.Uploading,
  sent: 0,
  made,
  held: false,
  id: about?.transcript ?? "",
  diagram: null,
  seconds: null,
  price: null,
  utterances: [],
  voices: about?.voices ?? [],
  passed: false,
  draft: about?.draft ?? null,
  saved: about?.saved ?? null,
});

/** A transcription the recording will not be sent with is deleted at the
 * service, without the person waiting for it; the clip forgets its id. */
export function forget(clip: Clip): void {
  if (!clip.id) return;
  void api.deleteTranscription(clip.diagram, clip.id);
  clip.id = "";
}

/** A transcription that ended in error is already deleted by the server, so
 * its id is dead: nothing deletes it again, and Try again uploads the file
 * for a new one, under a new upload id, its speakers to be named anew. */
export function erred(clip: Clip): void {
  clip.id = "";
  clip.upload = api.turnId();
  clip.voices = [];
  clip.draft = null;
  clip.saved = null;
}

/** The requests about one recording that failed: how long to wait before the
 * next one, and when to stop (R-1022). Only the server's own errors count
 * towards stopping, and only for as long as nothing else came between them:
 * the time a phone was locked or away was not spent asking. */
export class Patience {
  private tries = 0;
  /** How long the server has answered nothing but errors. */
  private erring = 0;
  /** When its last error came, unless a request has been lost since. */
  private last: number | null = null;
  private wait = 0;

  answered(): void {
    this.tries = 0;
    this.erring = 0;
    this.last = null;
  }

  /** The wait before asking again, or null once the server has answered
   * nothing but errors for GIVE_UP_MS. */
  failed(error: api.Failed, now: number, longest = LONGEST_MS): number | null {
    if (error.silent) this.last = null;
    else {
      if (this.last !== null) this.erring += Math.min(now - this.last, this.wait + api.PATIENCE_MS);
      this.last = now;
      if (this.erring >= GIVE_UP_MS) return null;
    }
    this.wait = Math.min(POLL_MS * 2 ** this.tries, longest);
    this.tries += 1;
    return this.wait;
  }
}

/** What taking a recording to its transcript asks of the page. */
export interface Means {
  /** False once the clip is out of the box, or is being tried again. */
  live(): boolean;
  draw(): void;
  upload(clip: Clip): Promise<string>;
  /** The server took the upload, and `clip.id` is the transcript it started. */
  accepted(clip: Clip): void;
  ask(clip: Clip): Promise<api.Transcription>;
  /** AssemblyAI refused the file or no longer has its transcript. */
  dead(clip: Clip): void;
  /** The server refused the upload or the transcript for good, in these words. */
  refused(error: api.Failed): void;
  /** Its message turned out to be stored, so it leaves the box. */
  sent(clip: Clip): void;
  /** Waits, less when the page is shown again or the connection returns. */
  pause(ms: number): Promise<void>;
  /** Waits for the page to be shown and the connection to be back. */
  ready(): Promise<void>;
}

/** A recording in the box taken to its finished transcript, or to null when
 * the box says it could not be transcribed or no longer holds it. It asks for
 * the transcript it has, and uploads only when it has none. A failed request
 * is made again, the upload under the same id; the box shows a failure only
 * when AssemblyAI refused the file, when the server refused it for good (any
 * answer in the 400s but 408 and 429, its size among them) or answered nothing
 * but errors for GIVE_UP_MS, or when there is no transcript and no sound to
 * upload (R-1022). */
export async function transcript(clip: Clip, means: Means): Promise<api.Transcription | null> {
  const patience = new Patience();
  const show = (stage: Stage) => {
    clip.stage = stage;
    clip.held = false;
    means.draw();
  };
  const failed = () => {
    show(Stage.Failed);
    return null;
  };
  let lost = false;
  while (means.live()) {
    try {
      if (!clip.id) {
        if (!clip.whole) return failed();
        // one that waited keeps its ring until the upload moves again
        if (!clip.held) {
          clip.sent = 0;
          show(Stage.Uploading);
        }
        clip.id = await means.upload(clip);
        means.accepted(clip);
        patience.answered();
        continue;
      }
      if (clip.stage !== Stage.Transcribing) show(Stage.Transcribing);
      const answer = await means.ask(clip);
      if (!means.live()) return null;
      patience.answered();
      if (clip.held) show(Stage.Transcribing);
      if (answer.status === "completed") return answer;
      if (answer.status === "error") {
        console.warn(`AssemblyAI could not transcribe the recording: ${answer.error}`);
        means.dead(clip);
        return failed();
      }
      await means.pause(POLL_MS);
    } catch (error) {
      // asked again because the page was shown again or the connection returned
      if (error instanceof api.Dropped) continue;
      if (!(error instanceof api.Failed)) throw error;
      if (!means.live()) return null;
      console.warn(error.message);
      if (error.status === GONE) {
        // the server deletes a transcript only once its message is stored
        if (clip.going) {
          means.sent(clip);
          return null;
        }
        means.dead(clip);
        // uploaded anew by itself once, never over and over: each one is paid for
        if (lost) return failed();
        lost = true;
        clip.held = false;
        continue;
      }
      // refused for good, its size or a server not set up for it: said at once, never asked again
      if (error.status >= 400 && error.status < 500 && !LATER.has(error.status)) {
        means.refused(error);
        return failed();
      }
      // a whole upload is not repeated every half minute at a server that refuses it
      const wait = patience.failed(error, Date.now(), clip.id || error.silent ? LONGEST_MS : Infinity);
      if (wait === null) return failed();
      clip.held = true;
      means.draw();
      await means.pause(wait);
      if (!clip.id) await means.ready();
    }
  }
  return null;
}

/** Every speaker under a stand-in, "Person 1", "Person 2" in the order they
 * first talk, skipping a number a person of the diagram already goes by: as
 * the server's stand-ins are, for when its suggestions fail or never come. */
export function standIns(utterances: Utterance[], people: Person[]): api.Suggested[] {
  const taken = new Set(people.map(fullName));
  let n = 0;
  const next = () => {
    do n++;
    while (taken.has(`Person ${n}`));
    return `Person ${n}`;
  };
  return utterances
    .filter((one, i) => utterances.findIndex((other) => other.speaker === one.speaker) === i)
    .map((one) => ({
      label: one.speaker,
      said: one.text,
      suggestion: { who: api.SuggestedWho.NewPerson, person_id: null, name: next(), because: null, said_by: null, stand_in: true },
    }));
}

/** Who each speaker seems to be, and who in the diagram has no name; when
 * that fails or does not answer in time, every speaker is a stand-in, the
 * people without a name are told by the names the page holds, and the person
 * still says who is who (R-1022, R-1035). */
export async function voicesOf(
  clip: Clip,
  people: Person[],
): Promise<{ voices: api.Suggested[]; unnamed: number[] | null; heard: string[] }> {
  try {
    const answer = await api.recordingVoices(clip.diagram, clip.utterances);
    return { voices: answer.voices, unnamed: answer.unnamed_person_ids, heard: answer.names_heard };
  } catch (error) {
    if (!(error instanceof api.Failed)) throw error;
    console.warn(error.message);
    return { voices: standIns(clip.utterances, people), unnamed: null, heard: [] };
  }
}

/** A finished transcript put on its recording. Who each speaker seems to be is
 * asked, and paid for, only when no answer was kept (R-1022); speakers already
 * saved need no asking again, unless one of them has left the diagram. Asking
 * may give the diagram its own person, so the diagram is read again after it. */
export async function heard(
  clip: Clip,
  answer: api.Transcription,
  people: Person[],
  keep: (kept: { voices: api.Suggested[]; draft: Draft }) => void,
  reread: () => Promise<Person[]> = async () => people,
): Promise<void> {
  clip.seconds = answer.audio_seconds;
  clip.price = answer.price;
  clip.utterances = answer.utterances ?? [];
  // the ring turns on until the speakers are known
  if (clip.utterances.length && !clip.voices.length) {
    const { voices, unnamed, heard } = await voicesOf(clip, people);
    clip.voices = voices;
    // the suggestions, the stand-ins among them, are drafted now so a reload keeps them
    clip.draft ??= drafted(clip.file, voices, unnamed, heard);
    keep({ voices, draft: clip.draft });
    people = await reread();
  }
  if (clip.saved && !stands(clip.saved, people)) clip.saved = null;
  const told = clip.saved ? Stage.Named : Stage.Naming;
  clip.stage = clip.voices.length ? told : Stage.Silent;
}

/** Signing out lets go of what was not sent: AssemblyAI's copy of the
 * recording in the box, and of the one kept on the device, is deleted while
 * the session still may. One whose message is on its way is left to it. */
export function unsent(clip: Clip | null, about: About | null): void {
  const held = [clip && { ...clip, transcript: clip.id }, about];
  const left = new Map(held.flatMap((one) => (one?.transcript && !one.going ? [[one.transcript, one.diagram]] : [])));
  for (const [id, diagram] of left) void api.deleteTranscription(diagram, id);
}

const shown = () => document.visibilityState === "visible" && navigator.onLine;

/** Calls `act` each time the page is shown again or the connection returns,
 * until `over`. */
function onReturn(act: () => void, over: AbortSignal): void {
  const back = () => shown() && act();
  document.addEventListener("visibilitychange", back, { signal: over });
  window.addEventListener("online", back, { signal: over });
}

export async function pause(ms: number): Promise<void> {
  const over = new AbortController();
  let timer = 0;
  await new Promise<void>((done) => {
    timer = window.setTimeout(done, ms);
    onReturn(done, over.signal);
  });
  window.clearTimeout(timer);
  over.abort();
}

export async function ready(): Promise<void> {
  while (document.visibilityState !== "visible") await pause(UNREADY_MS);
  // a browser can say it is offline when it is not
  if (!navigator.onLine) await pause(UNREADY_MS);
}

/** Asks how far the transcript has got; a phone back from being locked may
 * hold a request that will never be answered, so coming back drops it, without
 * waiting for the browser to end it. */
export async function ask(clip: Clip): Promise<api.Transcription> {
  const over = new AbortController();
  try {
    return await new Promise((done, failed) => {
      onReturn(() => failed(new api.Dropped(`transcript ${clip.id}`)), over.signal);
      api.transcription(clip.diagram, clip.id, over.signal).then(done, failed);
    });
  } finally {
    over.abort();
  }
}

/** A recording being made, or one in the box not yet sent, in any state,
 * would be lost to a reload (R-1012). */
export const holding = (recording: boolean, clip: Clip | null): boolean => recording || !!clip;

const SAY_WHO = "Say who each speaker is";

/** The recording's row in the box. Going up and being transcribed are one
 * wait, with one ring. One made in the app is called Recording, and while it
 * waits says what it is doing; it is named only once it is sent. Only what
 * the person can do something about is amber: speakers not named, and a
 * failure to try again, while there is a transcript to ask for or sound to
 * upload. */
export function lookOf(clip: Clip): Look {
  const name = clip.made ? "Recording" : (clip.saved?.title ?? bare(clip.file.name));
  const look = { kind: Kind.Recording, name, held: clip.held, ...(clip.made ? { instead: "" } : {}) };
  const speakers = clip.voices.length;
  const say = (words: string) => (clip.held ? "Waiting for a connection" : words);
  // waiting to try again shows for a picked file too, so the ring never stands still with nothing beside it
  const doing = (words: string) =>
    clip.held ? { doing: "Waiting\u2026" } : clip.made ? { doing: `${words}\u2026` } : {};
  if (clip.stage === Stage.Uploading)
    return { ...look, sent: clip.sent, ...doing("Uploading"), say: say("Uploading") };
  if (clip.stage === Stage.Transcribing) return { ...look, sent: 1, ...doing("Transcribing"), say: say("Transcribing") };
  if (clip.stage === Stage.Failed)
    return { ...look, out: true, again: !!clip.id || clip.whole, say: "Could not be transcribed" };
  if (clip.stage === Stage.Silent) return { ...look, out: true, instead: "No speech", say: "No speech found" };
  if (clip.stage === Stage.Naming)
    return {
      ...look,
      values: UNNAMED,
      opens: `Recording, ${speakers} speakers not named yet. ${SAY_WHO}`,
      say: clip.passed ? `Transcribed. ${SAY_WHO}` : "",
    };
  const minutes = clip.seconds === null ? null : Math.max(1, Math.round(clip.seconds / 60));
  return {
    ...look,
    values: minutes === null ? "" : lengthOf(minutes),
    opens: `Recording, ${minutes === null ? "" : `${minutes} minutes, `}${speakers} speakers. Change who each speaker is`,
    say: "Ready to send",
  };
}

/** The name a message's attachment goes by in the thread. */
export const nameOf = (attached: File | api.Heard) => (attached instanceof File ? attached.name : attached.title);

export const kindSent = (attached: File | api.Heard): Kind =>
  attached instanceof File ? kindOf(attached) : Kind.Recording;

/** What the paperclip offers: recording in the app first, the fewest steps
 * for a person on their own (R-1015), then a file already made. */
export const MENU =
  `<div class="cf-t">Attach</div><div class="ap-acts">` +
  `<button class="fs-new" type="button" data-act="record">Record a conversation</button>` +
  `<button class="fs-new" type="button" data-act="file">Choose a file</button>` +
  `</div>`;

/** A file dropped on the chat on a computer. While the box has no place for
 * it the chat does not light up and the file is refused, and the browser never
 * opens it in the page's place. */
export function dropsOn(screen: HTMLElement, vacant: () => boolean, pick: (file: File) => void): void {
  const files = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
  screen.addEventListener("dragover", (e) => {
    if (!files(e)) return;
    e.preventDefault();
    screen.classList.toggle("dropping", vacant());
    if (!vacant()) e.dataTransfer!.dropEffect = "none";
  });
  screen.addEventListener("dragleave", (e) => {
    if (!screen.contains(e.relatedTarget as Node | null)) screen.classList.remove("dropping");
  });
  screen.addEventListener("drop", (e) => {
    if (!files(e)) return;
    e.preventDefault();
    screen.classList.remove("dropping");
    const file = e.dataTransfer!.files[0];
    if (file) pick(file);
  });
}

/** The paperclip in the chat bar, a file dropped on the chat on a computer,
 * the attachment's row in the box, and the sheet of what the coach read. A
 * recording picked, dropped or recorded is transcribed in the box and its
 * speakers named before it goes (R-1010, R-1011). */
export class Attachment {
  readonly picked = new Picked();
  private clip: Clip | null = null;
  /** Counts the recordings put in the box, so one removed stops answering. */
  private run = 0;
  private input = document.createElement("input");
  private row: AttachedRow;
  private sheet: Sheet;
  private menu: Sheet;
  private recorder: Recorder;
  /** The recording kept on the device (R-1012), picked or made in the app. */
  private kept = new KeptRecording();
  /** The recording in the message on its way to the server. */
  private going: Clip | null = null;
  private offering = false;
  private opens = new WeakMap<HTMLElement, Opens>();
  /** The sent recording whose thread is in the drawer. */
  private heard: { id: number; session: api.Recorded } | null = null;

  constructor(
    private readonly button: HTMLElement,
    private readonly field: HTMLElement,
    screen: HTMLElement,
    list: HTMLElement,
    private readonly naming: (
      voices: api.Suggested[],
      said: Utterance[],
      draft: Draft,
      changed: (draft: Draft) => void,
      sent?: boolean,
    ) => Promise<Saved | null>,
    /** Told why the box cannot send, or null once it can. */
    private readonly waits: (why: Wait | null) => void,
  ) {
    this.input.type = "file";
    this.input.accept = KINDS;
    this.input.hidden = true;
    this.input.setAttribute("aria-label", "Attach a file");
    button.after(this.input);
    this.menu = new Sheet(screen, "ap");
    this.recorder = new Recorder(screen, this.kept);
    button.addEventListener("click", () => this.menu.show(MENU));
    this.menu.panel.addEventListener("click", (e) => {
      const target = e.target as Element;
      const chosen = target.closest<HTMLElement>("[data-act]")?.dataset.act;
      if (chosen === "file") {
        this.input.value = "";
        this.input.click();
      }
      if (chosen === "record") {
        this.menu.lower();
        void this.record();
      }
    });
    screen.addEventListener("click", (e) => {
      if ((e.target as Element).closest(".fs-scrim.ap")) this.menu.lower();
    });
    // the drawer stays up behind the device's own picker, and goes down over the
    // box as the file goes into it
    this.input.addEventListener("change", () => {
      this.pick(this.input.files![0]);
      this.menu.lower();
    });
    this.input.addEventListener("cancel", () => this.menu.lower());
    this.row = new AttachedRow(field, {
      open: () => this.askWho(),
      again: () => void this.transcribe(this.clip!),
      remove: () => this.clear(true),
    });
    dropsOn(screen, () => this.vacant(), (file) => this.pick(file));
    this.sheet = new Sheet(screen, "fl");
    this.sheet.panel.addEventListener("click", (e) => {
      if (this.heard && (e.target as Element).closest("[data-speakers], .rc-thread .spk")) void this.respeak(this.heard);
    });
    screen.addEventListener("click", (e) => {
      // its own cross and scrim only: the drawer of what a speaker said is drawn the same way
      const target = e.target as Element;
      if (target === this.sheet.scrim || (this.sheet.panel.contains(target) && target.closest(".cardx"))) this.sheet.lower();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (this.sheet.up) this.sheet.lower();
      if (this.menu.up) this.menu.lower();
    });
    list.addEventListener("click", (e) => {
      const chip = (e.target as Element).closest<HTMLElement>(".bub .chip.file");
      const opens = chip && this.opens.get(chip);
      if (!opens) return;
      if ("recording" in opens) void this.thread(opens.recording);
      else this.sheet.show(readSheet(chip!.textContent!, opens.text));
    });
  }

  /** Whether the box takes an attachment. Nothing takes the place of one that
   * is in it, or of a recording being made: only the cross takes it out. */
  private vacant(): boolean {
    return !this.has() && !this.recorder.busy();
  }

  pick(file: File): void {
    if (!this.vacant()) return;
    if (isAudio(file)) return void this.choose(file);
    this.picked.pick(file);
    this.draw();
  }

  /** A picked recording, kept on the device from now on as one made in the app
   * is (R-1022). */
  private async choose(file: File): Promise<void> {
    if (!(await this.free())) return;
    this.supplant();
    const clip = clipOf(file, null, false);
    this.kept.begin(
      {
        kind: file.type,
        started: file.lastModified,
        seconds: 0,
        missed: 0,
        ...this.place(),
        title: file.name,
        upload: clip.upload,
      },
      file,
    );
    this.put(clip);
  }

  /** A recording into the box, on its way to its transcript. */
  private put(clip: Clip): void {
    clip.diagram = store.id();
    this.clip = clip;
    void this.transcribe(clip);
  }

  /** Whether another recording may take the device's one place. One made in the
   * app and left in another diagram's box is offered first: the device has the
   * only copy of it. */
  private async free(): Promise<boolean> {
    return !(await this.restore(true)) && !this.offering && this.vacant();
  }

  /** The recording left on the device makes way for another about to be kept
   * there, and its transcript goes with it (R-1022). */
  private supplant(): void {
    unsent(null, this.kept.now());
  }

  /** A recording just made, or kept from its offer: the device's copy is
   * from now on the one in this diagram's box. */
  private keep(file: File): void {
    const clip = clipOf(file, null, true);
    this.kept.mark({ upload: clip.upload, ...this.place() });
    this.put(clip);
  }

  private place() {
    return { diagram: store.id(), name: store.current().diagram?.name ?? "" };
  }

  /** What is kept from before the page reloaded or another diagram opened: a
   * recording that was in this diagram's box goes back into it and carries on
   * with the same transcript (R-1022); one still being made is offered with
   * Keep and Discard (R-1012). True when one is in the box. */
  async offer(): Promise<boolean> {
    return !this.has() && !this.kept.elsewhere(store.id()) && this.restore(false);
  }

  /** `anew` when another recording would take the kept one's place: one from
   * this diagram's box goes back into it instead, and one made in the app in
   * another diagram is offered first. */
  private async restore(anew: boolean): Promise<boolean> {
    const busy = () =>
      this.recorder.busy() || [this.clip, this.going].some((clip) => clip && this.kept.last(clip.upload));
    if (this.offering || busy()) return false;
    this.offering = true;
    try {
      const found = await this.kept.find();
      if (!found || busy() || this.has()) return false;
      const { about, pieces } = found;
      const here = about.diagram === store.id();
      if (about.upload && here) {
        this.put(clipOf(rebuilt(found), about));
        return true;
      }
      if (about.upload && !anew) return false;
      // a picked file is still where it was picked from
      if (about.title !== undefined || !pieces.length) return false;
      const file = await this.recorder.offer(found, here ? null : about.name);
      if (!file) {
        if (about.transcript) void api.deleteTranscription(about.diagram, about.transcript);
        return false;
      }
      if (!about.upload) this.keep(file);
      else {
        this.kept.mark({ ...this.place(), ...UNSAID });
        this.put(clipOf(file, { ...about, ...UNSAID }));
      }
      return true;
    } finally {
      this.offering = false;
    }
  }

  private async record(): Promise<void> {
    if (!(await this.free())) return;
    let file;
    try {
      file = await this.recorder.record(this.place(), () => this.supplant());
    } catch (refused) {
      if (!(refused instanceof DOMException)) throw refused;
      console.warn(refused.message);
      toast("Recording needs the microphone");
      return;
    }
    if (file) this.keep(file);
  }

  /** The box as it stands: the row in the paperclip's place, and the call to
   * type only while there is something to send. */
  private draw(): void {
    const file = this.picked.file;
    if (this.clip) this.row.draw(lookOf(this.clip));
    else if (file) this.row.draw({ kind: kindOf(file), name: file.name, say: "Attached" });
    else this.row.clear();
    this.button.hidden = this.has();
    this.field.parentElement!.classList.toggle("att", this.has());
    this.waits(!this.waiting() ? null : this.clip!.stage === Stage.Naming ? Wait.Names : Wait.Work);
  }

  /** The drawer that says who each speaker is, once the transcript is in. */
  askWho(): void {
    const clip = this.clip;
    if (clip && (clip.stage === Stage.Naming || clip.stage === Stage.Named)) void this.name(clip, this.run);
  }

  private async transcribe(clip: Clip): Promise<void> {
    const run = ++this.run;
    const live = () => run === this.run;
    const answer = await transcript(clip, {
      live,
      draw: () => this.draw(),
      upload: ({ diagram, file, upload }) =>
        api.startTranscription(diagram, file, upload, (sent) => {
          clip.sent = sent;
          clip.held = false;
          if (live()) this.draw();
        }),
      accepted: () => this.accepted(clip, live),
      ask,
      dead: () => this.dead(clip),
      refused: (error) => toast(api.whatFailed(error, (words) => words), true),
      sent: () => {
        if (this.kept.last(clip.upload)) this.kept.forget();
        this.empty();
      },
      pause,
      ready,
    });
    if (answer) {
      // still at AssemblyAI, so its message was never stored
      if (clip.going) this.mark(clip, { going: false });
      clip.going = false;
      await heard(
        clip,
        answer,
        store.current().record.people,
        (kept) => this.mark(clip, kept),
        async () => {
          await store.refresh(Part.Record);
          return store.current().record.people;
        },
      );
    }
    if (!live()) return;
    this.draw();
    if (clip.stage === Stage.Naming) await this.name(clip, run);
  }

  /** What became of a recording, on the device's copy when it is the one kept
   * there. */
  private mark(clip: Clip, more: Partial<About>): void {
    if (this.kept.last(clip.upload)) this.kept.mark(more);
  }

  /** The transcript an upload started is kept on the device with the
   * recording at once, so a reload carries on with it. One taken out of the
   * box meanwhile, and not kept, is deleted. */
  private accepted(clip: Clip, live: () => boolean): void {
    if (!live() && !this.kept.last(clip.upload)) return forget(clip);
    this.mark(clip, { transcript: clip.id });
  }

  private dead(clip: Clip): void {
    const kept = this.kept.last(clip.upload);
    erred(clip);
    if (kept && clip.whole) this.kept.mark({ upload: clip.upload, transcript: undefined, going: false, ...UNSAID });
    else if (kept) this.kept.forget();
  }

  /** Who each speaker is, said in the sheet that opens by itself once the
   * transcript is in; going down without Save leaves the row to tap again,
   * with what was chosen so far. */
  private async name(clip: Clip, run: number): Promise<void> {
    const saved = await this.naming(clip.voices, clip.utterances, clip.draft ?? drafted(clip.file, clip.voices), (draft) => {
      clip.draft = draft;
      this.mark(clip, { draft });
    });
    if (run !== this.run) return;
    if (saved) {
      clip.saved = saved;
      this.mark(clip, { saved });
      clip.stage = Stage.Named;
    } else clip.passed = true;
    this.draw();
  }

  /** The box emptied without sending. Removed by the person, a recording is
   * deleted at the transcription service, without waiting for it, and from the
   * device. Emptied for another diagram, one kept on the device stays there
   * with its transcript, and is back in the box when this diagram opens. */
  clear(removed = false): void {
    if (this.clip && (removed || !this.kept.holds(this.clip.upload))) {
      forget(this.clip);
      if (this.kept.last(this.clip.upload)) this.kept.forget();
    }
    this.empty();
  }

  /** About to sign out. The box and the device keep the recording until the
   * session is over: with no connection there is no signing out. */
  signingOut(): void {
    unsent(this.clip, this.kept.now());
  }

  /** Signed out: a recording not sent goes, as words not sent do, and none
   * stays on the device. */
  signedOut(): void {
    this.empty();
    this.recorder.drop();
    this.kept.forget();
  }

  private empty(): void {
    this.run += 1;
    this.clip = null;
    this.picked.take();
    this.draw();
  }

  /** A new release waits while this is true. */
  holding(): boolean {
    return holding(this.recorder.busy(), this.clip);
  }

  /** Whether the box holds something to send with the message. */
  has(): boolean {
    return !!this.picked.file || !!this.clip;
  }

  /** What transcribing the recording in the box cost; null when the box
   * holds no recording. */
  transcribed(): number | null {
    return this.clip ? this.clip.price! : null;
  }

  /** A recording still on its way to being named holds the message back. */
  waiting(): boolean {
    return !!this.clip && this.clip.stage !== Stage.Named;
  }

  /** The words the page can count before sending: a text file's, or a
   * recording's transcript, priced the same way (R-1011). */
  async text(): Promise<string> {
    if (this.clip) return this.clip.utterances.map((one) => one.text).join("\n");
    const file = this.picked.file;
    return file && counted(file) ? file.text() : "";
  }

  /** What the message goes with; the box is left without it. A recording's
   * copy on the device stays until the message is stored. */
  take(): File | api.Heard | null {
    const clip = this.clip;
    const file = this.picked.file;
    this.empty();
    if (!clip) return file;
    this.mark(clip, { going: true });
    this.going = clip;
    return { transcription: clip.id, ...clip.saved! };
  }

  /** The message `attached` went with is stored: the device's copy goes. */
  sent(attached: File | api.Heard | null): void {
    const clip = this.landed(attached);
    if (clip && this.kept.last(clip.upload)) this.kept.forget();
  }

  /** The server would not take the message: a recording kept on the device
   * goes back into the box; of one no longer there, the transcript goes. */
  refused(attached: File | api.Heard | null): void {
    const clip = this.landed(attached);
    if (!clip) return;
    if (!this.kept.holds(clip.upload)) return forget(clip);
    this.kept.mark({ going: false });
    void this.offer();
  }

  private landed(attached: File | api.Heard | null): Clip | null {
    const clip = this.going;
    if (!clip || !attached || attached instanceof File || attached.transcription !== clip.id) return null;
    this.going = null;
    return clip;
  }

  /** A message's file chip, put on its bubble or filled in once read; a
   * recording's opens the session its turns are kept in. */
  show(
    bubble: HTMLElement,
    name: string,
    text: string | null = null,
    untaken = false,
    recording: number | null = null,
    kind = recording === null ? kindOf({ name, type: "" }) : Kind.Recording,
  ): void {
    const opens = opensTo(text, recording);
    bubble.querySelector(":scope > .file")?.remove();
    // a sent recording opens its thread even if no transcript text came with it
    bubble.insertAdjacentHTML("afterbegin", fileChip(name, opens ? (text ?? "") : null, untaken, kind));
    if (opens) this.opens.set(bubble.querySelector<HTMLElement>(":scope > .file > .chip")!, opens);
    if (recording !== null) bubble.dataset.recording = String(recording);
  }

  /** A sent recording, as a chat thread in a drawer of its own (R-1017). */
  private async thread(id: number): Promise<void> {
    try {
      this.told(id, await api.recording(id));
    } catch (error) {
      toast(api.whatFailed(error), true);
    }
  }

  /** The thread drawn, or drawn again in place under its speakers' new names. */
  private told(id: number, session: api.Recorded): void {
    this.heard = { id, session };
    const lines = session.statements;
    const side = sidesOf(lines, store.current().diagram?.person_id ?? null);
    const speakers = `<button class="stepbtn" type="button" data-speakers>Change speakers</button>`;
    this.sheet.show(threadSheet(session.title ?? "", session.date, lines, side, speakers));
    dragScroll(this.sheet.panel.querySelector<HTMLElement>(".rc-thread")!);
  }

  /** Who each speaker of a sent recording is, said again; its title stays. */
  private async respeak({ id, session }: { id: number; session: api.Recorded }): Promise<void> {
    const { voices, said, draft, ids } = spokenDraft(
      session.statements,
      session.title ?? "",
      session.date ?? "",
      session.unnamed_person_ids,
    );
    const saved = await this.naming(voices, said, draft, () => {}, true);
    if (!saved) return;
    try {
      this.told(id, await api.saveSpeakers(id, respoken(saved.voices, ids)));
    } catch (error) {
      toast(api.whatFailed(error), true);
    }
  }

  /** The chips still reading once a turn has failed: none is read any more. */
  untaken(thread: HTMLElement): void {
    for (const chip of thread.querySelectorAll(".bub > .file > .chip.reading"))
      chip.classList.replace("reading", "untaken");
  }
}
