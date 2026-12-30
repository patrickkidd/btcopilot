import { type RecordingPart, RecordingState, type UnsentRecording } from "../src/api";
import type { Key, Shelf } from "../src/keptrecording";

/** The device's storage, in memory, ordered by key as IndexedDB orders it:
 * numbers before words. */
export class MemoryShelf implements Shelf {
  kept = new Map<string, unknown>();
  refuse = false;
  /** How many pieces of sound it takes of one recording. */
  room = Infinity;

  private under(path: Key): [Key, unknown][] {
    return [...this.kept]
      .map(([key, value]): [Key, unknown] => [JSON.parse(key) as Key, value])
      .filter(([key]) => path.every((part, i) => key[i] === part));
  }

  async put(key: Key, value: unknown): Promise<void> {
    const at = key.at(-1)!;
    if (this.refuse || (typeof at === "number" && at >= this.room))
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    this.kept.set(JSON.stringify(key), structuredClone(value));
  }

  async *entries(path: Key): AsyncGenerator<[Key, unknown]> {
    const [run, last] = [([key]: [Key, unknown]) => Number(key[3] ?? 0), ([key]: [Key, unknown]) => key.at(-1)!];
    yield* this.under(path).sort((a, b) => run(a) - run(b) || (last(a) < last(b) ? -1 : 1));
  }

  async clear(path: Key): Promise<void> {
    for (const [key] of this.under(path)) this.kept.delete(JSON.stringify(key));
  }

  /** The pieces of sound it holds. */
  pieces(): number {
    return [...this.kept.keys()].filter((key) => typeof (JSON.parse(key) as Key).at(-1) === "number").length;
  }
}

/** The browser's locks among the pages of one device: each is a page's until
 * that page closes. */
export class MemoryLocks {
  private holders = new Map<string, object>();
  private queue: { name: string; page: object; take: () => void }[] = [];

  /** The locks as one page sees them. */
  page() {
    const page = {
      request: (name: string, options: LockOptions, held: (lock: Lock | null) => unknown) => {
        const take = () => {
          this.holders.set(name, page);
          held({ name, mode: "exclusive" });
        };
        if (!this.holders.has(name)) take();
        else if (options.ifAvailable) held(null);
        else this.queue.push({ name, page, take });
      },
      close: () => {
        this.queue = this.queue.filter((one) => one.page !== page);
        for (const [name, holder] of [...this.holders]) {
          if (holder !== page) continue;
          this.holders.delete(name);
          const next = this.queue.findIndex((one) => one.name === name);
          if (next >= 0) this.queue.splice(next, 1)[0].take();
        }
      },
    };
    return page as unknown as LockManager & { close: () => void };
  }
}

const JSON_TYPE = "application/json";

/** The fields each write of an unsent recording takes, by doc/API.md. */
const TAKES = { POST: ["file_name"], PATCH: ["state", "seconds", "voices", "title", "recorded_on"] };

/** A request the contract does not take fails its test: it is a mistake in the
 * page, not an answer the page is to live with. */
function heed(request: string, { headers, body }: RequestInit): void {
  const [method, path] = request.split(" ");
  const type = (headers as Record<string, string> | undefined)?.["Content-Type"];
  const refuse = (why: string) => {
    throw new Error(`Against doc/API.md: ${request}: ${why}`);
  };
  if (method === "PUT" && (type !== "application/octet-stream" || !(body instanceof Blob))) refuse("a piece is raw bytes");
  if (method === "POST" && path.endsWith("/parts") && body !== undefined) refuse("a new part takes no body");
  if (!(method === "PATCH" || path === "/recordings") || method === "GET") return;
  if (type !== JSON_TYPE || typeof body !== "string") return refuse("the body is a JSON object");
  const sent = JSON.parse(body) as unknown;
  if (sent === null || typeof sent !== "object" || Array.isArray(sent)) return refuse("the body is a JSON object");
  const unknown = Object.keys(sent).filter((name) => !TAKES[method as keyof typeof TAKES].includes(name));
  if (unknown.length) refuse(`unknown ${unknown.join(", ")}`);
  if ("state" in sent && sent.state !== RecordingState.Stopped) refuse("a state is set only to stopped");
}

/** The server's unsent recordings, answering as doc/API.md says. */
export class MemoryServer {
  rows = new Map<number, UnsentRecording>();
  sound = new Map<number, string>();
  /** The parts after the first, by row. */
  private later = new Map<number, RecordingPart[]>();
  /** Every request, as "PUT /recordings/1/audio/2". */
  asked: string[] = [];
  /** The transcripts started, each one paid for. */
  transcripts = 0;
  /** Answers in the place of the server's own, given the request: a status
   * and its words, or a lost connection. */
  fault: (request: string) => Response | Promise<Response> | null = () => null;
  /** The server does what is asked, and its answer never arrives. */
  mute: (request: string) => boolean = () => false;
  /** Where a stopped recording has got by the next read. */
  transcribed = true;
  utterances = [
    { speaker: "A", text: "Where were you born?" },
    { speaker: "B", text: "Galway." },
  ];
  /** The most requests under way at once. */
  busiest = 0;
  private busy = 0;
  private made = 0;

  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const [path, query] = url.replace("/app", "").split("?");
    const request = `${init.method} ${path}`;
    this.asked.push(request);
    this.busiest = Math.max(this.busiest, ++this.busy);
    try {
      heed(request, init);
      const fault = await this.fault(request);
      if (fault) return fault;
      const answer = await this.answer(request, new URLSearchParams(query), init.body as string | Blob);
      if (this.mute(request)) throw new TypeError("Load failed");
      answer.headers.set("Date", this.at());
      return answer;
    } finally {
      this.busy -= 1;
    }
  };

  /** Its clock, which runs ahead of the device's. */
  now = () => Date.now() + 3_600_000;
  private at = (ms = 0) => new Date(this.now() - ms).toISOString();

  private async answer(request: string, query: URLSearchParams, body: string | Blob): Promise<Response> {
    const [method, , , id, , n] = request.split(/[ /]/);
    if (id === "voices")
      return Response.json({
        voices: this.utterances.map(({ speaker, text }) => ({ label: speaker, said: text, suggestion: null })),
        unnamed_person_ids: [],
        names_heard: [],
      });
    if (method === "GET" && id === undefined)
      return Response.json(
        [...this.rows.values()].filter((row) => row.bytes && row.diagram_id === Number(query.get("diagram_id"))),
      );
    if (method === "POST" && id === undefined) {
      const row = this.begin(Number(query.get("diagram_id")), (JSON.parse(body as string) as { file_name: string | null }).file_name);
      return Response.json(row, { status: 201 });
    }
    const row = this.rows.get(Number(id));
    if (!row) return new Response("Not Found", { status: 404 });
    if (method === "DELETE") {
      this.rows.delete(row.id);
      return new Response(null, { status: 204 });
    }
    if (method !== "GET" && row.state === RecordingState.Expired)
      return new Response("That recording expired on 30 December 2026.", { status: 410 });
    if (method === "PUT") return this.piece(row, Number(query.get("part")), Number(n), await (body as Blob).text());
    if (method === "POST") {
      if (row.state !== RecordingState.Recording) return new Response("It takes no more sound.", { status: 409 });
      const later = this.later.get(row.id)!;
      later.push({ part: later.length + 2, pieces_held: 0, bytes: 0 });
      return Response.json(row, { status: 201 });
    }
    if (method === "PATCH") this.change(row, JSON.parse(body as string) as Partial<UnsentRecording>);
    if (method === "GET" && row.state === RecordingState.Transcribing && this.transcribed)
      Object.assign(row, { state: RecordingState.Transcribed, utterances: this.utterances, seconds: 150, price: 0.01 });
    return Response.json(row);
  }

  begin(diagram: number, file_name: string | null): UnsentRecording {
    const at = this.at();
    const later: RecordingPart[] = [];
    const row: UnsentRecording = {
      get parts() {
        const held = (what: "pieces_held" | "bytes") => this[what] - later.reduce((all, one) => all + one[what], 0);
        if (this.state === RecordingState.Expired) return [];
        return [{ part: 1, pieces_held: held("pieces_held"), bytes: held("bytes") }, ...later];
      },
      id: ++this.made, diagram_id: diagram, state: RecordingState.Recording, file_name, pieces_held: 0, bytes: 0,
      bytes_left: 500_000_000, seconds: null, price: null, utterances: null, voices: null, title: null,
      recorded_on: null, created_at: at, updated_at: at, expires_at: at,
    };
    this.rows.set(row.id, row);
    this.sound.set(row.id, "");
    this.later.set(row.id, later);
    return row;
  }

  /** One another device of the person's left, `quiet` since its last sound. */
  left(diagram: number, more: Partial<UnsentRecording> = {}, quiet = 0): UnsentRecording {
    const row = this.begin(diagram, null);
    this.sound.set(row.id, "made");
    return Object.assign(row, { pieces_held: 1, bytes: 4, title: "28 Dec 1:19 PM", recorded_on: "2026-12-28", updated_at: this.at(quiet), ...more });
  }

  private piece(row: UnsentRecording, number: number, n: number, sound: string): Response {
    if (row.state !== RecordingState.Recording) return new Response("It takes no more sound.", { status: 409 });
    const part = row.parts.find((one) => one.part === number);
    if (!part || n > part.pieces_held + 1) return Response.json(row, { status: 409 });
    if (n === part.pieces_held + 1) {
      if (row.parts.at(-1)!.part !== number) return Response.json(row, { status: 409 });
      const later = this.later.get(row.id)!.find((one) => one.part === number);
      if (later) Object.assign(later, { pieces_held: n, bytes: later.bytes + sound.length });
      this.sound.set(row.id, this.sound.get(row.id)! + sound);
      row.pieces_held += 1;
      row.updated_at = this.at();
      row.bytes += sound.length;
    }
    return Response.json(row);
  }

  private change(row: UnsentRecording, { state, ...more }: Partial<UnsentRecording>): void {
    Object.assign(row, more);
    if (row.state !== RecordingState.Stopped) row.updated_at = this.at();
    if (state === undefined || ![RecordingState.Recording, RecordingState.Failed].includes(row.state)) return;
    if (row.state === RecordingState.Failed) Object.assign(row, { voices: null, utterances: null });
    row.state = RecordingState.Transcribing;
    this.transcripts += 1;
  }
}
