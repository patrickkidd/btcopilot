/** A recording kept in the device's own storage as it is made, so a reload,
 * a crash or the phone discarding the page never loses it (R-1012); a picked
 * file is kept the same way from the moment it is picked (R-1022). One is
 * kept at a time. Its pieces of sound are stored under their order, and what
 * rebuilds it under ABOUT; it goes once the message it is in is sent, the
 * person discards or removes it, or another takes its place. Who each speaker
 * seems to be and what the person has said of them stay with it too, and
 * signing out clears it all. */

import type { Suggested } from "./api";
import type { Draft, Saved } from "./recording";

/** What rebuilds a kept recording, and where it was made. */
export interface About {
  kind: string;
  /** When it started, in milliseconds. */
  started: number;
  /** The running time when its last piece came in. */
  seconds: number;
  missed: number;
  diagram: number | null;
  /** The diagram's name, said when the recording is offered in another. */
  name: string;
  /** A picked file's own name. */
  title?: string;
  /** A picked file's size: a page reloaded before all of it was stored left
   * only part of it. */
  size?: number;
  /** The id its upload goes under, from the moment it is in the message box;
   * none while it is still being made. */
  upload?: string;
  /** When it was put in the message box, in milliseconds. */
  attached?: number;
  /** The transcript the server started from the upload. */
  transcript?: string;
  /** Its message was sent, and no answer to it has come yet. */
  going?: boolean;
  /** Who each speaker seems to be, once answered: that call is paid for. */
  voices?: Suggested[];
  /** What the drawer that names the speakers was left holding. */
  draft?: Draft;
  /** What was saved there. */
  saved?: Saved;
}

export interface Found {
  about: About;
  pieces: Blob[];
}

/** The small part of a storage the kept recording needs. */
export interface Shelf {
  put(key: IDBValidKey, value: unknown): Promise<void>;
  /** Everything stored, ordered by key. */
  entries(): AsyncIterable<[IDBValidKey, unknown]>;
  clear(): Promise<void>;
}

const ABOUT = "about";
const DATABASE = "recording";
const SHELF = "kept";

/** How much of a picked file is stored at once, and how many pieces are read
 * back at once: a phone need never hold all of a large file in memory. */
const PIECE_BYTES = 4_000_000;
const READ_AT_ONCE = 16;

const done = (request: IDBRequest | IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    // a transaction that failed says why only once it has aborted
    const [ok, failed] = request instanceof IDBTransaction ? ["complete", "abort"] : ["success", "error"];
    request.addEventListener(ok, () => resolve());
    request.addEventListener(failed, () => reject(request.error));
  });

/** The device's IndexedDB. Private browsing or no storage at all refuses it
 * with a DOMException. */
export async function deviceShelf(): Promise<Shelf> {
  if (typeof indexedDB === "undefined") throw new DOMException("No storage on this device", "NotSupportedError");
  const opening = indexedDB.open(DATABASE, 1);
  opening.addEventListener("upgradeneeded", () => opening.result.createObjectStore(SHELF));
  await done(opening);
  const db = opening.result;
  const write = (act: (shelf: IDBObjectStore) => void) => {
    const tx = db.transaction(SHELF, "readwrite");
    act(tx.objectStore(SHELF));
    return done(tx);
  };
  return {
    put: (key, value) => write((shelf) => shelf.put(value, key)),
    clear: () => write((shelf) => shelf.clear()),
    entries: async function* () {
      let after: IDBKeyRange | undefined;
      while (true) {
        const shelf = db.transaction(SHELF).objectStore(SHELF);
        const keys = shelf.getAllKeys(after, READ_AT_ONCE);
        const values = shelf.getAll(after, READ_AT_ONCE);
        await done(values);
        for (const [i, key] of keys.result.entries()) yield [key, values.result[i]];
        if (keys.result.length < READ_AT_ONCE) return;
        after = IDBKeyRange.lowerBound(keys.result.at(-1)!, true);
      }
    },
  };
}

export class KeptRecording {
  /** Every write in the order asked, so the pieces and the time stay in step. */
  private queue: Promise<void> = Promise.resolve();
  private shelf: Promise<Shelf> | null = null;
  /** What is kept; undefined until the device has been asked. */
  private about: About | null | undefined;
  private count = 0;
  /** Counts the recordings kept and let go: what was still to be stored of an
   * earlier one no longer is. */
  private era = 0;
  /** The device would not store it; the recording goes on in memory only. */
  private failed = false;

  constructor(private readonly open: () => Promise<Shelf> = deviceShelf) {}

  /** `anyway`: tried even after the device would not store the sound. */
  private then(step: (shelf: Shelf) => Promise<void>, anyway = false): void {
    const era = this.era;
    this.queue = this.queue
      .then(async () => {
        if (era !== this.era || (this.failed && !anyway)) return;
        this.shelf ??= this.open();
        await step(await this.shelf);
        this.failed = false;
      })
      .catch((refused) => {
        if (!(refused instanceof DOMException)) throw refused;
        if (!this.failed) console.warn(`The recording is kept in memory only, not on this device: ${refused.message}`);
        this.failed = true;
        this.shelf = null;
      });
  }

  /** A new recording, in place of any kept before it; `file` is a picked
   * one's sound, which is all there from the start. */
  begin(about: About, file: File | null = null): void {
    this.era += 1;
    this.queue = this.queue.then(() => {
      this.failed = false;
    });
    this.about = file ? { ...about, size: file.size } : about;
    this.count = 0;
    this.then((shelf) => shelf.clear());
    this.mark({});
    for (let at = 0; at < (file?.size ?? 0); at += PIECE_BYTES) this.store(file!.slice(at, at + PIECE_BYTES));
  }

  /** A piece of sound, with the running time once it came in. */
  add(piece: Blob, seconds: number, missed: number, kind: string): void {
    this.store(piece);
    this.mark({ seconds, missed, kind });
  }

  private store(piece: Blob): void {
    const at = this.count++;
    this.then(async (shelf) => shelf.put(at, await piece.arrayBuffer()));
  }

  /** What became of the recording kept: its upload, its transcript, its
   * message going. A transcript is enough to carry on with, so it is kept
   * even when the device would not store the sound. */
  mark(more: Partial<About>): void {
    const about = (this.about = { ...this.about!, ...more });
    this.then(async (shelf) => {
      if (this.failed) await shelf.clear();
      await shelf.put(ABOUT, about);
    }, !!about.transcript);
  }

  /** Whether the last recording to be kept is the one that goes under this
   * upload, whatever the device made of it. */
  last(upload: string): boolean {
    return this.about?.upload === upload;
  }

  /** Whether the device holds the recording that goes under this upload. */
  holds(upload: string): boolean {
    return !this.failed && this.last(upload);
  }

  /** What is kept, as far as this page has asked the device. */
  now(): About | null {
    return this.about ?? null;
  }

  /** Whether it was in the message box of another diagram than this one, where
   * it goes back when that diagram opens. */
  elsewhere(diagram: number | null): boolean {
    return !!this.about?.upload && this.about.diagram !== diagram;
  }

  /** Once its message is sent, or the person discarded or removed it, or
   * signed out. */
  forget(): void {
    this.era += 1;
    this.about = null;
    this.then((shelf) => shelf.clear(), true);
  }

  /** Every write asked so far has landed or failed. */
  written(): Promise<void> {
    return this.queue;
  }

  /** The recording kept, if it holds any sound or has its transcript. Part of
   * a picked file is no sound: the whole of it was never stored. */
  async find(): Promise<Found | null> {
    let found = null as Found | null;
    this.then(async (shelf) => {
      let about = null as About | null;
      let pieces: Blob[] = [];
      for await (const [key, value] of shelf.entries())
        if (key === ABOUT) about = value as About;
        else pieces.push(new Blob([value as ArrayBuffer]));
      if (!about) return;
      if (pieces.reduce((all, one) => all + one.size, 0) < (about.size ?? 0)) pieces = [];
      if (pieces.length || about.transcript) found = { about, pieces };
      else await shelf.clear();
    });
    await this.queue;
    if (found && this.about === undefined) this.about = found.about;
    return found;
  }
}
