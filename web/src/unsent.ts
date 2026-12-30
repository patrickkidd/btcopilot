import * as api from "./api";
import type { KeptRecording } from "./keptrecording";
import { BITS_PER_SECOND, nameFor } from "./recorder";
import { bare, dayOf } from "./recording";

/** The most sound one request carries, and the least once a slow connection
 * has not taken that much in the time a request is given. */
const PIECE_BYTES = 4_000_000;
const LEAST_BYTES = 125_000;

/** The server's refusal of a recording for its size. */
export const TOO_LARGE = 413;

/** The largest file the server takes, and its words for a larger one
 * (btcopilot/transcription.py MAX_BYTES, TOO_BIG): a picked one is refused
 * before any of it is sent. */
export const MAX_BYTES = 500_000_000;
const TOO_BIG = "That recording is over 500 MB; the app takes recordings up to 500 MB.";

/** How often the server is told the running time while recording, in seconds. */
const TELL_S = 10;

/** How long a recording runs before its own rate is taken for the time left. */
const MEASURED_S = 10;
/** How far off the time left may be, as a share of it, before it is set right:
 * the rate wavers, and the countdown does not. */
const OFF = 0.02;

/** The bytes from `from` on, at most `most` of them. */
export function cut(parts: Blob[], from: number, most: number): Blob {
  const taken: Blob[] = [];
  let at = 0;
  for (const part of parts) {
    const end = at + part.size;
    if (end > from && at < from + most) taken.push(part.slice(Math.max(0, from - at), from + most - at));
    at = end;
  }
  return new Blob(taken);
}

/** A recording not sent yet, on its way to the server from its first second:
 * its sound goes up one request at a time, in order, from the bytes the server
 * says it holds, so a request made again or a page opened again neither skips
 * nor repeats any (R-1022, R-1055). */
export class Unsent {
  /** The server's last word on it; null until it is asked. */
  row: api.UnsentRecording | null = null;
  /** Discarded, removed, or its person signed out. */
  removed = false;
  /** The server refused its sound for good, until it is tried again. */
  refused = false;
  private size: number;
  /** The one request under way. */
  private going: Promise<void> | null = null;
  private wake: () => void = () => {};
  private most = PIECE_BYTES;
  /** It holds the most a recording can: no more sound is taken. */
  private full = false;
  /** The running time at which it will be full. */
  private ends = Infinity;
  /** When the server last answered, and whether it is to be told again that
   * the recording goes on. */
  private told = Date.now();
  private due = false;
  /** Stop got no answer: how the sending went is known only from the row. */
  private unanswered = false;

  /** `sound` is what this page holds of it, from its start. */
  constructor(
    readonly kept: KeptRecording,
    private sound: Blob[] = [],
  ) {
    this.size = sound.reduce((all, one) => all + one.size, 0);
  }

  get about() {
    return this.kept.about;
  }

  /** A picked file's own name, or the day and time a recording started. */
  get name(): string {
    return this.about.title ?? nameFor(new Date(this.about.started));
  }

  add(piece: Blob, seconds: number, missed: number, kind: string): void {
    this.full ||= piece.size > this.room();
    if (this.full) return;
    this.sound.push(piece);
    this.size += piece.size;
    this.kept.add(piece, seconds, missed, kind);
    this.wake();
  }

  /** The bytes it may still take: what the server says, less what is here and
   * not there yet. */
  private room(): number {
    return (this.row ? this.row.bytes + this.row.bytes_left : MAX_BYTES) - this.size;
  }

  /** The recording time left at this running time, at the rate this device
   * really records. */
  left(seconds: number): number {
    if (this.full) return 0;
    const { about } = this;
    const rate = about.seconds >= MEASURED_S ? this.size / about.seconds : BITS_PER_SECOND / 8;
    const ends = about.seconds + this.room() / rate;
    if (Math.abs(ends - this.ends) > OFF * (ends - seconds)) this.ends = ends;
    return Math.max(0, this.ends - seconds);
  }

  /** Called each second while recording or paused: with no sound to send, the
   * server still hears of it, so no other device takes it for cut off. */
  beat(): void {
    if (Date.now() - this.told < TELL_S * 1000) return;
    this.due = true;
    this.wake();
  }

  /** No more sound comes: it belongs in the message box. */
  stop(): void {
    this.kept.mark({ stopped: true });
    this.wake();
  }

  /** Settles once there is more sound, or no more will come. */
  more(): Promise<void> {
    return new Promise((woken) => (this.wake = woken));
  }

  /** The server holds all the sound there is. */
  up(): boolean {
    return this.row ? this.row.bytes >= this.size : this.about.row !== undefined && !this.size;
  }

  /** How much of the sound the server holds, from 0 to 1. */
  share(): number {
    if (this.up()) return 1;
    return this.row ? this.row.bytes / this.size : 0;
  }

  /** Whether this page could give the server all of it again. */
  whole(): boolean {
    return this.size > 0;
  }

  /** Part of a picked file is on the server, and the rest is nowhere here. How
   * large it is, only the device it was picked on knows. */
  missing(): boolean {
    const { title, size = Infinity } = this.about;
    return title !== undefined && this.row?.state === api.RecordingState.Recording && this.row.bytes < size && this.size < size;
  }

  /** Stop has reached AssemblyAI: the server alone takes it from here. */
  settled(): boolean {
    return !!this.row && this.row.state !== api.RecordingState.Recording && this.row.state !== api.RecordingState.Stopped;
  }

  /** Nothing to tell the server until more sound comes. */
  idle(): boolean {
    return !this.size || (!!this.row && this.up() && !this.untold(this.row));
  }

  private untold(row: api.UnsentRecording): boolean {
    if (row.state !== api.RecordingState.Recording) return false;
    if (row.title === null) return true;
    return !this.about.stopped && (this.due || this.about.seconds - (row.seconds ?? 0) >= TELL_S);
  }

  /** The next request, or the one under way: there is never a second. */
  step(): Promise<void> {
    this.refused = false;
    return (this.going ??= this.next().finally(() => (this.going = null)));
  }

  private async next(): Promise<void> {
    const { about, row } = this;
    try {
      if (!row) await this.read(about.row);
      else if (this.untold(row))
        this.held(await api.changeRecording(row.id, { title: bare(this.name), recorded_on: dayOf({ lastModified: about.started }), ...this.length() }));
      else if (!this.up()) await this.piece(row);
      else await this.end(row);
    } catch (error) {
      // gone from the server while its sound is still here: it goes up as a new one
      if (error instanceof api.Failed && (error.status === 404 || error.status === 410) && this.whole()) this.anew();
      throw error;
    }
  }

  private async read(id: number | undefined): Promise<void> {
    const row = await (id === undefined ? this.begun() : api.unsentRecording(id));
    this.held(row);
    if (!this.unanswered) return;
    this.unanswered = false;
    if (row.state !== api.RecordingState.Failed) return;
    // what Stop would have answered, so it is asked again as after that answer
    this.row = { ...row, state: api.RecordingState.Stopped };
    throw new api.Failed(503, `PATCH /recordings/${row.id}`, "The sending to AssemblyAI failed");
  }

  private begun(): Promise<api.UnsentRecording> {
    const { diagram, title = null, size = 0 } = this.about;
    if (size > MAX_BYTES) throw new api.Failed(TOO_LARGE, "POST /recordings", TOO_BIG);
    return api.startRecording(diagram, title);
  }

  /** The running time, which a picked file does not have. */
  private length(): { seconds?: number } {
    return this.about.title === undefined ? { seconds: this.about.seconds } : {};
  }

  private async piece(row: api.UnsentRecording): Promise<void> {
    try {
      this.held(await api.sendPiece(row.id, row.pieces_held + 1, cut(this.sound, row.bytes, this.most)));
      this.most = Math.min(this.most * 2, PIECE_BYTES);
    } catch (error) {
      // it takes no more than its row says, which is read again
      if (error instanceof api.Failed && error.status === TOO_LARGE) this.reread();
      if (error instanceof api.Failed && error.silent) this.most = Math.max(this.most / 2, LEAST_BYTES);
      if (!(error instanceof api.Failed) || error.status !== 409) throw error;
      // a gap, or stopped from another device before all of this one's sound was in
      const now = await api.unsentRecording(row.id);
      if (now.state === api.RecordingState.Recording || now.bytes >= this.size) this.held(now);
      else this.anew();
    }
  }

  private async end(row: api.UnsentRecording): Promise<void> {
    try {
      this.held(await api.changeRecording(row.id, this.ending(row)));
    } catch (error) {
      if (!(error instanceof api.Failed)) throw error;
      // unanswered, it may still be on its way to AssemblyAI: the row says so
      this.unanswered = error.silent;
      this.row = error.silent ? null : { ...row, state: api.RecordingState.Stopped };
      throw error;
    }
  }

  private ending(row: api.UnsentRecording): api.RecordingChange {
    const first = row.state === api.RecordingState.Recording;
    return { state: api.RecordingState.Stopped, ...(first ? this.length() : {}) };
  }

  /** The server's answer. Once it holds all of a stopped recording, the sound
   * here goes; what is known about it stays. */
  held(row: api.UnsentRecording): void {
    this.row = row;
    this.told = Date.now();
    this.due = false;
    if (this.about.title === undefined) this.fit();
    if (this.about.row !== row.id) this.kept.mark({ row: row.id, diagram: row.diagram_id });
    if (!this.about.stopped || !this.size || !this.up()) return;
    this.sound = [];
    this.size = 0;
    this.kept.silence();
  }

  /** All the sound that is here goes to the server now, or it says why not.
   * Stop then goes too, and its answer, which waits on AssemblyAI, is not
   * waited for. */
  async finish(): Promise<void> {
    while (!this.risen())
      try {
        await this.step();
      } catch (error) {
        // sent, or removed on another device: nothing of it is left to keep
        if (error instanceof api.Failed && error.status === 404 && !this.whole()) return;
        throw error;
      }
    const { row } = this;
    if (!this.about.stopped || !row || this.settled() || this.missing()) return;
    api.changeRecording(row.id, this.ending(row)).catch((error) => {
      if (!(error instanceof api.Failed)) throw error;
      console.warn(error.message);
    });
  }

  private risen(): boolean {
    if (!this.about.stopped) return this.idle();
    return this.missing() || (!!this.row && this.up() && !this.untold(this.row));
  }

  /** Nothing of it is kept here any more. */
  leave(): void {
    this.removed = true;
    this.wake();
    this.kept.forget();
  }

  /** The person discarded or removed it: its sound goes from here at once.
   * That it is to go from the server too stays on the device until it has. */
  drop(): void {
    this.removed = true;
    this.sound = [];
    this.size = 0;
    this.kept.silence();
    this.kept.mark({ removed: true });
    this.wake();
  }

  /** Deletes a dropped one on the server, then the last of it here. */
  async remove(): Promise<void> {
    // one the server is only now hearing of has no id to delete it by yet
    await Promise.allSettled([this.going]);
    if (this.about.row !== undefined)
      try {
        await api.deleteRecording(this.about.row);
      } catch (error) {
        if (!(error instanceof api.Failed) || error.status !== 404) throw error;
      }
    this.kept.forget();
  }

  /** Sound past what the server takes is let go, whole pieces from the end, so
   * that all before it can still be sent. */
  private fit(): void {
    while (this.size && this.room() < 0) {
      this.size -= this.sound.pop()!.size;
      this.full = true;
    }
  }

  private anew(): void {
    this.row = null;
    this.kept.mark({ row: undefined });
  }

  /** Its row is read again before anything else is asked of it. */
  reread(): void {
    this.row = null;
  }

  /** The person asks for a new transcript of one that failed. */
  again(): void {
    if (this.row?.state === api.RecordingState.Failed) this.row = { ...this.row, state: api.RecordingState.Stopped };
  }
}
