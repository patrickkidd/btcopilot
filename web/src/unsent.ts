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

const sizeOf = (sound: Blob[]) => sound.reduce((all, one) => all + one.size, 0);

/** One part recorded on this device: its number on the server, null until the
 * server has given one, and what this page holds of its sound, from its start. */
interface Run {
  part: number | null;
  sound: Blob[];
  size: number;
}

/** A recording not sent yet, on its way to the server from its first second:
 * its sound goes up one request at a time, in order, part by part, from the bytes
 * the server says it holds, so a request made again or a page opened again neither skips
 * nor repeats any (R-1022, R-1055). */
export class Unsent {
  /** The server's last word on it; null until it is asked. */
  row: api.UnsentRecording | null = null;
  /** Discarded, removed, or its person signed out. */
  removed = false;
  /** Recorded into on this page: it never expires here, whatever its row does. */
  fresh = false;
  /** The server refused its sound for good, until it is tried again. */
  refused = false;
  private runs: Run[];
  /** The one request under way. */
  private going: Promise<void> | null = null;
  private wake: () => void = () => {};
  private most = PIECE_BYTES;
  /** It holds the most a recording can: no more sound is taken. */
  private full = false;
  /** The running time at which it will be full. */
  private ends = Infinity;
  /** When the server last took something from here, and whether it is to be
   * told again that the recording goes on. */
  private told = 0;
  private due = false;
  /** The row's time of the last write from here, on the server's clock. */
  private wrote: number | null = null;
  /** No other device goes on with it: until the server's list has shown that,
   * the server is not told that it goes on here. */
  alone: boolean;
  /** The bytes the server held when this device found it in the list. */
  found = Infinity;

  /** `sound` is what this page holds of each part recorded on this device. */
  constructor(
    readonly kept: KeptRecording,
    sound: Blob[][] = [],
  ) {
    this.alone = kept.about.row === undefined;
    this.runs = kept.parts.map((part, i) => ({ part, sound: sound[i] ?? [], size: sizeOf(sound[i] ?? []) }));
  }

  private get size(): number {
    return this.runs.reduce((all, run) => all + run.size, 0);
  }

  /** The recorder starts again after the page or the phone died: what comes is
   * a new part, sent once all before it is up. */
  goOn(): void {
    this.kept.goOn();
    this.runs.push({ part: null, sound: [], size: 0 });
    this.ends = Infinity;
    this.alone = true;
    this.wake();
  }

  /** The server takes no more of its sound, until it is tried again. */
  refuse(): void {
    this.refused = true;
    if (!this.about.refused) this.kept.mark({ refused: true });
  }

  /** What the server holds of a part. */
  private there(run: Run): number {
    return this.row?.parts.find((one) => one.part === run.part)?.bytes ?? 0;
  }

  /** The first part the server is still to have more of, or to give a number. */
  private owed(): Run | undefined {
    return this.runs.find((run) => (run.part === null && !this.about.stopped) || this.there(run) < run.size);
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
    this.fresh = true;
    const run = this.runs.at(-1)!;
    run.sound.push(piece);
    run.size += piece.size;
    this.kept.add(piece, seconds, missed, kind);
    this.wake();
  }

  /** The bytes it may still take: what the server says, less what is here and
   * not there yet. */
  private room(): number {
    if (!this.row) return MAX_BYTES - this.size;
    return this.row.bytes_left - this.runs.reduce((all, run) => all + Math.max(0, run.size - this.there(run)), 0);
  }

  /** All of its bytes, those another device recorded too. */
  private bytes(): number {
    return (this.row ? this.row.bytes + this.row.bytes_left : MAX_BYTES) - this.room();
  }

  /** The recording time left at this running time, at the rate this device
   * really records. */
  left(seconds: number): number {
    if (this.full) return 0;
    const { about } = this;
    const rate = about.seconds >= MEASURED_S ? this.bytes() / about.seconds : BITS_PER_SECOND / 8;
    const ends = about.seconds + this.room() / rate;
    if (Math.abs(ends - this.ends) > OFF * (ends - seconds)) this.ends = ends;
    return Math.max(0, this.ends - seconds);
  }

  /** Called each second while it is recorded, paused or offered here: with no
   * sound to send, the server still hears of it, so no other device takes it
   * for cut off. */
  beat(): void {
    if (!this.alone || (!this.size && this.about.row === undefined)) return;
    if (Date.now() - this.told < TELL_S * 1000) return;
    this.due = true;
    this.wake();
  }

  /** Whether another device wrote to this row since this one did. */
  others(row: api.UnsentRecording): boolean {
    return this.wrote === null || row.bytes > this.found || Date.parse(row.updated_at) > this.wrote;
  }

  /** The request under way, if any, is over. */
  async still(): Promise<void> {
    await Promise.allSettled([this.going]);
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
    return (this.row !== null || (this.about.row !== undefined && !this.size)) && !this.owed();
  }

  /** How much of the sound the server holds, from 0 to 1. */
  share(): number {
    if (this.up()) return 1;
    return this.size ? this.runs.reduce((all, run) => all + Math.min(this.there(run), run.size), 0) / this.size : 0;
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

  /** Kept too long: the server takes nothing of it any more. */
  expired(): boolean {
    return this.row?.state === api.RecordingState.Expired && !this.fresh;
  }

  /** Nothing to tell the server until more sound comes. */
  idle(): boolean {
    if (this.expired()) return true;
    // before its first sound the server need not hear of it
    if (!this.size && !this.due && this.runs.every((run) => run.part !== null)) return true;
    return !!this.row && this.up() && !this.untold(this.row);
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
    if (row?.state === api.RecordingState.Expired) {
      // what was recorded since goes up with the rest that is here, as a new one
      if (this.fresh) this.anew();
      return;
    }
    try {
      if (!row) await this.read(about.row);
      else if (this.untold(row))
        this.written(await api.changeRecording(row.id, { ...(row.title === null ? this.label() : {}), ...this.length(row) }));
      else await this.onward(row, this.owed());
    } catch (error) {
      // it may have been written all the same
      if (row && error instanceof api.Failed && error.silent) this.wrote = Infinity;
      // gone from the server while its sound is still here: it goes up as a new one
      const status = error instanceof api.Failed ? error.status : null;
      if ((status === 404 && (this.whole() || !this.up())) || (status === 410 && this.fresh)) this.anew();
      // expired: its row, read again, says so
      else if (status === 410) this.reread();
      throw error;
    }
  }

  private onward(row: api.UnsentRecording, run: Run | undefined): Promise<void> {
    if (!run) return this.end(row);
    return run.part === null ? this.number(row, run) : this.piece(row, run, run.part);
  }

  /** A new part's number: from then on the server takes no more of the parts
   * before it, all of which are up. */
  private async number(row: api.UnsentRecording, run: Run): Promise<void> {
    try {
      const now = await api.startPart(row.id);
      run.part = now.parts.at(-1)!.part;
      this.kept.mark({ parts: this.runs.map((one) => one.part) });
      this.written(now);
    } catch (error) {
      // stopped from another device: what is recorded here is a recording of its own
      if (!(error instanceof api.Failed) || error.status !== 409) throw error;
      this.anew();
    }
  }

  private async read(id: number | undefined): Promise<void> {
    const row = await (id === undefined ? this.begun() : api.unsentRecording(id));
    this.held(row);
    if (!this.about.sending || row.state !== api.RecordingState.Failed) return;
    // what Stop would have answered, had the page not lost its answer or closed, so it is asked again as after that answer
    this.row = { ...row, state: api.RecordingState.Stopped };
    throw new api.Failed(503, `PATCH /recordings/${row.id}`, "The sending to AssemblyAI failed");
  }

  private begun(): Promise<api.UnsentRecording> {
    const { diagram, title = null, size = 0 } = this.about;
    if (size > MAX_BYTES) throw new api.Failed(TOO_LARGE, "POST /recordings", TOO_BIG);
    return api.startRecording(diagram, title);
  }

  /** The name and the day it goes by, given by the device that began it. */
  private label(): { title: string; recorded_on: string } {
    return { title: bare(this.name), recorded_on: dayOf({ lastModified: this.about.started }) };
  }

  /** The running time, when the server has less of it; a picked file has none. */
  private length(row: api.UnsentRecording): { seconds?: number } {
    const { title, seconds } = this.about;
    return title === undefined && seconds > (row.seconds ?? 0) ? { seconds } : {};
  }

  private async piece(row: api.UnsentRecording, run: Run, part: number): Promise<void> {
    const { pieces_held: pieces, bytes } = row.parts.find((one) => one.part === part)!;
    try {
      this.written(await api.sendPiece(row.id, part, pieces + 1, cut(run.sound, bytes, this.most)));
      this.most = Math.min(this.most * 2, PIECE_BYTES);
    } catch (error) {
      // it takes no more than its row says, which is read again
      if (error instanceof api.Failed && error.status === TOO_LARGE) this.reread();
      if (error instanceof api.Failed && error.silent) this.most = Math.max(this.most / 2, LEAST_BYTES);
      if (!(error instanceof api.Failed) || error.status !== 409) throw error;
      // a gap, or stopped or gone on with from another device before all of this
      // one's sound was in
      const now = await api.unsentRecording(row.id);
      const held = now.parts.find((one) => one.part === part)?.bytes ?? 0;
      const open = now.state === api.RecordingState.Recording && now.parts.at(-1)!.part === part;
      if (open || held >= run.size) this.held(now);
      else this.anew();
    }
  }

  private async end(row: api.UnsentRecording): Promise<void> {
    if (!this.about.sending) this.kept.mark({ sending: true });
    try {
      this.written(await api.changeRecording(row.id, this.ending(row)));
    } catch (error) {
      if (!(error instanceof api.Failed)) throw error;
      // unanswered, it may still be on its way to AssemblyAI: the row says so
      this.row = error.silent ? null : { ...row, state: api.RecordingState.Stopped };
      throw error;
    }
  }

  private ending(row: api.UnsentRecording): api.RecordingChange {
    const first = row.state === api.RecordingState.Recording;
    return { state: api.RecordingState.Stopped, ...(first ? this.length(row) : {}) };
  }

  /** The row as a write from here left it. */
  private written(row: api.UnsentRecording): void {
    this.told = Date.now();
    this.due = false;
    this.wrote = Date.parse(row.updated_at);
    if (this.about.refused) this.kept.mark({ refused: undefined });
    this.held(row);
  }

  /** Stop was asked for again until the rules gave up: only the person asks for
   * it from now on. */
  giveUp(): void {
    if (this.about.sending) this.kept.mark({ sending: undefined });
  }

  /** The server's answer. Once it holds all of a stopped recording, the sound
   * here goes; what is known about it stays. */
  held(row: api.UnsentRecording): void {
    this.row = row;
    if (this.settled() && row.state !== api.RecordingState.Failed) this.giveUp();
    if (this.expired()) this.refuse();
    if (this.about.title === undefined && !this.settled()) this.fit();
    if (this.about.row !== row.id) this.kept.mark({ row: row.id, diagram: row.diagram_id });
    if (!this.about.stopped || !this.size || !this.up()) return;
    this.empty();
    this.kept.silence();
  }

  /** The sound that is here goes to the server now, for as long as the server
   * takes it. Once it has all, Stop goes too, and its answer, which waits on
   * AssemblyAI, is not waited for. */
  async finish(): Promise<void> {
    while (!this.risen())
      try {
        await this.step();
      } catch (error) {
        if (!(error instanceof api.Failed)) throw error;
        return console.warn(error.message);
      }
    const { row } = this;
    if (!this.about.stopped || !row || this.settled() || this.missing()) return;
    api.changeRecording(row.id, this.ending(row)).catch((error) => {
      if (!(error instanceof api.Failed)) throw error;
      console.warn(error.message);
    });
  }

  private risen(): boolean {
    if (!this.about.stopped || this.expired()) return this.idle();
    return this.missing() || (!!this.row && this.up() && !this.untold(this.row));
  }

  /** Nothing of it is kept here any more. */
  leave(): void {
    this.rest();
    this.kept.forget();
  }

  /** This page does nothing more for it; what the device keeps of it stays. */
  rest(): void {
    this.removed = true;
    this.wake();
  }

  /** Some of its sound is nowhere but on this device. */
  only(): boolean {
    return this.whole() && !this.up();
  }

  /** The person discarded or removed it: its sound goes from here at once.
   * That it is to go from the server too stays on the device until it has. */
  drop(): void {
    this.removed = true;
    this.empty();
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
      const last = [...this.runs].reverse().find((run) => run.size)!;
      last.size -= last.sound.pop()!.size;
      this.full = true;
    }
  }

  private empty(): void {
    for (const run of this.runs) Object.assign(run, { sound: [], size: 0 });
  }

  /** All that was recorded here goes up as a new recording, its first part the
   * one every recording starts with. */
  private anew(): void {
    this.row = null;
    for (const [i, run] of this.runs.entries()) run.part = i ? null : 1;
    this.kept.mark({ row: undefined, parts: this.runs.map((run) => run.part) });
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
