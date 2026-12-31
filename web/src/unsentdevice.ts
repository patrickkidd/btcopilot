import { type About, type Key, KeptRecording, Part, type Shelf } from "./keptrecording";

const DATABASE = "unsent";
/** Where builds of the page that were never released kept them. */
const EARLIER = ["recording", "recordings"];
const SHELF = "kept";

/** How many pieces are read back at once: a phone need never hold all of a
 * large file in memory. */
const READ_AT_ONCE = 16;

const done = (request: IDBRequest | IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    // a transaction that failed says why only once it has aborted
    const [ok, failed] = request instanceof IDBTransaction ? ["complete", "abort"] : ["success", "error"];
    request.addEventListener(ok, () => resolve());
    request.addEventListener(failed, () => reject(request.error));
  });

/** Every key under a path: an array sorts after any word or number. */
const below = (under: Key) => IDBKeyRange.bound(under, [...under, []]);

/** How long sound the server refused is kept here, as long as the server keeps
 * a recording not sent (btcopilot/models/unsentrecording.py KEPT). */
const KEPT_MS = 30 * 24 * 3600 * 1000;

/** Its time here is over: confidential sound with nowhere to go does not stay
 * for ever (R-1056). */
export const lapsed = ({ since = Infinity, refused }: About): boolean => !!refused && Date.now() - since > KEPT_MS;

function noStorage(why: unknown): void {
  if (!(why instanceof DOMException)) throw why;
  console.warn(`This device keeps no recordings: ${why.message}`);
}

/** The device's IndexedDB. Private browsing or no storage at all refuses it
 * with a DOMException. */
export async function deviceShelf(): Promise<Shelf> {
  if (typeof indexedDB === "undefined") throw new DOMException("No storage on this device", "NotSupportedError");
  for (const name of EARLIER) indexedDB.deleteDatabase(name);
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
    clear: (under) => write((shelf) => shelf.delete(below(under))),
    entries: async function* (under) {
      let range = below(under);
      while (true) {
        const shelf = db.transaction(SHELF).objectStore(SHELF);
        const keys = shelf.getAllKeys(range, READ_AT_ONCE);
        const values = shelf.getAll(range, READ_AT_ONCE);
        await done(values);
        for (const [i, key] of keys.result.entries()) yield [key as Key, values.result[i]];
        if (keys.result.length < READ_AT_ONCE) return;
        range = IDBKeyRange.bound(keys.result.at(-1)!, [...under, []], true);
      }
    },
  };
}

/** The unsent recordings of the signed-in person on this device. Another
 * person's are never read, and stay when this one signs out (R-1056). */
export class UnsentDevice {
  private opening: Promise<Shelf> | null = null;

  constructor(
    private readonly who: string,
    private readonly open: () => Promise<Shelf> = deviceShelf,
    private readonly locks: Pick<LockManager, "request"> = navigator.locks,
  ) {}

  private shelf = (): Promise<Shelf> =>
    (this.opening ??= this.open().catch((why) => {
      this.opening = null;
      throw why;
    }));

  /** A recording is one page's until that page closes, however it closes:
   * another tab leaves it alone. True once it is this page's; false when
   * another has it, unless it is to `wait` for that one to close. */
  hold(id: string, wait = false): Promise<boolean> {
    return new Promise((held) => {
      void this.locks.request(`recording ${id}`, { ifAvailable: !wait }, (lock) => {
        held(!!lock);
        return lock && new Promise<never>(() => {});
      });
    });
  }

  begin(about: About): KeptRecording {
    const kept = this.adopt({ ...about, since: Date.now() });
    kept.mark({});
    return kept;
  }

  /** One the server has and this device does not: kept here from the first
   * thing said about it. */
  adopt(about: About): KeptRecording {
    const kept = new KeptRecording(this.shelf, this.who, crypto.randomUUID(), about);
    void this.hold(kept.id);
    return kept;
  }

  /** What an earlier page left, the oldest first. */
  async all(): Promise<KeptRecording[]> {
    const found: KeptRecording[] = [];
    try {
      for await (const [key, about] of (await this.shelf()).entries([this.who, Part.About]))
        found.push(new KeptRecording(this.shelf, this.who, key[2] as string, about as About));
    } catch (why) {
      noStorage(why);
    }
    return found.sort((a, b) => a.about.started - b.about.started);
  }

  /** Signed out: what is known of the person's recordings goes, but for `kept`
   * and for what another tab still has to send or to delete on the server. */
  async clear(kept: Set<string>): Promise<void> {
    for (const one of await this.all())
      if (!kept.has(one.id) && !one.about.removed && !(await one.sound()).some((part) => part.length)) one.forget();
  }
}
