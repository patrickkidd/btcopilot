/** One recording kept in the device's own storage as it is made, so a reload,
 * a crash or the phone discarding the page never loses it (R-1012, R-1055); a
 * picked file is kept the same way from the moment it is picked (R-1022). Its
 * pieces of sound are stored under their order, apart from what is known about
 * it. The sound goes once the server holds all of it; the rest stays until the
 * recording is sent or removed. */

import type { Suggested } from "./api";
import type { Draft, Saved } from "./recording";

/** What rebuilds a kept recording, and where it was made. */
export interface About {
  kind: string;
  /** When it started, in milliseconds. */
  started: number;
  /** When it was made here, or picked, in milliseconds. */
  since?: number;
  /** The running time when its last piece came in. */
  seconds: number;
  missed: number;
  diagram: number | null;
  /** A picked file's own name. */
  title?: string;
  /** A picked file's size: a page reloaded before all of it was stored left
   * only part of it. */
  size?: number;
  /** The server's id for it, once the server has heard of it. */
  row?: number;
  /** The server's number for each part recorded on this device, null until the
   * server has given one: a recorder that starts again starts a new part. */
  parts?: (number | null)[];
  /** The server takes no more of its sound, by its last answer. */
  refused?: boolean;
  /** Stopped, kept from its offer, or picked: it belongs in the message box. */
  stopped?: boolean;
  /** Stop is asked for, and the page has not seen it through or given it up. */
  sending?: boolean;
  /** Discarded or removed by the person, and not yet deleted on the server. */
  removed?: boolean;
  /** Its message was sent, and no answer to it has come yet. */
  going?: boolean;
  /** Who each speaker seems to be, once answered: that call is paid for. */
  voices?: Suggested[];
  /** What the drawer that names the speakers was left holding. */
  draft?: Draft;
  /** What was saved there. */
  saved?: Saved;
}

/** The part of a storage the kept recordings need. A key is a path: whose it
 * is, what is stored, which recording, and which piece of which part of its
 * sound. */
export interface Shelf {
  put(key: Key, value: unknown): Promise<void>;
  /** Everything stored under a path, ordered by key. */
  entries(under: Key): AsyncIterable<[Key, unknown]>;
  clear(under: Key): Promise<void>;
}

export type Key = (string | number)[];

export enum Part {
  About = "about",
  Sound = "sound",
}

/** How much of a picked file is stored at once. */
const STORED_BYTES = 4_000_000;

export class KeptRecording {
  /** Every write in the order asked, so the pieces and the time stay in step. */
  private queue: Promise<void> = Promise.resolve();
  private count = 0;
  /** The device had no room for a piece: none after it is stored, so what is
   * kept of a part is always its start with no gap in it. */
  private full = false;
  private short = false;
  /** Its sound is no longer wanted here. */
  private silent = false;
  private gone = false;

  constructor(
    private readonly shelf: () => Promise<Shelf>,
    private readonly who: string,
    readonly id: string,
    private known: About,
  ) {}

  get about(): About {
    return this.known;
  }

  /** All of its sound so far is on the device, or on its way there. */
  get safe(): boolean {
    return !this.short;
  }

  /** The parts recorded on this device. */
  get parts(): (number | null)[] {
    return this.known.parts ?? [1];
  }

  private key(part: Part): Key {
    return [this.who, part, this.id];
  }

  private then(step: (shelf: Shelf) => Promise<void>, refused: (why: DOMException) => void): void {
    this.queue = this.queue
      .then(async () => step(await this.shelf()))
      .catch((why) => {
        if (!(why instanceof DOMException)) throw why;
        refused(why);
      });
  }

  /** A picked file's sound, which is all there from the start. */
  file(sound: Blob): void {
    for (let at = 0; at < sound.size; at += STORED_BYTES) this.store(sound.slice(at, at + STORED_BYTES));
  }

  /** What comes from now on is a new part, stored apart from the others. */
  goOn(): void {
    this.count = 0;
    this.mark({ parts: [...this.parts, null] });
    this.then(
      async () => void (this.full = false),
      (why) => console.warn(why.message),
    );
  }

  /** A piece of sound, with the running time once it came in. */
  add(piece: Blob, seconds: number, missed: number, kind: string): void {
    this.store(piece);
    this.mark({ seconds, missed, kind });
  }

  private store(piece: Blob): void {
    const at = [this.parts.length - 1, this.count++];
    this.then(
      async (shelf) => {
        if (this.full || this.silent || this.gone) return;
        await shelf.put([...this.key(Part.Sound), ...at], await piece.arrayBuffer());
      },
      (why) => {
        this.full = this.short = true;
        console.warn(`The device does not keep the rest of the recording: ${why.message}`);
      },
    );
  }

  /** What became of the recording. That is enough to carry on with once the
   * server has the sound, so it is kept even in place of the sound. */
  mark(more: Partial<About>): void {
    const about = (this.known = { ...this.known, ...more });
    this.then(
      async (shelf) => {
        if (this.gone) return;
        try {
          await shelf.put(this.key(Part.About), about);
        } catch (why) {
          if (!(why instanceof DOMException) || about.row === undefined) throw why;
          this.full = this.short = true;
          await shelf.clear(this.key(Part.Sound));
          await shelf.put(this.key(Part.About), about);
        }
      },
      (why) => console.warn(`The device does not keep the recording: ${why.message}`),
    );
  }

  /** The server holds all of its sound. */
  silence(): void {
    this.silent = true;
    this.clear(Part.Sound);
  }

  /** Sent, discarded or removed, or its person signed out. */
  forget(): void {
    this.gone = true;
    this.clear(Part.Sound);
    this.clear(Part.About);
  }

  private clear(part: Part): void {
    this.then(
      (shelf) => shelf.clear(this.key(part)),
      (why) => console.warn(`The device could not let go of the recording: ${why.message}`),
    );
  }

  /** Every write asked so far has landed or failed. */
  written(): Promise<void> {
    return this.queue;
  }

  /** The sound the device holds of each part, from its start. Part of a picked
   * file is no sound: the whole of it was never stored. */
  async sound(): Promise<Blob[][]> {
    await this.queue;
    const parts = this.parts.map((): Blob[] => []);
    let size = 0;
    for await (const [key, value] of (await this.shelf()).entries(this.key(Part.Sound))) {
      const piece = new Blob([value as ArrayBuffer]);
      parts[key[3] as number].push(piece);
      size += piece.size;
    }
    return size < (this.known.size ?? 0) ? this.parts.map(() => []) : parts;
  }
}
