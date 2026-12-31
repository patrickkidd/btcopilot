import { esc } from "./dom";
import { Sheet } from "./sheet";
import { toast } from "./toast";
import type { Unsent } from "./unsent";

/** Recording a conversation in the app, for a person who does not know the
 * phone's own recorder (R-1012). What is recorded is kept as it comes, so a
 * recording that ends early still keeps everything up to that point. If the
 * pieces of sound stop coming for a while, that time is missing from the file
 * and the drawer says so. */

/** The kinds a browser may record, in the order taken: Safari and Chrome
 * record MP4, Firefox WebM. The bytes go as recorded. */
const KINDS = ["audio/mp4", "audio/webm"];

/** The first kind this browser records, or none, when the browser chooses. */
export const kindFor = (supported: (kind: string) => boolean): string => KINDS.find(supported) ?? "";

const two = (n: number) => String(n).padStart(2, "0");

/** "0:35", "12:40", "1:02:03". */
export function clock(seconds: number): string {
  const whole = Math.floor(seconds);
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** Said when the browser or the person refuses the microphone. */
export const NO_MICROPHONE = "Recording needs the microphone";

/** How long apart pieces of sound arrive; a gap well over it is time the
 * file does not hold. */
const PIECE_MS = 1000;
const GAP_MS = 2500;

/** The time missing from the file, from the gaps between its pieces. */
export const missedFrom = (arrivals: number[]): number =>
  arrivals.slice(1).reduce((missed, at, i) => {
    const gap = at - arrivals[i];
    return gap > GAP_MS ? missed + (gap - PIECE_MS) / 1000 : missed;
  }, 0);

/** The time the microphone heard nothing. */
export const missedLine = (seconds: number) => `Missed ${clock(seconds)} while this screen was hidden`;

/** The drawer's buttons, by the mark each carries. */
enum Act {
  GoOn = "go-on",
  Stop = "stop",
  Pause = "pause",
  Resume = "resume",
  Keep = "keep",
  Discard = "discard",
}

/** Why a recording ended before Stop. */
export enum Ended {
  Full = "full",
  Lost = "lost",
  Broke = "broke",
  Reloaded = "reloaded",
}

export const ENDED: Record<Ended, string> = {
  [Ended.Full]: "Stopped at the longest a recording can be",
  [Ended.Lost]: "Stopped when the microphone was lost",
  [Ended.Broke]: "Stopped by an error",
  [Ended.Reloaded]: "Stopped when the page reloaded",
};

/** The recording's name: the day and time it started, "28 Dec 1:19 PM", on
 * the person's own calendar and clock; the mark beside it says what it is. */
export const nameFor = (at: Date) =>
  `${at.getDate()} ${at.toLocaleDateString(undefined, { month: "short" })} ` +
  at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");

const missedFor = (missed: number) => (missed >= 1 ? `<span class="rc-v rc-missed">${esc(missedLine(missed))}</span>` : "");

/** The last minutes, said in the warning colour. */
const LATE_SECONDS = 5 * 60;

/** The time left before the longest a recording can be, counting down. */
export const leftFor = (left: number) =>
  `<span class="rc-v rc-left${left <= LATE_SECONDS ? " late" : ""}">${clock(left)} left</span>`;

/** The drawer while recording, or while paused: the time stands still, and
 * Pause reads Resume. The line under the time keeps its room, empty, so the
 * drawer keeps its height. */
export const sheetFor = (seconds: number, missed: number, left: number, paused = false) =>
  `<div class="cf-t">${paused ? "Recording paused" : "Recording"}</div>` +
  `<div class="rc-time${paused ? " still" : ""}">${clock(seconds)}</div>` +
  `<div class="rc-vals">${leftFor(left)}${missedFor(missed)}</div>` +
  `<p class="cf-p">${paused ? "&nbsp;" : "Recording carries on if the phone locks."}</p>` +
  `<div class="cf-btns"><button class="cf-go" type="button" data-act="${Act.Stop}">Stop</button>` +
  `<button class="fs-new" type="button" data-act="${paused ? Act.Resume : Act.Pause}">${paused ? "Resume" : "Pause"}</button></div>`;

/** Speech needs no more: about 29 MB an hour, where the iPhone's own rate
 * gave about 86 MB. */
export const BITS_PER_SECOND = 64_000;

export const optionsFor = (kind: string): MediaRecorderOptions => ({
  ...(kind ? { mimeType: kind } : {}),
  audioBitsPerSecond: BITS_PER_SECOND,
});

/** `why` is null where the reason is not known: on another device. `goesOn`:
 * one cut off by a reload or a lost microphone can be carried on with. */
export const endedFor = (seconds: number, missed: number, why: Ended | null, goesOn = false) =>
  `<div class="cf-t">Recording</div>` +
  `<div class="rc-vals"><span class="rc-v">Recorded ${clock(seconds)}</span>` +
  `${why === null ? "" : `<span class="rc-v">${esc(ENDED[why])}</span>`}${missedFor(missed)}</div>` +
  `<div class="cf-btns">${goesOn ? `<button class="cf-go" type="button" data-act="${Act.GoOn}">Go on recording</button>` : ""}` +
  `<button class="${goesOn ? "cf-no" : "cf-go"}" type="button" data-act="${Act.Keep}">Keep</button>` +
  `<button class="cf-no" type="button" data-act="${Act.Discard}">Discard</button></div>`;

/** A recording, and whether the person keeps it. */
export interface Made {
  unsent: Unsent;
  keep: boolean;
}

export class Recorder {
  private sheet: Sheet;
  private unsent!: Unsent;
  private started = 0;
  /** The length and the time missed before the page or the phone died. */
  private before = { seconds: 0, missed: 0 };
  /** Told that the recording cut off goes on, before more of it is recorded. */
  private goesOn: () => void = () => {};
  /** The time spent paused before now, and when the pause going on began. */
  private held = 0;
  private pausedAt: number | null = null;
  /** When each piece of sound arrived. */
  private arrivals: number[] = [];
  private ticking = 0;
  private answer: ((made: Made | null) => void) | null = null;
  private media: MediaRecorder | null = null;
  private asking = false;
  private lock: WakeLockSentinel | null = null;
  private ended: Ended | null = null;

  constructor(host: HTMLElement) {
    this.sheet = new Sheet(host, "rc");
    this.sheet.panel.addEventListener("click", (e) => {
      const act = (e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act === Act.Stop) this.stop();
      if (act === Act.Pause) this.pause();
      if (act === Act.Resume) this.resume();
      if (act === Act.GoOn) void this.goOn();
      if (act === Act.Keep) this.done(true);
      if (act === Act.Discard) this.done(false);
    });
    document.addEventListener("visibilitychange", () => {
      if (this.running() && document.visibilityState === "visible") void this.awake();
    });
  }

  /** The screen kept on; asked only once the microphone is granted, since
   * Safari refuses it while its microphone question shows, and again each
   * time the page comes back. A refusal leaves recording as it is. */
  private async awake(): Promise<void> {
    this.lock = (await navigator.wakeLock?.request("screen").catch(() => null)) ?? null;
  }

  /** The microphone asked for, then recording until Stop; answers with the
   * recording and whether the person keeps it. A refused microphone is the
   * browser's to say, and is thrown. `begin` is called once it is granted, for
   * what takes the sound as it comes. */
  async record(begin: (kind: string, started: number) => Unsent, goesOn: () => void): Promise<Made | null> {
    const stream = await this.microphone();
    const kind = kindFor((one) => MediaRecorder.isTypeSupported(one));
    const media = new MediaRecorder(stream, optionsFor(kind));
    const made = new Promise<Made | null>((answer) => (this.answer = answer));
    this.unsent = begin(kind, Date.now());
    this.goesOn = goesOn;
    await this.listen(stream, media, kind);
    return made;
  }

  private microphone(): Promise<MediaStream> {
    this.asking = true;
    return navigator.mediaDevices.getUserMedia({ audio: true }).finally(() => (this.asking = false));
  }

  /** The recording cut off is carried on with: its time goes on from where it
   * stopped. With the microphone refused, the drawer stays as it was. */
  private async goOn(): Promise<void> {
    if (this.asking) return;
    const { answer } = this;
    let stream;
    try {
      stream = await this.microphone();
    } catch (refused) {
      if (!(refused instanceof DOMException)) throw refused;
      console.warn(refused.message);
      return toast(NO_MICROPHONE);
    }
    // answered, or the offer withdrawn, while the microphone was asked for
    if (this.answer !== answer) return stream.getTracks().forEach((track) => track.stop());
    const kind = kindFor((one) => MediaRecorder.isTypeSupported(one));
    const media = new MediaRecorder(stream, optionsFor(kind));
    this.goesOn();
    await this.listen(stream, media, kind);
  }

  /** What the microphone hears goes to the recording until it ends. */
  private async listen(stream: MediaStream, media: MediaRecorder, kind: string): Promise<void> {
    const { unsent } = this;
    const { seconds, missed } = unsent.about;
    this.watch();
    this.media = media;
    this.before = { seconds, missed };
    this.ended = null;
    this.arrivals = [];
    this.held = 0;
    this.pausedAt = null;
    this.started = Date.now();
    media.addEventListener("dataavailable", (e) => {
      if (!e.data.size) return;
      this.arrivals.push(this.now());
      unsent.add(e.data, this.seconds(), this.missed(), media.mimeType || kind);
      // each piece checks, so a locked phone, whose clock ticks seldom, still stops in time
      this.check();
    });
    // a recorder before this one, which it went on from, ends nothing any more
    const over = (why: Ended) => this.media === media && this.stop(why);
    media.addEventListener("error", () => over(Ended.Broke));
    for (const track of stream.getTracks()) track.addEventListener("ended", () => over(Ended.Lost));
    media.addEventListener("stop", () => {
      for (const track of stream.getTracks()) track.stop();
      void this.lock?.release();
      this.lock = null;
      if (this.ended) this.sheet.show(endedFor(this.seconds(), this.missed(), this.ended, this.ended === Ended.Lost));
      else this.done(true);
    });
    this.arrivals.push(this.now());
    media.start(PIECE_MS);
    await this.awake();
    // the microphone may have been lost meanwhile
    if (!this.running()) return;
    this.draw();
  }

  /** Ticks each second until the drawer goes down. */
  private watch(): void {
    window.clearInterval(this.ticking);
    this.ticking = window.setInterval(() => this.tick(), 1000);
  }

  /** Asking for the microphone, recording, or its end not answered yet. */
  making(): boolean {
    return this.asking || !!this.media;
  }

  /** The same, or a drawer of its own up. */
  busy(): boolean {
    return this.making() || this.sheet.up;
  }

  /** A recording still being made when the page reloaded, or never stopped on
   * the device `elsewhere` that made it, offered with Go on recording, Keep and
   * Discard; null when the offer is withdrawn. `goesOn` is called before
   * anything more of it is recorded. */
  offer(unsent: Unsent, elsewhere: boolean, goesOn: () => void): Promise<Made | null> {
    this.unsent = unsent;
    this.goesOn = goesOn;
    this.sheet.show(endedFor(unsent.about.seconds, unsent.about.missed, elsewhere ? null : Ended.Reloaded, true));
    this.watch();
    return new Promise((answer) => (this.answer = answer));
  }

  /** The offer of this one goes down unanswered. */
  withdraw(unsent: Unsent): void {
    if (this.media || !this.sheet.up || this.unsent !== unsent) return;
    window.clearInterval(this.ticking);
    this.sheet.lower();
    this.answer?.(null);
    this.answer = null;
  }

  private missed(): number {
    return this.before.missed + missedFrom(this.arrivals);
  }

  /** The clock of the recording: the time since Start less the time paused. */
  private now(): number {
    return (this.pausedAt ?? Date.now()) - this.held;
  }

  /** What the recording holds: its length before, and the time since then less
   * the time paused and the time missed. */
  private seconds(): number {
    return this.before.seconds + (this.now() - this.started) / 1000 - missedFrom(this.arrivals);
  }

  /** Recording, or paused. */
  private running(): boolean {
    return !!this.media && this.media.state !== "inactive";
  }

  private draw(): void {
    const seconds = this.seconds();
    this.sheet.show(sheetFor(seconds, this.missed(), this.unsent.left(seconds), this.pausedAt !== null));
  }

  /** Nothing is recorded, and the time stands still, until Resume. */
  private pause(): void {
    if (this.media?.state !== "recording") return;
    this.media.pause();
    this.pausedAt = Date.now();
    // the sound since the last piece, which would otherwise wait here for Resume
    this.media.requestData();
    this.draw();
  }

  private resume(): void {
    if (this.media?.state !== "paused") return;
    this.held += Date.now() - this.pausedAt!;
    this.pausedAt = null;
    this.media.resume();
    this.draw();
  }

  /** At the longest a recording can be, it stops by itself. */
  private check(): void {
    if (this.unsent.left(this.seconds()) <= 0) this.stop(Ended.Full);
  }

  /** The server takes no more of this one. */
  full(unsent: Unsent): void {
    if (this.unsent === unsent) this.stop(Ended.Full);
  }

  private tick(): void {
    // a drawer waiting on a page nobody looks at leaves the recording to the person's other devices
    if (this.running() || document.visibilityState === "visible") this.unsent.beat();
    const time = this.sheet.panel.querySelector(".rc-time");
    if (!time) return;
    const seconds = this.seconds();
    time.textContent = clock(seconds);
    this.sheet.panel.querySelector(".rc-vals")!.innerHTML = leftFor(this.unsent.left(seconds)) + missedFor(this.missed());
    this.check();
  }

  stop(why: Ended | null = null): void {
    if (!this.running()) return;
    this.ended = why;
    this.media!.stop();
  }

  /** Signing out: a recording being made, paused or offered is kept, and the
   * microphone let go. False when there is neither. */
  finish(): boolean {
    if (this.running()) this.stop();
    else if (this.sheet.up) this.done(true);
    else return false;
    return true;
  }

  private done(keep: boolean): void {
    window.clearInterval(this.ticking);
    this.sheet.lower();
    this.media = null;
    this.answer?.({ unsent: this.unsent, keep });
    this.answer = null;
  }
}
