import type { Shelf } from "../src/keptrecording";

/** The device's storage, in memory, ordered by key as IndexedDB orders it:
 * numbers before words. */
export class MemoryShelf implements Shelf {
  kept = new Map<IDBValidKey, unknown>();
  refuse = false;

  async put(key: IDBValidKey, value: unknown): Promise<void> {
    if (this.refuse) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    this.kept.set(key, structuredClone(value));
  }

  async entries(): Promise<[IDBValidKey, unknown][]> {
    const rank = (key: IDBValidKey) => (typeof key === "number" ? 0 : 1);
    return [...this.kept].sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  }

  async clear(): Promise<void> {
    this.kept.clear();
  }
}
