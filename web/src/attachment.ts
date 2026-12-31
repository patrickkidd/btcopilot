import * as api from "./api";
import { AttachedRow, Kind, kindMark, lengthOf, type Look, UNNAMED, Wait } from "./attachedrow";
import { closeX, esc } from "./dom";
import { dragScroll } from "./drag";
import type { KeptRecording } from "./keptrecording";
import { NO_MICROPHONE, Recorder } from "./recorder";
import { bare, type Draft, drafted, fullName, respoken, type Saved, savedDraft, spokenDraft, stands } from "./recording";
import { Sheet } from "./sheet";
import { sidesOf, threadSheet } from "./spoken";
import { Part, store } from "./store";
import { toast } from "./toast";
import type { Person, Utterance } from "./types";
import { TOO_LARGE, Unsent } from "./unsent";
import { lapsed, UnsentDevice } from "./unsentdevice";

/** iOS greys out every file in the Files picker for "audio/*" alone; the
 * endings let it pick them. */
export const AUDIO = [
  ".m4a", ".mp3", ".wav", ".aac", ".flac", ".ogg", ".opus", ".wma", ".amr", ".aif", ".aiff", ".caf", ".qta", ".webm",
];

/** What it offers for the rest of a recording that was cut off. */
const SOUNDS = [...AUDIO, "audio/*"].join(",");

/** What the picker offers; the server says what it takes and refuses the rest
 * in its own words. A recording is one more kind of document (R-1011). */
export const KINDS =
  ".pdf,.jpg,.jpeg,.png,.heic,.heif,.txt,.text,.md,.markdown,application/pdf,image/jpeg,image/png,image/heic,image/heif,text/plain,text/markdown," +
  SOUNDS;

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

/** The recording is no longer on the server: sent, or removed. */
const GONE = 404;
const EXPIRED = 410;
/** Signed out meanwhile: no refusal of the recording itself. */
const SIGNED_OUT = 401;
/** The refusals that mean try again later; every other one in the 400s is final. */
const LATER = new Set([408, 429]);

/** Refused for good: asking again cannot change it. */
const final = ({ status }: api.Failed) => status >= 400 && status < 500 && !LATER.has(status);

/** Waits out a failed request before it is made again; true when the refusal is final. */
async function backOff(
  error: unknown,
  patience: Patience,
  wait: (ms: number) => Promise<void>,
): Promise<boolean> {
  if (!(error instanceof api.Failed)) throw error;
  console.warn(error.message);
  if (final(error)) return true;
  await wait(patience.failed(error, Date.now()) ?? LONGEST_MS);
  return false;
}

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
  Expired = "expired",
  Naming = "naming",
  Named = "named",
}

/** A recording in the box, from the upload to its speakers named. */
export interface Clip {
  unsent: Unsent;
  stage: Stage;
  /** Recorded in the app, not picked: it has no name until it is sent. */
  made: boolean;
  /** It came from the server's list: another device made it. */
  elsewhere: boolean;
  /** Its last request had no answer, or the server's error: it waits to ask
   * again, and carries on by itself. */
  held: boolean;
  /** Counts the times it was taken up, so only the last carries it on. */
  turn: number;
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

/** With what the device kept of it, when the page has reloaded since; only a
 * picked file has a name of its own. */
export const clipOf = (unsent: Unsent): Clip => ({
  unsent,
  stage: Stage.Uploading,
  made: unsent.about.title === undefined,
  elsewhere: false,
  held: false,
  turn: 0,
  seconds: null,
  price: null,
  utterances: [],
  voices: unsent.about.voices ?? [],
  passed: false,
  draft: unsent.about.draft ?? null,
  saved: unsent.about.saved ?? null,
});

/** Made or picked on another device and not all on the server: only the
 * person's answer here, or that device, takes it further. */
const waits = ({ elsewhere, unsent }: Clip) => elsewhere && (!unsent.about.stopped || unsent.missing());

/** Another device goes on with it: a part newer than any of this device's. */
const goneOn = ({ unsent }: Clip, { parts }: api.UnsentRecording) =>
  !unsent.about.stopped && unsent.up() && !unsent.kept.parts.includes(parts.at(-1)!.part);

/** The next transcript may tell the speakers apart otherwise, so who they are
 * goes with the one that failed. */
export function unsaid(clip: Clip): void {
  Object.assign(clip, { voices: [], draft: null, saved: null });
  clip.unsent.kept.mark({ voices: undefined, draft: undefined, saved: undefined });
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
  failed(error: Pick<api.Failed, "silent">, now: number, longest = LONGEST_MS): number | null {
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

/** Sends a recording on while it is being made. It never stops the recording:
 * what the server refuses stays on the phone until Stop, when the box says so.
 * Answers with the refusal, or null once the recording is stopped. */
export async function sendOn(unsent: Unsent, wait: (ms: number) => Promise<void> = pause): Promise<api.Failed | null> {
  const patience = new Patience();
  while (!unsent.about.stopped && !unsent.removed) {
    if (unsent.idle()) {
      await unsent.more();
      continue;
    }
    try {
      await unsent.step();
      patience.answered();
    } catch (error) {
      if (!(error instanceof api.Failed)) throw error;
      console.warn(error.message);
      if (final(error) && error.status !== SIGNED_OUT) {
        unsent.refuse();
        return error;
      }
      await wait(patience.failed(error, Date.now()) ?? LONGEST_MS);
    }
  }
  return null;
}

/** Deletes on the server what the person discarded or removed, asking again
 * until it answers. Refused, it is asked again when the page next opens. */
export async function letGo(unsent: Unsent, wait: (ms: number) => Promise<void> = pause): Promise<void> {
  const patience = new Patience();
  while (true)
    try {
      return await unsent.remove();
    } catch (error) {
      if (await backOff(error, patience, wait)) return;
    }
}

/** What taking a recording to its transcript asks of the page. */
export interface Means {
  /** False once the clip has nothing more to do, or is being tried again. */
  live(): boolean;
  draw(): void;
  ask(clip: Clip): Promise<api.UnsentRecording>;
  /** The server refused the sound or the transcript for good, in these words. */
  refused(error: api.Failed): void;
  /** It is no longer on the server and none of its sound is here: it was sent,
   * or removed on another device. */
  left(clip: Clip): void;
  /** Waits, less when the page is shown again or the connection returns. */
  pause(ms: number): Promise<void>;
  /** Waits for the page to be shown and the connection to be back. */
  ready(): Promise<void>;
}

/** A stopped recording taken to its finished transcript, or to null when the
 * box says it could not be transcribed or no longer holds it. What is left of
 * its sound goes up, then Stop, then its row is read until the transcript is
 * in. A failed request is made again; the box shows a failure only when the
 * transcription failed, when the server refused it for good (any answer in the
 * 400s but 408 and 429, its size among them) or answered nothing but errors
 * for GIVE_UP_MS, or when part of a picked file is nowhere here, and is to be
 * picked again (R-1022, R-1057). */
export async function transcript(clip: Clip, means: Means): Promise<api.UnsentRecording | null> {
  const { unsent } = clip;
  const patience = new Patience();
  const show = (stage: Stage) => {
    clip.stage = stage;
    clip.held = false;
    means.draw();
  };
  const failed = () => {
    unsent.giveUp();
    show(Stage.Failed);
    return null;
  };
  const step = () => (unsent.up() ? Stage.Transcribing : Stage.Uploading);
  while (means.live()) {
    try {
      if (!unsent.settled()) {
        if (unsent.missing()) return failed();
        // one that waited keeps its ring until the upload moves again
        if (!clip.held) show(step());
        await unsent.step();
        patience.answered();
        if (!means.live()) return null;
        if (clip.held) show(step());
        // the server is still sending it on, begun by a request that got no answer
        if (unsent.row!.state === api.RecordingState.Stopped) await means.pause(POLL_MS);
        continue;
      }
      const { state } = unsent.row!;
      if (state === api.RecordingState.Transcribed) {
        // the ring turns on until the speakers are known
        if (clip.stage !== Stage.Naming && clip.stage !== Stage.Named) show(Stage.Transcribing);
        return unsent.row;
      }
      if (state !== api.RecordingState.Transcribing) {
        unsaid(clip);
        if (state !== api.RecordingState.Expired) return failed();
        show(Stage.Expired);
        return null;
      }
      if (clip.stage !== Stage.Transcribing) show(Stage.Transcribing);
      const row = await means.ask(clip);
      if (!means.live()) return null;
      unsent.held(row);
      patience.answered();
      if (clip.held) show(Stage.Transcribing);
      if (row.state === api.RecordingState.Transcribing) await means.pause(POLL_MS);
    } catch (error) {
      // asked again because the page was shown again or the connection returned
      if (error instanceof api.Dropped) continue;
      if (!(error instanceof api.Failed)) throw error;
      if (!means.live()) return null;
      console.warn(error.message);
      if (error.status === GONE && !unsent.whole()) {
        means.left(clip);
        return null;
      }
      // it has expired, and its row says so
      if (error.status === EXPIRED && !unsent.fresh) {
        unsent.reread();
        continue;
      }
      // refused for good, its size or a server not set up for it: said at once, never asked again
      if (final(error)) {
        if (error.status !== SIGNED_OUT) unsent.refuse();
        means.refused(error);
        return failed();
      }
      // a whole recording is not sent on every half minute to a service that refuses it
      const sending = unsent.up() && !unsent.settled();
      const wait = patience.failed(error, Date.now(), sending && !error.silent ? Infinity : LONGEST_MS);
      if (wait === null) return failed();
      clip.held = true;
      means.draw();
      await means.pause(wait);
      if (!unsent.settled()) await means.ready();
    }
  }
  return null;
}

/** The first thing each speaker says. */
const firsts = (utterances: Utterance[]) =>
  utterances.filter((one, i) => utterances.findIndex((other) => other.speaker === one.speaker) === i);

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
  return firsts(utterances).map((one) => ({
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
    const answer = await api.recordingVoices(clip.unsent.about.diagram, clip.utterances);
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
  answer: api.UnsentRecording,
  people: Person[],
  keep: (kept: { voices: api.Suggested[]; draft: Draft }) => void,
  reread: () => Promise<Person[]> = async () => people,
): Promise<void> {
  clip.seconds = answer.seconds;
  clip.price = answer.price;
  clip.utterances = answer.utterances ?? [];
  // saved on another device: who they are is known, and nothing is suggested
  if (answer.voices && !clip.saved) {
    clip.saved = { voices: answer.voices, title: answer.title!, date: answer.recorded_on! };
    clip.draft = savedDraft(clip.saved);
    clip.voices = firsts(clip.utterances).map((one) => ({ label: one.speaker, said: one.text, suggestion: null }));
  }
  // the ring turns on until the speakers are known
  if (clip.utterances.length && !clip.voices.length) {
    const { voices, unnamed, heard } = await voicesOf(clip, people);
    clip.voices = voices;
    // the suggestions, the stand-ins among them, are drafted now so a reload keeps them
    const { name, about } = clip.unsent;
    clip.draft ??= {
      ...drafted({ name, lastModified: about.started }, voices, unnamed, heard),
      // the name and day the device that made it gave it
      title: answer.title!,
      date: answer.recorded_on!,
    };
    keep({ voices, draft: clip.draft });
    people = await reread();
  }
  if (clip.saved && !stands(clip.saved, people)) clip.saved = null;
  const told = clip.saved ? Stage.Named : Stage.Naming;
  clip.stage = clip.voices.length ? told : Stage.Silent;
}

const shown = () => document.visibilityState === "visible" && navigator.onLine;

/** How long no sound reaches the server before a recording never stopped is
 * offered on the person's other devices. */
const QUIET_MS = 120_000;

/** Another device is still making it, or still sending the file picked there:
 * nothing of it shows here. */
const underWay = ({ state, updated_at }: api.UnsentRecording) =>
  state === api.RecordingState.Recording && api.serverNow() - Date.parse(updated_at) < QUIET_MS;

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
export async function ask({ unsent }: Clip): Promise<api.UnsentRecording> {
  const { id } = unsent.row!;
  const over = new AbortController();
  try {
    return await new Promise((done, failed) => {
      onReturn(() => failed(new api.Dropped(`recording ${id}`)), over.signal);
      api.unsentRecording(id, over.signal).then(done, failed);
    });
  } finally {
    over.abort();
  }
}

const SAY_WHO = "Say who each speaker is";

/** The recording's row in the box. Going up and being transcribed are one
 * wait, with one ring. One made in the app is called Recording, and while it
 * waits says what it is doing; it is named only once it is sent. Only what
 * the person can do something about is amber: speakers not named, and a
 * failure to try again. */
export function lookOf(clip: Clip): Look {
  const name = clip.made ? "Recording" : (clip.saved?.title ?? bare(clip.unsent.name));
  const look = { kind: Kind.Recording, name, held: clip.held, ...(clip.made ? { instead: "" } : {}) };
  const speakers = clip.voices.length;
  const say = (words: string) => (clip.held ? "Waiting for a connection" : words);
  // waiting to try again shows for a picked file too, so the ring never stands still with nothing beside it
  const doing = (words: string) =>
    clip.held ? { doing: "Waiting\u2026" } : clip.made ? { doing: `${words}\u2026` } : {};
  if (clip.stage === Stage.Uploading)
    return { ...look, sent: clip.unsent.share(), ...doing("Uploading"), say: say("Uploading") };
  if (clip.stage === Stage.Transcribing) return { ...look, sent: 1, ...doing("Transcribing"), say: say("Transcribing") };
  if (clip.stage === Stage.Failed)
    return { ...look, out: true, again: true, say: "Could not be transcribed" };
  if (clip.stage === Stage.Silent) return { ...look, out: true, instead: "No speech", say: "No speech found" };
  if (clip.stage === Stage.Expired) return { ...look, out: true, instead: "Expired", say: "Expired" };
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

/** The menu's buttons, by the mark each carries. */
enum Act {
  Record = "record",
  File = "file",
}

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
  /** Unsent recordings of other diagrams, or waiting for the box: each goes on
   * to the server, and is back when its own diagram opens. */
  private aside: Clip[] = [];
  private input = document.createElement("input");
  private row: AttachedRow;
  private sheet: Sheet;
  private menu: Sheet;
  private recorder: Recorder;
  /** The recording in the message on its way to the server. */
  private going: Clip | null = null;
  /** The recordings being sent on as they are made, or as they were left. */
  private followed = new Set<Unsent>();
  /** The recording being made. */
  private making: Unsent | null = null;
  /** The recordings sent or removed from here, by the server's ids: a list
   * read a moment before may still hold them. */
  private past = new Set<number>();
  /** Counts the times the server's list was asked for, so only the last is. */
  private looks = 0;
  /** This diagram's list is being kept up with. */
  private open = false;
  /** The recording whose drawer Who is each speaker is up. */
  private asking: Clip | null = null;
  /** Discarded or removed, and still to be deleted on the server. */
  private leaving = new Set<Unsent>();
  /** What an earlier page left on the device is read once. */
  private gathered: Promise<void> | null = null;
  private offering: Promise<boolean> | null = null;
  private recording: Promise<void> | null = null;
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
      keep?: (saved: Saved) => Promise<void>,
    ) => Promise<Saved | null>,
    /** Told why the box cannot send, or null once it can. */
    private readonly waits: (why: Wait | null) => void,
    private readonly device: UnsentDevice,
    /** Takes down the drawer that says who each speaker is. */
    private readonly unasked: () => void,
  ) {
    onReturn(() => this.open && void this.look(), new AbortController().signal);
    this.input.type = "file";
    this.input.hidden = true;
    this.input.setAttribute("aria-label", "Attach a file");
    button.after(this.input);
    this.menu = new Sheet(screen, "ap");
    this.recorder = new Recorder(screen);
    button.addEventListener("click", () => this.menu.show(MENU));
    this.menu.panel.addEventListener("click", (e) => {
      const target = e.target as Element;
      const chosen = target.closest<HTMLElement>("[data-act]")?.dataset.act;
      if (chosen === Act.File) this.browse(KINDS);
      if (chosen === Act.Record) {
        this.menu.lower();
        this.recording = this.record();
      }
    });
    screen.addEventListener("click", (e) => {
      if ((e.target as Element).closest(".fs-scrim.ap")) this.menu.lower();
    });
    // the drawer stays up behind the device's own picker, and goes down over the
    // box as the file goes into it
    this.input.addEventListener("change", () => {
      // the file that was cut off goes up from the start, in the place of its part
      const [file] = this.input.files!;
      if (this.clip?.unsent.missing()) this.refill(this.clip, file);
      else this.pick(file);
      this.menu.lower();
    });
    this.input.addEventListener("cancel", () => this.menu.lower());
    this.row = new AttachedRow(field, {
      open: () => this.askWho(),
      again: () => {
        if (this.clip!.unsent.missing()) return this.browse(SOUNDS);
        this.clip!.unsent.again();
        void this.transcribe(this.clip!);
      },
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

  /** The device's own picker. */
  private browse(accept: string): void {
    this.input.accept = accept;
    this.input.value = "";
    this.input.click();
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

  /** A picked recording, kept from now on as one made in the app is (R-1022). */
  private async choose(file: File): Promise<void> {
    if (await this.free()) this.start(file);
  }

  private refill(cut: Clip, file: File): void {
    this.discard(cut.unsent);
    this.start(file);
  }

  private start(file: File): void {
    const kept = this.device.begin({
      kind: file.type,
      started: file.lastModified,
      seconds: 0,
      missed: 0,
      diagram: store.id(),
      title: file.name,
      size: file.size,
      stopped: true,
    });
    kept.file(file);
    this.put(clipOf(new Unsent(kept, [[file]])));
  }

  /** A recording into the box, on its way to its transcript. */
  private put(clip: Clip): void {
    this.aside = this.aside.filter((one) => one !== clip);
    this.clip = clip;
    void this.transcribe(clip);
    // at once, as it stands: its next step may be a minute away
    this.draw();
  }

  /** Into the box when its diagram is open and the box is empty; otherwise it
   * waits for both, still on its way to the server. */
  private seat(clip: Clip): void {
    if (this.here(clip) && !this.has()) return this.put(clip);
    this.aside.push(clip);
    void this.transcribe(clip);
  }

  private here(clip: Clip): boolean {
    return clip.unsent.about.diagram === store.id();
  }

  /** One of this diagram that waits goes back into the box before another is
   * begun. */
  private async free(): Promise<boolean> {
    return !(await this.offer()) && this.vacant();
  }

  /** What is kept of this diagram's from before the page reloaded or another
   * diagram opened, the oldest first: one that was stopped goes back into the
   * box and carries on (R-1022, R-1057); one still being made is offered with
   * Go on recording, Keep and Discard (R-1012, R-1068). True when one is in the box. */
  offer(): Promise<boolean> {
    return (this.offering ??= this.restore().finally(() => (this.offering = null)));
  }

  private async restore(): Promise<boolean> {
    await (this.gathered ??= this.gather());
    while (this.vacant()) {
      const clip = this.aside.find((one) => this.here(one));
      if (!clip) return false;
      if (!clip.unsent.about.stopped) {
        this.follow(clip.unsent);
        const made = await this.recorder.offer(clip.unsent, clip.elsewhere, () => this.goOn(clip.unsent));
        this.making = null;
        if (!made) continue;
        this.aside = this.aside.filter((one) => one !== clip);
        this.made(clip.unsent, made.keep);
      } else this.put(clip);
    }
    return !!this.clip;
  }

  /** The person goes on with a recording cut off: from now on it is one being
   * made here. */
  private goOn(unsent: Unsent): void {
    this.aside = this.aside.filter((one) => one.unsent !== unsent);
    this.making = unsent;
    unsent.goOn();
    this.follow(unsent);
  }

  /** Sent on while it is being made, by one loop at a time; past the size the
   * server takes, it stops. */
  private follow(unsent: Unsent): void {
    if (this.followed.has(unsent)) return;
    this.followed.add(unsent);
    void sendOn(unsent).then((refused) => {
      this.followed.delete(unsent);
      if (refused?.status === TOO_LARGE) this.recorder.full(unsent);
    });
  }

  /** Every recording the device kept, taken up again, but for one another tab
   * has: that one only once the tab is closed. */
  private async gather(): Promise<void> {
    for (const kept of await this.device.all())
      if (await this.device.hold(kept.id)) await this.resume(kept);
      else void this.inherit(kept.id);
  }

  private async inherit(id: string): Promise<void> {
    await this.device.hold(id, true);
    // as the other tab left it, unless it was sent or removed there
    const kept = (await this.device.all()).find((one) => one.id === id);
    if (!kept) return;
    await this.resume(kept);
    await this.offer();
  }

  /** It goes on to the server from the bytes held there, whichever diagram is
   * open. */
  private async resume(kept: KeptRecording): Promise<void> {
    if (lapsed(kept.about)) return kept.forget();
    const sound = await kept.sound();
    const { row, stopped, removed } = kept.about;
    const silent = sound.every((part) => !part.length);
    if (silent && row === undefined) return kept.forget();
    const clip = clipOf(new Unsent(kept, sound));
    if (removed) return this.discard(clip.unsent);
    // another tab showed the same recording from the server, and has closed
    if (silent && this.hand().some((one) => one.about.row === row)) return kept.forget();
    this.aside.push(clip);
    if (stopped) void this.transcribe(clip);
    else this.follow(clip.unsent);
  }

  private async record(): Promise<void> {
    if (!(await this.free())) return;
    let made;
    try {
      made = await this.recorder.record((kind, started) => {
        const unsent = new Unsent(this.device.begin({ kind, started, seconds: 0, missed: 0, diagram: store.id() }));
        this.making = unsent;
        this.follow(unsent);
        return unsent;
      }, () => this.goOn(this.making!));
    } catch (refused) {
      if (!(refused instanceof DOMException)) throw refused;
      console.warn(refused.message);
      toast(NO_MICROPHONE);
      return;
    }
    this.making = null;
    this.made(made!.unsent, made!.keep);
  }

  /** The diagram open is drawn: what waits here goes back into the box, and
   * the server is asked for the rest, once for each opening. */
  opened(): void {
    if (!this.open) {
      this.open = true;
      void this.look();
    }
    void this.offer();
  }

  /** The recordings this page has, wherever they have got. */
  private hand(): Unsent[] {
    const clips = [this.clip, this.going, ...this.aside].flatMap((clip) => (clip ? [clip.unsent] : []));
    return [...clips, ...this.leaving, ...(this.making ? [this.making] : [])];
  }

  /** The server's list of this diagram's unsent recordings, asked for until it
   * answers: when the diagram opens, when the page is shown again and when the
   * connection returns. */
  private async look(): Promise<void> {
    const at = store.id();
    const turn = ++this.looks;
    const patience = new Patience();
    await (this.gathered ??= this.gather());
    while (turn === this.looks) {
      const known = new Set(this.hand().map((one) => one.about.row));
      try {
        const rows = await api.unsentRecordings(at);
        // a word sent meanwhile may be what the list shows, so its answer comes first
        await Promise.all(this.hand().filter((one) => !one.about.stopped).map((one) => one.still()));
        if (turn !== this.looks) return;
        this.match(rows, known);
        return void this.offer();
      } catch (error) {
        if (await backOff(error, patience, pause)) return;
      }
    }
  }

  /** What this page has, set against the server's list; `known` is what it had
   * when the list was asked for. */
  private match(rows: api.UnsentRecording[], known: Set<number | undefined>): void {
    for (const clip of [this.clip, ...this.aside]) {
      if (!clip || !this.here(clip)) continue;
      const { unsent } = clip;
      const row = rows.find((one) => one.id === unsent.about.row);
      if (!row) {
        if (unsent.about.row !== undefined && known.has(unsent.about.row) && (!unsent.whole() || unsent.expired())) this.left(clip);
      } else if (!unsent.about.stopped && row.state !== api.RecordingState.Recording) {
        // kept on another device while it was offered here
        unsent.stop();
        this.recorder.withdraw(unsent);
        void this.transcribe(clip);
      } else if (row.state === api.RecordingState.Expired && clip.stage !== Stage.Expired && !unsent.fresh) {
        unsent.held(row);
        if (this.asking === clip) this.unasked();
        void this.transcribe(clip);
      } else if ((waits(clip) || goneOn(clip, row)) && underWay(row) && unsent.others(row)) {
        // the device that made it is back and goes on, or another one does
        this.aside = this.aside.filter((one) => one !== clip);
        this.recorder.withdraw(unsent);
        unsent.leave();
        if (this.clip === clip) this.empty();
      } else unsent.alone = true;
    }
    const here = new Set(this.hand().map((one) => one.about.row));
    for (const row of rows) if (!here.has(row.id) && !this.past.has(row.id) && !underWay(row)) this.aside.push(this.adopted(row));
  }

  private adopted(row: api.UnsentRecording): Clip {
    const unsent = new Unsent(
      this.device.adopt({
        kind: "",
        started: Date.parse(row.created_at),
        seconds: row.seconds ?? 0,
        missed: 0,
        diagram: row.diagram_id,
        row: row.id,
        parts: [],
        // a picked file was never being made: it belongs in the box as it is
        stopped: row.state !== api.RecordingState.Recording || row.file_name !== null,
        ...(row.file_name === null ? {} : { title: row.file_name }),
      }),
    );
    Object.assign(unsent, { row, alone: true, found: row.bytes });
    return { ...clipOf(unsent), elsewhere: true };
  }

  private made(unsent: Unsent, keep: boolean): void {
    if (!keep) return this.discard(unsent);
    unsent.stop();
    this.seat(clipOf(unsent));
  }

  private passed({ about }: Unsent): void {
    if (about.row !== undefined) this.past.add(about.row);
  }

  private discard(unsent: Unsent): void {
    unsent.drop();
    this.leaving.add(unsent);
    void letGo(unsent).then(() => {
      this.leaving.delete(unsent);
      this.passed(unsent);
    });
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
    if (clip && (clip.stage === Stage.Naming || clip.stage === Stage.Named)) void this.name(clip);
  }

  private async transcribe(clip: Clip): Promise<void> {
    const turn = ++clip.turn;
    const { unsent } = clip;
    const shown = () => this.clip === clip;
    // out of the box it goes on only until the server alone takes it from there
    const live = () => turn === clip.turn && !unsent.removed && (shown() || !unsent.settled());
    const row = await transcript(clip, {
      live,
      draw: () => shown() && this.draw(),
      ask,
      refused: (error) => shown() && toast(api.whatFailed(error, (words) => words), true),
      left: () => this.left(clip),
      pause,
      ready,
    });
    if (!row || !shown()) return;
    // still on the server, so its message was never stored
    if (unsent.about.going) unsent.kept.mark({ going: false });
    await heard(
      clip,
      row,
      store.current().record.people,
      (kept) => unsent.kept.mark(kept),
      async () => {
        await store.refresh(Part.Record);
        return store.current().record.people;
      },
    );
    if (turn !== clip.turn || !shown()) return;
    this.draw();
    if (clip.stage === Stage.Naming) await this.name(clip);
  }

  /** Who each speaker is, said in the sheet that opens by itself once the
   * transcript is in; going down without Save leaves the row to tap again,
   * with what was chosen so far. */
  private async name(clip: Clip): Promise<void> {
    const { unsent } = clip;
    this.asking = clip;
    const saved = await this.naming(
      clip.voices,
      clip.utterances,
      clip.draft!,
      (draft) => {
        clip.draft = draft;
        unsent.kept.mark({ draft });
      },
      false,
      async ({ voices, title, date }) =>
        unsent.held(await api.changeRecording(unsent.row!.id, { voices, title, recorded_on: date })),
    );
    if (this.asking === clip) this.asking = null;
    if (saved) {
      clip.saved = saved;
      unsent.kept.mark({ saved });
      clip.stage = Stage.Named;
    } else clip.passed = true;
    if (this.clip === clip) this.draw();
  }

  /** The box emptied without sending. Removed by the person, a recording is
   * deleted on the server and from the device. Emptied for another diagram, it
   * is kept, and is back in the box when its own diagram opens. */
  clear(removed = false): void {
    const clip = this.clip;
    if (clip && removed) this.discard(clip.unsent);
    else if (clip) this.aside.unshift(clip);
    if (!removed) {
      // what another device may go on with is asked for anew
      this.aside = this.aside.filter((one) => !waits(one));
      this.open = false;
      this.looks += 1;
    }
    this.empty();
    if (removed) void this.offer();
  }

  /** Signing out keeps every recording not sent: one being made is stopped,
   * and its sound goes to the server while the session still holds, as does
   * what the person removed from it. What the server does not take is no reason
   * to stay signed in. */
  async signingOut(): Promise<void> {
    if (this.recorder.finish()) await Promise.all([this.recording, this.offering]);
    await (this.gathered ??= this.gather());
    for (const clip of [this.clip, ...this.aside]) await clip?.unsent.finish();
    for (const unsent of this.leaving)
      try {
        await unsent.remove();
      } catch (error) {
        if (!(error instanceof api.Failed)) throw error;
        console.warn(error.message);
      }
  }

  /** Signed out: nothing of the person's stays in the box, and on the device
   * only sound that is nowhere else, and that a recording is still to be deleted
   * on the server, each for when the same person signs in again (R-1055). */
  signedOut(): void {
    const ours = this.hand();
    for (const unsent of ours)
      if (unsent.only() || this.leaving.has(unsent)) unsent.rest();
      else unsent.leave();
    this.aside = [];
    this.leaving.clear();
    this.open = false;
    this.looks += 1;
    this.empty();
    void this.device.clear(new Set(ours.map((one) => one.kept.id)));
  }

  private empty(): void {
    this.clip = null;
    this.picked.take();
    this.draw();
  }

  /** Sent, or removed on another device. */
  private left(clip: Clip): void {
    clip.unsent.leave();
    this.passed(clip.unsent);
    this.aside = this.aside.filter((one) => one !== clip);
    this.recorder.withdraw(clip.unsent);
    if (this.asking === clip) this.unasked();
    if (this.clip !== clip) return;
    this.empty();
    void this.offer();
  }

  /** A new release waits while this is true: a recording is being made, or
   * sound is not on the server yet. One the server refused in another diagram
   * holds nothing back, since the device keeps it across the reload. */
  holding(): boolean {
    return (
      this.recorder.making() ||
      this.hand().some((one) => one.only() && !one.expired() && !(one.refused && one.kept.safe && one !== this.clip?.unsent))
    );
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

  /** What the message goes with; the box is left without it. What the device
   * keeps of a recording stays until the message is stored. */
  take(): File | api.Heard | null {
    const clip = this.clip;
    const file = this.picked.file;
    this.empty();
    if (!clip) return file;
    clip.unsent.kept.mark({ going: true });
    this.going = clip;
    return { recording: clip.unsent.row!.id, title: clip.saved!.title };
  }

  /** The message `attached` went with is stored: the server let go of the
   * recording, and so does the device. */
  sent(attached: File | api.Heard | null): void {
    const clip = this.landed(attached);
    clip?.unsent.leave();
    if (clip) this.passed(clip.unsent);
    void this.offer();
  }

  /** The server would not take the message: a recording goes back into the
   * box, as the server has it now. */
  refused(attached: File | api.Heard | null): void {
    const clip = this.landed(attached);
    if (!clip) return;
    clip.unsent.kept.mark({ going: false });
    clip.unsent.reread();
    this.seat(clip);
  }

  private landed(attached: File | api.Heard | null): Clip | null {
    const clip = this.going;
    if (!clip || !attached || attached instanceof File || attached.recording !== clip.unsent.about.row) return null;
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
