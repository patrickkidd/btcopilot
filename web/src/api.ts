import type {
  Account,
  Attached,
  NextMeeting,
  BallotItem,
  BallotState,
  Entry,
  Repaired,
  Vote,
  VoteChoice,
  CoderLine,
  Coding,
  Cut,
  CutLines,
  CodingRecord,
  SessionTurns,
  CodingThread,
  Rule,
  Scribed,
  Tasks,
  Diagram,
  Imported,
  InteractionKind,
  ItemKind,
  PlayReply,
  Pushback,
  QuestionOutcome,
  QuestionState,
  PairBond,
  Person,
  Passkey,
  Picked,
  Cast,
  Shadows,
  PasskeyCreationOptions,
  Preferences,
  Started,
  Report,
  Result,
  Session,
  SessionKind,
  Decision,
  Delivery,
  Tally,
  Statement,
  Passages,
  Rewrite,
  Timeline,
  TimelineEvent,
  User,
  Utterance,
  Voice,
} from "./types";
import type { Turn } from "./spoken";

const ROOT = "/app";
/** The review is its own door, beside the app's own (R-0296). */
const REVIEW = "/review";

/** How long the page waits for an answer before it tells the reader nothing
 * came back. A server that never answers must not leave a caret blinking. */
export const PATIENCE_MS = 60_000;
/** How long the page waits for a play-by-play: the server's own longest answer
 * (btcopilot/playturn.py WAIT), so a slow model fails with the server's error. */
export const PLAY_WAIT_S = 390;
/** How long the page waits for the scribe: the server's own longest answer,
 * every one of its model answers (btcopilot/review/scribe.py MAX_STEPS) at its
 * Gemini model's own limit (btcopilot/llmutil.py GEMINI_TIMEOUT_MS) and a
 * little over, so a slow scribe that still writes is never shown as not saved;
 * btcopilot/tests/review/test_scribe.py fails when the two part ways. */
export const SCRIBE_WAIT_S = 990;

/** The session's newest CSRF token: the server sends it on every answer, so
 * a token replaced on the server reaches the page with the next answer, not
 * only on a reload; until one comes, the one the page was served with. */
let token: string | null = null;

export function csrf(): string {
  return token ?? document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? "";
}

/** How far the server's clock is ahead of the device's, by its last answer. */
let ahead = 0;

/** The time on the server's clock, which its rows are stamped by. */
export const serverNow = () => Date.now() + ahead;

/** Keep the token an answer carries, for every write after it, and the time. */
function heed(response: Response): void {
  const date = response.headers.get("Date");
  if (date) ahead = Date.parse(date) - Date.now();
  const fresh = response.headers.get("X-CSRFToken");
  if (fresh) token = fresh;
}

/** A request that did not come back with an answer. It keeps the status so the
 * page can say which of the three things happened: nothing came back, the
 * server refused it, or the server broke. */
export class Failed extends Error {
  constructor(
    readonly status: number,
    readonly request: string,
    /** The server's own words, or the network's when nothing came back. */
    readonly said: string,
  ) {
    super(`${status || "no answer"}: ${request}: ${said}`);
    this.name = "Failed";
  }

  /** Nothing came back at all: the network, or a server that never answered. */
  get silent(): boolean {
    return this.status === 0;
  }
}

/** The part of a coach-facing reason that says what to do. */
const instruction = (said: string) => said.split(": ").slice(1).join(": ");

/** What went wrong, in the words the reader needs: when the server refused a
 * write, the `words` it gave for that. A hand edit's refusal is already whole
 * plain words; the default keeps what to do from a reason written for the coach. */
export function whatFailed(error: unknown, words = instruction): string {
  const failed = error instanceof Failed ? error : null;
  if (!failed) throw error;
  console.warn(failed.message);
  if (failed.silent) return "No answer from the server";
  if (failed.status >= 500) return "The server broke on that one";
  return words(failed.said) || "That did not go in";
}

/** The server's own words for a refusal when they are one plain sentence,
 * these words otherwise: an error page is never shown as it came. */
export function refusedWith(error: unknown, words: string): string {
  const failed = error instanceof Failed ? error : null;
  if (!failed) throw error;
  console.warn(failed.message);
  const said = failed.said.trim();
  return failed.status >= 400 && failed.status < 500 && /^[^<>\n]{1,300}$/.test(said) ? said : words;
}

/** A request for a diagram that is no longer the one open: the page opened
 * another before the answer came, so nothing is drawn from it. */
export class Dropped extends Error {
  constructor(readonly request: string) {
    super(`dropped: ${request}`);
    this.name = "Dropped";
  }
}

export async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  patience?: number,
  signal?: AbortSignal,
): Promise<T> {
  return send(method, ROOT + path, body, false, patience, signal);
}

/** The same request against the review's own endpoints. */
async function ask<T>(method: string, path: string, body?: unknown, patience?: number): Promise<T> {
  return send(method, REVIEW + path, body, false, patience);
}

async function send<T>(
  method: string,
  url: string,
  body?: unknown,
  keepalive = false,
  patience = PATIENCE_MS,
  signal?: AbortSignal,
): Promise<T> {
  // Held by its timer until the answer is read. A signal nothing holds, as
  // AbortSignal.any() makes, is discarded by WebKit within seconds, and the
  // request it was given to then never ends (R-1022).
  const gate = new AbortController();
  const stop = () => gate.abort();
  const limit = setTimeout(stop, patience);
  signal?.addEventListener("abort", stop);
  if (signal?.aborted) stop();
  try {
    const response = await fetch(url, {
      method,
      keepalive,
      // a form sets its own type, with the boundary between its parts
      headers: body instanceof FormData ? { "X-CSRFToken": csrf() } : {
        "Content-Type": body instanceof Blob ? "application/octet-stream" : "application/json",
        "X-CSRFToken": csrf(),
      },
      body: body === undefined || body instanceof FormData || body instanceof Blob ? body : JSON.stringify(body),
      signal: gate.signal,
    });
    heed(response);
    if (!response.ok)
      throw new Failed(response.status, `${method} ${url}`, await response.text());
    // an empty answer left unread is logged by the browser as aborted
    if (response.status === 204) {
      await response.text();
      return undefined as T;
    }
    return (await response.json()) as T;
  } catch (error) {
    if (signal?.aborted) throw new Dropped(`${method} ${url}`);
    // Only a request that never got an answer: the network, or the wait above
    // running out. Anything else thrown here is a mistake in this code and has
    // to surface as itself rather than as the server being unreachable.
    if (error instanceof Failed) throw error;
    if (!(error instanceof TypeError || error instanceof DOMException)) throw error;
    throw new Failed(0, `${method} ${url}`, error.message);
  } finally {
    clearTimeout(limit);
    signal?.removeEventListener("abort", stop);
  }
}

/** Which diagram a request is about: the one the page has open, or the one a
 * coding is of. Every route that reads or writes a diagram takes the same
 * query; a page that has no diagram yet names none, and the server uses the
 * one the account is on. */
const onDiagram = (path: string, diagramId?: number | null) =>
  diagramId === undefined || diagramId === null
    ? path
    : `${path}${path.includes("?") ? "&" : "?"}diagram_id=${diagramId}`;

/** The record of the diagram open, or of the one a coding is of. */
export const timeline = (diagramId: number | null, signal?: AbortSignal) =>
  call<Timeline>("GET", onDiagram("/timeline", diagramId), undefined, undefined, signal);

/** The passages behind the case report's book buttons (R-0692). */
/** The coach rewrites every card it writes on the case report, and how far
 * it has got (R-0825). */
export const rewriteReport = (diagramId: number | null, signal?: AbortSignal) =>
  call<Rewrite>("POST", onDiagram("/case-report-rewrites", diagramId), undefined, undefined, signal);
export const reportRewrite = (id: string) => call<Rewrite>("GET", `/case-report-rewrites/${id}`);

export const casePassages = (diagramId: number | null, signal?: AbortSignal) =>
  call<Passages>("GET", onDiagram("/case-report-passages", diagramId), undefined, undefined, signal);

/** The browser's IANA time zone, sent with each message so the coach's
 * "today" is the person's day, not the server's (R-0760). */
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A new turn's id, in the server's own shape, made once per message and sent
 * again on every try again of it, so the words are stored once (R-0182). */
export const turnId = () => crypto.randomUUID().replaceAll("-", "");

/** One agent-loop turn. The send is short: it stores the words and hands the
 * turn to the coach, which answers on the turn's own stream. The server puts
 * them in the sitting they belong to; words it already holds under this turn
 * are handed back as they stand. */
export const say = (diagramId: number | null, turn: string, statement: string, attached: File | Heard | null = null) =>
  call<Started & Attached>(
    "POST",
    onDiagram("/chat", diagramId),
    attached ? said(statement, timeZone(), turn, attached) : { statement, time_zone: timeZone(), turn_id: turn },
    attached ? READ_MS : undefined,
  );

/** A message with a file goes as a form. The server checks the file and
 * answers; a text file's words come back with the answer, a PDF or a photo is
 * read on the worker before the coach's turn, and the thread carries the text
 * once it is in. A recording goes as its id: the server has its transcript and
 * who each speaker is, and writes its text from them as it does a file's
 * (R-1011). */
export function said(statement: string, zone: string, turn: string, attached: File | Heard): FormData {
  const form = new FormData();
  form.append("statement", statement);
  form.append("time_zone", zone);
  form.append("turn_id", turn);
  if (attached instanceof File) form.append("file", attached, attached.name);
  else form.append("recording", String(attached.recording));
  return form;
}

/** How long a send may take with a file of the largest size the server takes:
 * the upload on a slow link, and the server's checks of it. */
const READ_MS = 120_000;

/** Where one sitting starts, carried by its first words, and when the
 * sitting before it started; the family's first sitting has none before it. */
export interface Sitting {
  id: number;
  started: string;
  previous_started: string | null;
}

/** A statement as the thread reads it: which sitting it is in, and on a
 * sitting's first words, the sitting itself. */
export type Said = Statement & { session_id: number; sitting: Sitting | null };

/** The family's one thread, newest page first; `before` reads the page of
 * words just older than that statement. */
export const thread = (diagramId: number | null, before?: number, signal?: AbortSignal) =>
  call<Said[]>(
    "GET",
    onDiagram(before === undefined ? "/statements" : `/statements?before=${before}`, diagramId),
    undefined,
    undefined,
    signal,
  );

/** Pick a failed turn up where it stopped, on the same turn: nothing new is
 * said (R-0477). */
export const resume = (turnId: string) =>
  call<Started>("POST", `/turns/${turnId}/resume`);

/** Ask the running turn to end at its next step; its edits are taken back
 * and its stream says so (R-0636). */
export const stop = (turnId: string) =>
  call<{ turn_id: string }>("POST", `/turns/${turnId}/stop`);

/** Follow a running turn. A page attaching to one reads it from the start and
 * draws the bubble again; the browser's own reconnect says where it got to
 * with Last-Event-ID, so nothing already read is read twice. */
export const turnEvents = (turnId: string) =>
  new EventSource(`${ROOT}/turns/${turnId}/events`);

/** Every write to one diagram, whoever made it, for as long as the diagram
 * is open; the browser's own reconnect says where it got to with
 * Last-Event-ID. */
export const diagramEvents = (diagramId: number) =>
  new EventSource(`${ROOT}/diagrams/${diagramId}/events`);

/** The release the server is running now. */
export const version = () =>
  call<{ version: string }>("GET", "/version").then((answer) => answer.version);

export const play = (diagramId: number | null, clusterId: string, signal?: AbortSignal) =>
  call<PlayReply>(
    "POST",
    onDiagram("/play", diagramId),
    { cluster_id: clusterId },
    PLAY_WAIT_S * 1000,
    signal,
  );

/** Every tap is learning data (R-0077), including the looks that send nothing.
 * A tap with no item in view is still about the record, so it is stored against
 * the diagram itself rather than dropped. */
export const record = (
  diagramId: number,
  kind: InteractionKind,
  itemKind: ItemKind,
  itemId: string | null = null,
) =>
  call<void>("POST", "/interactions", {
    diagram_id: diagramId,
    kind,
    item_kind: itemKind,
    item_id: itemId,
  });

export interface ProductEvent {
  screen: string;
  name: string;
  item_kind: ItemKind | null;
  item_id: string | null;
  diagram_id: number | null;
  at: string;
}

/** Sent with keepalive so the batch flushed as the page hides still lands. */
export const productEvents = (sessionId: string, events: ProductEvent[]) =>
  send<{ stored: number }>(
    "POST",
    ROOT + "/product-events",
    { session_id: sessionId, events },
    true,
  );

export const session = (id: number) =>
  call<Session & { statements: Statement[] }>("GET", `/sessions/${id}`);

/** A recording's session: its turns, and the ids of the diagram's people who have no name. */
export type Recorded = Session & { statements: (Statement & Turn)[]; unnamed_person_ids: number[] };

/** A sent recording's session: its title, its date and its turns of talk,
 * each under its speaker (R-1017). */
export const recording = (id: number) => call<Recorded>("GET", `/sessions/${id}`);

export const saveEvent = (
  id: number | null,
  body: Partial<TimelineEvent>,
  diagramId?: number,
) =>
  id === null
    ? call<TimelineEvent>("POST", onDiagram("/events", diagramId), body)
    : call<TimelineEvent>("PATCH", onDiagram(`/events/${id}`, diagramId), body);

export const deleteEvent = (id: number, diagramId?: number) =>
  call<void>("DELETE", onDiagram(`/events/${id}`, diagramId));

/** The record's Person: a name, a last name and a gender. When someone was
 * born, and whether they have died, are events about them. */
export const savePerson = (
  id: number | null,
  body: Partial<Person>,
  diagramId?: number,
) =>
  id === null
    ? call<Person>("POST", onDiagram("/people", diagramId), body)
    : call<Person>("PATCH", onDiagram(`/people/${id}`, diagramId), body);

export const deletePerson = (id: number, diagramId?: number) =>
  call<void>("DELETE", onDiagram(`/people/${id}`, diagramId));

/** The bond between two people: one ever between any two of them, saying
 * whether they married. When it started and ended are events (R-0326). */
export const savePairBond = (
  id: number | null,
  body: Partial<PairBond>,
  diagramId?: number,
) =>
  id === null
    ? call<PairBond>("POST", onDiagram("/pair_bonds", diagramId), body)
    : call<PairBond>("PATCH", onDiagram(`/pair_bonds/${id}`, diagramId), body);

export const deletePairBond = (id: number, diagramId?: number) =>
  call<void>("DELETE", onDiagram(`/pair_bonds/${id}`, diagramId));

/** The reader's own change to a question or an impression: putting it away,
 * or pushing back on it. It stays in the record for the coach. */
export const saveQuestion = (
  diagramId: number | null,
  id: string,
  body: { state?: QuestionState; outcome?: QuestionOutcome; pushback?: Pushback },
) => call<unknown>("PATCH", onDiagram(`/questions/${id}`, diagramId), body);

/** Sessions, newest activity first. The server has no current-session pointer:
 * posting into a session is what makes it the one you come back to. */
export const sessionIndex = (diagramId: number | null, signal?: AbortSignal) =>
  call<Session[]>("GET", onDiagram("/sessions", diagramId), undefined, undefined, signal);

/** One family's sessions where something said carries every word, searched
 * the way the coach searches the chat. */
export const sessionSearch = (diagramId: number, words: string) =>
  call<Session[]>(
    "GET",
    `${onDiagram("/sessions", diagramId)}&words=${encodeURIComponent(words)}`,
  );

export const newSession = (diagramId: number | null, kind?: SessionKind) =>
  call<Session>("POST", onDiagram("/sessions", diagramId), kind ? { kind } : {});

export const deleteSession = (id: number) => call<void>("DELETE", `/sessions/${id}`);

export const renameSession = (id: number, title: string) =>
  call<Session>("PATCH", `/sessions/${id}`, { title });

/** Who each speaker of a sent recording is, said again, each by its speaker
 * row: the thread comes back under the new names. */
export const saveSpeakers = (id: number, speakers: (Named & { id: number })[]) =>
  call<Recorded>("PATCH", `/sessions/${id}`, { speakers });

/** A bug or feedback the coach offered and the person answered (R-0056). */
export const report = (body: Report) => call<{ id: number }>("POST", "/reports", body);

export const preferences = () => call<Preferences>("GET", "/preferences");

export const setPreferences = (body: Partial<Preferences>) =>
  call<Preferences>("PATCH", "/preferences", body);

export const account = () => call<Account>("GET", "/account");

/** The signed-in person's notifications, newest first: the unread ones, or
 * with `all` the opened ones too. */
export const notifications = (all = false) =>
  call<Delivery[]>("GET", `/notifications${all ? "?all=true" : ""}`);

/** Opening and putting away are one stamp, and the first counts. */
export const openNotification = (id: number) =>
  call<Delivery>("PATCH", `/notifications/${id}`, { opened: true });

/** Every diagram the user can open — owned and granted — most recently active
 * first, each with how many sessions sit on it. */
export const diagrams = (userId?: number) =>
  call<Diagram[]>("GET", `/diagrams${userId === undefined ? "" : `?user_id=${userId}`}`);

/** People found by email or name, for admins only. */
export const users = (q: string) =>
  call<User[]>("GET", `/users?q=${encodeURIComponent(q)}`);

/** Put the app on one of the user's diagrams. Which one is free of charge is a
 * billing fact and is never written by switching. */
export const selectDiagram = (id: number, signal?: AbortSignal) =>
  call<Diagram>("POST", `/diagrams/${id}/select`, undefined, undefined, signal);

/** A new diagram, anyone's to make: an empty one the app is put on straight
 * away (R-0243). `ownFamily` answers "Is this your own family?" (FD-387). */
export const newDiagram = (name: string, ownFamily: boolean) =>
  call<Diagram>("POST", "/diagrams", { name, own_family: ownFamily });

/** The owner renames their diagram. */
export const renameDiagram = (id: number, name: string) =>
  call<Diagram>("PATCH", `/diagrams/${id}`, { name });

/** A new diagram from a desktop Family Diagram file, made in the request and
 * put the app on (R-0899). */
export function importDiagram(file: File, name: string): Promise<Imported> {
  const form = new FormData();
  form.append("file", file, file.name);
  form.append("name", name);
  return call("POST", "/diagrams", form, READ_MS);
}

/** Who the signed-in user is in a diagram, or nobody (FD-387). */
export const setPerson = (diagramId: number, personId: number | null) =>
  call<Diagram>("PATCH", `/diagrams/${diagramId}/access`, { person_id: personId });

/** A diagram gone for good; the free one is never deleted. */
export const deleteDiagram = (id: number) => call<void>("DELETE", `/diagrams/${id}`);

/** Where an unsent recording has got on the server. */
export enum RecordingState {
  Recording = "recording",
  Stopped = "stopped",
  Transcribing = "transcribing",
  Transcribed = "transcribed",
  Failed = "failed",
  Expired = "expired",
}

/** A recording the server keeps until it is sent (R-1022). */
export interface UnsentRecording {
  id: number;
  diagram_id: number;
  state: RecordingState;
  /** A picked file's own name; null for one recorded in the app. */
  file_name: string | null;
  /** The sound files it holds, the oldest first; only the last takes more. */
  parts: RecordingPart[];
  pieces_held: number;
  bytes: number;
  bytes_left: number;
  seconds: number | null;
  /** The dollars transcribing it cost, once transcribed. */
  price: number | null;
  utterances: Utterance[] | null;
  voices: Record<string, Named> | null;
  title: string | null;
  recorded_on: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

/** One unbroken run of a recorder, a sound file of its own; its pieces are
 * counted from 1. */
export interface RecordingPart {
  part: number;
  pieces_held: number;
  bytes: number;
}

/** A recording kept on the server from its first second until it is sent
 * (R-1022); `fileName` is a picked file's own name, null for one made here. */
export const startRecording = (diagramId: number | null, fileName: string | null) =>
  call<UnsentRecording>("POST", onDiagram("/recordings", diagramId), { file_name: fileName });

/** A new part, for a recorder that starts again; no earlier one takes more
 * sound from then on. */
export const startPart = (id: number) => call<UnsentRecording>("POST", `/recordings/${id}/parts`);

/** Piece `n` of a part: the bytes after those the server holds of it. */
export const sendPiece = (id: number, part: number, n: number, sound: Blob) =>
  call<UnsentRecording>("PUT", `/recordings/${id}/audio/${n}?part=${part}`, sound);

/** What the page may write on an unsent recording. */
export interface RecordingChange {
  state?: RecordingState.Stopped;
  seconds?: number;
  voices?: Record<string, Named>;
  title?: string;
  recorded_on?: string;
}

/** How long the server may take to send a recording on once it has it all. */
const SENDING_ON_MS = 300_000;

/** Stop answers only once AssemblyAI has the sound, and outlives the page. */
export const changeRecording = (id: number, change: RecordingChange) =>
  send<UnsentRecording>("PATCH", `${ROOT}/recordings/${id}`, change, !!change.state, change.state ? SENDING_ON_MS : undefined);

/** The unsent recording as the server has it; read while it is transcribing,
 * it says how far the transcript has got. */
export const unsentRecording = (id: number, signal?: AbortSignal) =>
  call<UnsentRecording>("GET", `/recordings/${id}`, undefined, undefined, signal);

/** The person's own unsent recordings on a diagram, from every device of
 * theirs, the oldest first. */
export const unsentRecordings = (diagramId: number | null) =>
  call<UnsentRecording[]>("GET", onDiagram("/recordings", diagramId));

export const deleteRecording = (id: number) => call<void>("DELETE", `/recordings/${id}`);

/** Who a speaker in a recording sent with a message is: a person in the
 * diagram (one made on Save included), the clinician, or someone the diagram
 * leaves out, by name. */
export type Named = { person_id: number } | { clinician: true; name?: string };

/** A recording as a message carries it, and the title the thread shows. */
export interface Heard {
  recording: number;
  title: string;
}

/** Who the server takes a voice to be. Mirrors the server's suggestion kinds. */
export enum SuggestedWho {
  Person = "person",
  NewPerson = "new_person",
  Clinician = "clinician",
}

/** Who the app takes a voice to be, from what was said: a person in the
 * diagram, with the name heard when they have none there; the clinician under
 * the name heard, if one was; or someone new under the name heard, or under a
 * stand-in, "Person 1", when none was. The words it rests on, and the voice
 * that said them, are null for a stand-in. */
export interface Suggestion {
  who: SuggestedWho;
  person_id: number | null;
  name: string | null;
  because: string | null;
  said_by: string | null;
  stand_in: boolean;
}

/** A voice, and who it seems to be. The server suggests someone for every
 * voice; the page holds none when the call failed, when the person suggested
 * has left the diagram since, or for a recording already sent. */
export type Suggested = Voice & { suggestion: Suggestion | null };

/** Who each voice of a transcript seems to be, and the ids of the diagram's
 * people who have no name. */
export interface Voices {
  voices: Suggested[];
  unnamed_person_ids: number[];
  /** Names said in the recording of someone not in the diagram. */
  names_heard: string[];
}

/** The voices a transcript holds, each with the first thing it said. */
export const recordingVoices = (diagramId: number | null, utterances: Utterance[]) =>
  call<Voices>("POST", onDiagram("/recordings/voices", diagramId), { utterances });

/** The devices this account can sign in from without an emailed code. */
export const passkeys = () =>
  call<{ passkeys: Passkey[] }>("GET", "/passkeys").then((r) => r.passkeys);

export const passkeyRegisterOptions = () =>
  call<PasskeyCreationOptions>("POST", "/passkeys/register/options");

export const addPasskey = (credential: unknown) =>
  call<{ passkey: Passkey }>("POST", "/passkeys/register", credential).then(
    (r) => r.passkey,
  );

export const revokePasskey = (id: number) =>
  call<{ revoked: boolean }>("POST", `/passkeys/${id}/revoke`);

/** The one thing to code now, and what is already finished (R-0265). */
export const tasks = () => ask<Tasks>("GET", "/tasks");

/** Starting a task is making your own coding of that cut; asking twice gives
 * back the one you already have. */
export const startCoding = (cutId: number) =>
  ask<Coding>("POST", "/codings", { cut_id: cutId });

export const codingThread = (codingId: number) =>
  ask<CodingThread>("GET", `/codings/${codingId}/thread`);

/** What the coder says one turn tells them happened. The scribe writes it into
 * their record, or offers the people it could be, and answers in words when
 * the coder asked something; `personId` is the one the coder tapped. */
export const scribe = (
  codingId: number,
  statementId: number,
  text: string,
  personId: number | null = null,
) =>
  ask<Scribed>(
    "POST",
    `/codings/${codingId}/scribe`,
    { statement_id: statementId, text, person_id: personId },
    SCRIBE_WAIT_S * 1000,
  );

/** Done: the coding is submitted for the meeting and cannot change (R-0271). */
export const finishCoding = (codingId: number) =>
  ask<Coding>("PATCH", `/codings/${codingId}`, { done_at: true });

/** ── The agenda ──────────────────────────────────────────────────────────
 * What Patrick put on the agenda, who is coding it and the one tap that opens
 * the vote (R-0258, R-0267). */

export const onAgenda = () => ask<Cut[]>("GET", "/cuts?on_agenda=true");

/** Every cut, whatever state it is in, so the agenda can offer the result of
 * the ones the room has already ratified. */
export const allCuts = () => ask<Cut[]>("GET", "/cuts");

/** One family's cuts, oldest first, so selecting a cut knows where the room
 * last ratified. */
export const diagramCuts = (diagramId: number) =>
  ask<Cut[]>("GET", `/cuts?diagram_id=${diagramId}`);

/** The whole thread of the sitting's family, which the agenda row reads the
 * days and sittings a cut spans from. */
export const sessionTurns = (discussionId: number) =>
  ask<SessionTurns>("GET", `/turns?discussion_id=${discussionId}`);

/** Putting lines of a thread on the agenda: the first and the last line
 * tapped, in one sitting or across several. */
export const putOnAgenda = (
  startStatementId: number,
  endStatementId: number,
  meetingDate: string | null,
) =>
  ask<Cut>("POST", "/cuts", {
    start_statement_id: startStatementId,
    end_statement_id: endStatementId,
    meeting_date: meetingDate,
  });

export const moveCut = (cutId: number, startStatementId: number, endStatementId: number) =>
  ask<Cut>("PATCH", `/cuts/${cutId}`, {
    start_statement_id: startStatementId,
    end_statement_id: endStatementId,
  });

export const setMeetingDate = (cutId: number, meetingDate: string) =>
  ask<Cut>("PATCH", `/cuts/${cutId}`, { meeting_date: meetingDate });

/** Nothing opens the vote but Patrick pressing it (R-0273). */
export const openVote = (cutId: number) =>
  ask<Cut>("PATCH", `/cuts/${cutId}`, { vote_opened_at: true });

export const closeVote = (cutId: number) =>
  ask<Cut>("PATCH", `/cuts/${cutId}`, { vote_opened_at: false });

/** Off the agenda again, which only works before anyone has started. */
export const offAgenda = (cutId: number) =>
  ask<{ id: number }>("DELETE", `/cuts/${cutId}`);

/** One line per coder: not started, coding, done or voted (R-0258). */
export const coders = (cutId?: number) =>
  ask<CoderLine[]>("GET", cutId === undefined ? "/coders" : `/coders?cut_id=${cutId}`);

export const nudge = () =>
  ask<{ nudged: number[]; nudged_at: string }>("POST", "/nudges", {});

/** ── The ballot ────────────────────────────────────────────────────────
 * Every item of a cut as every coder saw it, and this coder's own votes on
 * them. Names are not in either answer while people are voting (R-0272). */

export const cut = (cutId: number) => ask<Cut>("GET", `/cuts/${cutId}`);

export const cutLines = (cutId: number) => ask<CutLines>("GET", `/cuts/${cutId}/lines`);

export const items = (cutId: number) =>
  ask<BallotItem[]>("GET", `/items?cut_id=${cutId}`);

export const votes = (cutId: number) => ask<Vote[]>("GET", `/votes?cut_id=${cutId}`);

/** The family each coding was written on, which is what a person or a bond is
 * drawn against: a version of a person says nothing on its own (R-0326). */
export const records = (cutId: number) =>
  ask<CodingRecord[]>("GET", `/records?cut_id=${cutId}`);

/** One vote on one item: a take as it was written, a take of your own, or that
 * this should not be an event in the record at all (R-0257). */
export const castVote = (
  itemId: number,
  choice: VoteChoice,
  value: Record<string, unknown> | null,
  reason: string | null,
) => ask<Vote>("PUT", `/items/${itemId}/vote`, { choice, value, reason });

/** A second tap on what was picked takes the vote back, and the item is open
 * again (R-0965). */
export const unvote = (itemId: number) =>
  ask<{ id: number }>("DELETE", `/items/${itemId}/vote`);

/** ── The pairings ──────────────────────────────────────────────────────
 * The ballot's pairings are built by a model call in the background; Patrick
 * looks them over, joins and splits, then opens the vote (R-0961, R-0963). */

export const buildPairings = (cutId: number) =>
  ask<{ ballot: BallotState }>("POST", "/items", { cut_id: cutId });

/** A split: these entries leave their pairings and become one of their own. */
export const split = (cutId: number, opinions: Entry[]) =>
  ask<Repaired>("POST", "/items", { cut_id: cutId, opinions });

/** A join: the pairing's whole entry list, the ones named elsewhere moved in. */
export const join = (itemId: number, opinions: Entry[]) =>
  ask<Repaired>("PATCH", `/items/${itemId}`, { opinions });

/** ── The meeting ───────────────────────────────────────────────────────
 * The same items read with the names on, which is where they first appear,
 * the tally beside each, the choice the room makes and the one button that
 * ratifies (R-0252, R-0257, R-0273). */

export const namedItems = (cutId: number) =>
  ask<BallotItem[]>("GET", `/items?cut_id=${cutId}&named=true`);

export const tallies = (cutId: number) =>
  ask<Tally[]>("GET", `/tallies?cut_id=${cutId}`);

/** What the room does with one open item: keep a take, change it to something
 * written out, leave it unresolved, or put a decided one back. */
export const decide = (
  itemId: number,
  choice: Decision,
  value: Record<string, unknown> | null = null,
) => ask<BallotItem>("PATCH", `/items/${itemId}`, { choice, value });

/** Ratifying, which is refused while any open item has no choice. */
export const ratify = (cutId: number) =>
  ask<Cut>("PATCH", `/cuts/${cutId}`, { ratified_at: true });

/** What the meeting produced, readable by everyone who took part. */
export const result = (cutId: number) => ask<Result>("GET", `/result?cut_id=${cutId}`);

export const agenda = () => ask<NextMeeting>("GET", "/agenda");

export const rules = () => ask<Rule[]>("GET", "/rules");

/** Flagging a guideline for the next meeting, and taking the flag off again.
 * Patrick alone may do either (R-0276, R-0346). */
export const flagRule = (id: number, on: boolean) =>
  ask<Rule>("PATCH", `/rules/${id}`, { flag: on });

/** One turn's replies to vote on in the chat (R-0636). */
export const shadows = (turnId: string) =>
  ask<Shadows>("GET", `/picks?turn=${encodeURIComponent(turnId)}`);

export const cast = (id: number, body: Cast) => ask<Picked>("PUT", `/picks/${id}`, body);
