import * as api from "./api";
import { Feature, tap } from "./track";
import { esc } from "./dom";
import { toast } from "./toast";
import { Sheet } from "./sheet";
import { dayText } from "./when";
import { spanWords } from "./cut";
import {
  BallotState,
  CoderState,
  type NextMeeting,
  type CoderLine,
  type Cut,
  type Rule,
  TaskKind,
} from "./types";
import { taskButton } from "./task";

/** The agenda: the whole of Patrick's administration (R-0259, R-0267).
 *
 * What is on the agenda, by the day of its meeting: one day is one meeting,
 * with its date once, its cuts under it and one way to run it. Then each
 * coder's state with a count of who is closed out, one control that nudges
 * the ones who are not done, and the one button that opens the vote — nothing
 * else opens it (R-0273). Under it the next meeting's agenda fills itself
 * from the flagged rules (R-0276, R-0308). An event the room left unresolved
 * stays unresolved and is never brought back to a later meeting (R-0312).
 *
 * A cut is selected in the chat, on the family's own diagram (R-0629). One
 * more page hangs off it: the page of one meeting, each cut on it with who
 * has submitted a coding of it and who has not.
 */

export interface AgendaHandlers {
  /** Select a new cut: the Diagrams page, to open someone's diagram on. */
  onAdd(): void;
  /** One cut on the agenda opened in its family's thread, to move its lines. */
  onOpen(cut: Cut): void;
  /** The page of one meeting is drawn, under this title. */
  onMeeting(title: string): void;
  /** The room on one cut of the meeting: decide the open items and ratify
   * (R-0250). */
  onRatify(cutId: number): void;
  /** What the meeting produced on a cut the room has ratified (R-0275). */
  onResult(cutId: number): void;
  /** The ballot, which Patrick checks and votes on before he opens the vote
   * (R-0980). */
  onBallot(cutId: number): void;
}

/** How often the agenda reads again while a ballot is building or the vote
 * opening. */
const BUILDING_MS = 5000;

/** What a cut's row says of its ballot, by where the pairings stand (R-0961). */
/** Patrick reaches the ballot from its row while it is built, before the
 * vote opens and while it is open, so he can close it again (R-0980, R-0987). */

const BALLOT_WORDS: Record<BallotState, string> = {
  [BallotState.None]: "",
  [BallotState.Building]: "building the ballot",
  [BallotState.Built]: "the ballot is built",
  [BallotState.Failed]: "the ballot did not build",
  [BallotState.Opening]: "opening the vote",
  [BallotState.Open]: "",
};

/** A model call runs in the background on the cut (R-0992). */
const WORKING = [BallotState.Building, BallotState.Opening];

const NOT_OPENED = "The vote did not open.";

const CROSS = "&#10005;";
/** A coder who has submitted a coding of a cut, whether or not they voted. */
const SUBMITTED = [CoderState.Done, CoderState.Voted];

/** A cut as it stood when the server refused something of it, and why. */
interface Refused {
  cut: Cut;
  said: string;
}

export class Agenda {
  private cuts: Cut[] = [];
  private ratified: Cut[] = [];
  private coders: CoderLine[] = [];
  private next: NextMeeting | null = null;
  /** What each cut's row says it spans, by cut. */
  private spans = new Map<number, string>();
  /** The day of the meeting whose page was last drawn. */
  meeting: string | null = null;
  /** The question before a cut comes off the agenda (R-0631). */
  private ask: Sheet;
  /** The cut the question is about while it is up. */
  private asking: number | null = null;
  private again = 0;
  /** The last build or opening the server refused, said over the coders'
   * button while its cut's ballot stands as it did. */
  private refused: Refused | null = null;

  constructor(
    private body: HTMLElement,
    private room: HTMLElement,
    private handlers: AgendaHandlers,
    host: HTMLElement,
  ) {
    this.ask = new Sheet(host, "ag");
    this.ask.panel.addEventListener("click", (e) => {
      const act = (e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
      if (act) void this.answer(act === "off");
    });
    this.ask.panel.addEventListener("keydown", (e) => {
      if (e.key === "Escape") void this.answer(false);
    });
    host.addEventListener("click", (e) => {
      if ((e.target as Element).matches(".fs-scrim.ag")) void this.answer(false);
    });
    for (const one of [body, room])
      one.addEventListener("click", (e) => void this.onClick(e));
    this.body.addEventListener("change", (e) => void this.onDate(e));
  }

  async load(refused: Refused | null = null): Promise<void> {
    this.refused = refused;
    // read before the agenda is, which takes seconds
    if (refused) this.render();
    const [cuts, coders, next, every] = await Promise.all([
      api.onAgenda(),
      api.coders(),
      api.agenda(),
      api.allCuts(),
    ]);
    this.cuts = cuts;
    const was = this.refused?.cut;
    const now = cuts.find((cut) => cut.id === was?.id);
    if (now?.ballot !== was?.ballot || now?.vote_open_failed !== was?.vote_open_failed) this.refused = null;
    this.coders = coders;
    this.next = next;
    this.ratified = every.filter((cut) => cut.ratified_at !== null);
    const spans = await Promise.all(cuts.map((cut) => this.span(cut)));
    this.spans = new Map(cuts.map((cut, at) => [cut.id, spans[at]]));
    this.render();
    // the pairing call and the opening run in the background; the page follows
    // them until done
    window.clearTimeout(this.again);
    if (cuts.some((cut) => WORKING.includes(cut.ballot)))
      this.again = window.setTimeout(() => void this.load(this.refused), BUILDING_MS);
  }

  /** The days from the sitting of a cut's first line to the sitting of its
   * last, and how many sittings that is. */
  private async span(cut: Cut): Promise<string> {
    const read = await api.sessionTurns(cut.sitting_id);
    const sittingOf = (id: number) => read.turns.find((turn) => turn.id === id)!.sitting_id;
    const ids = read.sittings.map((one) => one.id);
    const from = ids.indexOf(sittingOf(cut.start_statement_id));
    const to = ids.indexOf(sittingOf(cut.end_statement_id));
    const at = (index: number) => new Date(read.sittings[index].started);
    return spanWords(at(from), at(to), to - from + 1, true);
  }

  /** The cuts on the agenda by the day of their meeting, soonest first and
   * those with no day yet last: one day is one meeting. */
  private meetings(): [string | null, Cut[]][] {
    const days = [...new Set(this.cuts.map((cut) => cut.meeting_date))].sort((a, b) =>
      a === null ? 1 : b === null ? -1 : a.localeCompare(b),
    );
    return days.map((day) => [day, this.cuts.filter((cut) => cut.meeting_date === day)]);
  }

  /** The day a cut newly put on the agenda joins: the next meeting's, or none
   * while no meeting has a day. */
  nextDate(): string | null {
    return this.meetings().find(([day]) => day !== null)?.[0] ?? null;
  }

  private waiting(): CoderLine[] {
    return this.coders.filter(
      (one) =>
        one.state === CoderState.NotStarted || one.state === CoderState.Coding,
    );
  }

  /** A new day for one meeting moves every cut of it. */
  private async onDate(e: Event): Promise<void> {
    const field = (e.target as Element).closest<HTMLInputElement>(".tb-date");
    if (!field?.value) return;
    const was = field.dataset.was || null;
    const refused = await this.refusal(async () => {
      for (const cut of this.cuts.filter((one) => one.meeting_date === was))
        await api.setMeetingDate(cut.id, field.value);
    }, "The meeting date did not change");
    if (refused) toast(refused, true);
    await this.load();
  }

  private async onClick(e: Event): Promise<void> {
    const target = e.target as Element;
    const off = target.closest<HTMLElement>(".pl-btn");
    if (off) {
      this.confirm(Number(off.dataset.cut));
      return;
    }
    const row = target.closest<HTMLElement>(".tb-cut");
    if (row) {
      tap(Feature.AgendaOpenItem);
      this.handlers.onOpen(this.cuts.find((cut) => cut.id === Number(row.dataset.cut))!);
      return;
    }
    if (target.closest(".tb-add")) {
      tap(Feature.AgendaAdd);
      this.handlers.onAdd();
      return;
    }
    if (target.closest(".tb-nudge")) {
      tap(Feature.AgendaNudge);
      await this.nudge();
      return;
    }
    const pairs = target.closest<HTMLElement>(".tb-pairs, .addbtn");
    if (pairs) {
      this.handlers.onBallot(Number(pairs.dataset.cut));
      return;
    }
    if (target.closest(".tb-build")) {
      tap(Feature.AgendaBuildBallot);
      await this.build();
      return;
    }
    if (target.closest(".tb-vote")) {
      tap(Feature.AgendaOpenVote);
      await this.openVote();
      return;
    }
    const result = target.closest<HTMLElement>(".tb-result");
    if (result) {
      tap(Feature.AgendaResult);
      this.handlers.onResult(Number(result.dataset.cut));
      return;
    }
    const meet = target.closest<HTMLElement>(".tb-meet");
    if (meet) {
      tap(Feature.MeetingStart);
      this.handlers.onMeeting(await this.meet(meet.dataset.day || null));
      return;
    }
    const run = target.closest<HTMLElement>(".tb-run");
    if (run) {
      this.handlers.onRatify(Number(run.dataset.cut));
      return;
    }
    const close = target.closest<HTMLElement>(".agx");
    if (close) {
      const refused = await this.refusal(
        () => api.flagRule(Number(close.dataset.rule), false),
        "That did not come off the agenda",
      );
      if (refused) toast(refused, true);
      else await this.load();
    }
  }

  private confirm(cutId: number): void {
    const cut = this.cuts.find((one) => one.id === cutId)!;
    this.asking = cutId;
    this.ask.show(
      `<div class="cf-t">Take this cut off the agenda?</div>` +
        `<p class="cf-p">${esc(cut.owner)}, ${esc(this.spans.get(cutId) ?? "")}</p>` +
        `<div class="cf-btns">` +
        `<button class="cf-go" type="button" data-act="off">Take it off</button>` +
        `<button class="cf-no" type="button" data-act="keep">Keep it</button>` +
        `</div>`,
    );
  }

  private async answer(off: boolean): Promise<void> {
    const cutId = this.asking;
    if (cutId === null) return;
    this.asking = null;
    this.ask.lower();
    if (off) {
      tap(Feature.AgendaTakeOff);
      await this.take(cutId);
    }
    const cross = this.body.querySelector<HTMLElement>(`.pl-btn[data-cut="${cutId}"]`);
    (cross ?? this.body).focus({ preventScroll: true });
  }

  /** Taking a conversation off the agenda is one tap, and only before anyone
   * has started coding it. */
  private async take(cutId: number): Promise<void> {
    try {
      await api.offAgenda(cutId);
    } catch (error) {
      toast(
        error instanceof api.Failed && error.status === 400
          ? "Someone has already started coding that one"
          : "That did not come off the agenda",
      );
      return;
    }
    await this.load();
  }

  private async nudge(): Promise<void> {
    const refused = await this.refusal(async () => {
      const { nudged } = await api.nudge();
      toast(nudged.length ? `Nudged ${nudged.length}` : "Nobody is waiting to be nudged");
    }, "Nobody was nudged");
    if (refused) toast(refused, true);
    else await this.load();
  }

  /** Why the server refused what was asked of it, or nothing when it went
   * through. */
  private async refusal(ask: () => Promise<unknown>, words: string): Promise<string> {
    try {
      await ask();
      return "";
    } catch (error) {
      return api.refusedWith(error, words);
    }
  }

  /** Opening is two steps: the pairings are built by a model call and checked
   * on the ballot, then the vote opens on them (R-0963, R-0980). */
  private async build(): Promise<void> {
    await this.load(await this.each(this.toBuild(), api.buildPairings, "The ballot did not build."));
  }

  /** Asks the same of each cut in turn, up to the first the server refuses. */
  private async each(cuts: Cut[], ask: (cutId: number) => Promise<unknown>, words: string): Promise<Refused | null> {
    for (const cut of cuts) {
      const said = await this.refusal(() => ask(cut.id), words);
      if (said) return { cut, said };
    }
    return null;
  }

  private toBuild(): Cut[] {
    return this.cuts.filter(
      (cut) => cut.ballot === BallotState.None || cut.ballot === BallotState.Failed,
    );
  }

  private async openVote(): Promise<void> {
    const built = this.cuts.filter((cut) => cut.ballot === BallotState.Built);
    await this.load(await this.each(built, api.openVote, NOT_OPENED));
  }

  /** The one button under the coders: build the ballots, then once every one
   * is built, open the vote; while one builds or the vote opens, neither, the
   * line saying so as the cut's row does; a failed opening says so over the
   * button (R-0992, R-0994, R-0998). */
  private step(): string {
    if (this.cuts.every((cut) => cut.ballot === BallotState.Open))
      return `<div class="plnote">The vote is open.</div>`;
    if (this.toBuild().length)
      return `<button class="nudge tb-build" type="button">build the ballot</button>`;
    if (this.cuts.some((cut) => cut.ballot === BallotState.Building))
      return `<div class="plnote dots3">building the ballot</div>`;
    if (this.cuts.some((cut) => cut.ballot === BallotState.Opening))
      return `<div class="plnote dots3">opening the vote</div>`;
    return (
      (!this.refused && this.cuts.some((cut) => cut.vote_open_failed)
        ? `<div class="plnote">${NOT_OPENED}</div>`
        : "") + `<button class="nudge tb-vote" type="button">open the vote</button>`
    );
  }

  private render(): void {
    const closed = this.coders.filter((one) => one.closed_out).length;
    const behind = this.waiting().length;
    // The button stands while anything on the agenda still needs the vote
    // opening on it; once every one of them is open it becomes a plain line.
    this.body.innerHTML =
      (this.cuts.length
        ? this.meetings()
            .map(([day, cuts]) => this.meetingRows(day, cuts))
            .join("")
        : `<div class="sn-hd">On the agenda</div>` +
          `<div class="none">Nothing is on the agenda yet.</div>`) +
      `<button class="nudge tb-add" type="button">Select a cut for the agenda</button>` +
      this.results() +
      `<div class="sn-hd">Coders</div>` +
      this.coders.map((one) => this.coderRow(one)).join("") +
      `<div class="plnote">closed out: ${closed} of ${this.coders.length}` +
      this.nudged() +
      `</div>` +
      (behind
        ? `<button class="nudge tb-nudge" type="button">nudge the ${behind} ` +
          `who ${behind === 1 ? "is" : "are"} not done</button>`
        : "") +
      (this.refused ? `<div class="plnote">${esc(this.refused.said)}</div>` : "") +
      (this.cuts.length ? this.step() : "") +
      this.agendaBox();
  }

  /** One meeting: its day as a field above the list, the cuts alone in the list, and once the vote is open
   * on them, the one way to run it (R-0250, R-0273). */
  private meetingRows(day: string | null, cuts: Cut[]): string {
    const open = cuts.some((cut) => cut.vote_opened_at !== null);
    return (
      this.dateRow(day) +
      `<div class="sn-hd">On the agenda</div>` +
      cuts.map((cut) => this.cutRow(cut)).join("") +
      (open
        ? `<button class="nudge go tb-meet" type="button" data-day="${esc(day ?? "")}">` +
          `run the meeting</button>`
        : "")
    );
  }

  /** A conversation the room has ratified keeps one way in to what the meeting
   * produced, so the result stays reachable after the cut leaves the agenda
   * (R-0275). */
  private results(): string {
    if (!this.ratified.length) return "";
    return (
      `<div class="sn-hd">Ratified</div>` +
      this.ratified
        .map(
          (cut) =>
            `<div class="sn-row"><div class="sn-m">` +
            `<div class="sn-t">${esc(cut.session)}</div>` +
            // Two cuts of one conversation read alike unless the line says
            // where each one stops and when the room ratified it.
            `<div class="sn-s">up to ${esc(cut.cut_day ?? "")} · ratified ` +
            `${cut.ratified_at ? dayText(cut.ratified_at) : ""}</div></div></div>` +
            `<button class="nudge go tb-result" type="button" data-cut="${cut.id}">` +
            `see the result</button>`,
        )
        .join("")
    );
  }

  /** The page of one meeting: each cut on it with who has submitted a coding
   * of it and who has not. A cut somebody has submitted, with the vote open
   * on it, is the way into the room on it; what nobody has submitted says so
   * rather than opening onto nothing. Answers the page's title. */
  async meet(day: string | null): Promise<string> {
    this.meeting = day;
    const cuts = this.cuts.filter((cut) => cut.meeting_date === day);
    const coders = await Promise.all(cuts.map((cut) => api.coders(cut.id)));
    this.room.innerHTML = cuts.map((cut, at) => this.meetRow(cut, coders[at])).join("");
    return day ? `Meeting · ${this.dayWords(day)}` : "Meeting";
  }

  private meetRow(cut: Cut, coders: CoderLine[]): string {
    const done = coders.filter((one) => SUBMITTED.includes(one.state));
    const missing = coders.filter((one) => !SUBMITTED.includes(one.state));
    const names = (some: CoderLine[]) => some.map((one) => esc(one.name)).join(", ");
    const opens = done.length > 0 && cut.vote_opened_at !== null;
    return (
      `<div class="sn-grp">` +
      `<div class="sn-row${opens ? " push tb-run" : ""}" data-cut="${cut.id}">` +
      this.cutLines(cut) +
      (done.length ? `<div class="sn-s">Submitted: ${names(done)}</div>` : "") +
      (done.length && missing.length
        ? `<div class="sn-s">Not submitted: ${names(missing)}</div>`
        : "") +
      `</div>${opens ? `<span class="sn-chev">&rsaquo;</span>` : ""}</div></div>` +
      (done.length ? "" : `<div class="sn-hint">No coder has submitted yet</div>`)
    );
  }

  private nudged(): string {
    const when = this.cuts.map((cut) => cut.nudged_at).filter(Boolean)[0];
    if (!when) return "";
    const day = new Date(when as string).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
    return ` · nudged ${day}`;
  }

  /** A meeting's day in words. */
  private dayWords(day: string): string {
    return new Date(`${day}T00:00:00`).toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  }

  /** Tapping the date row opens the phone's own date picker. */
  private dateRow(day: string | null): string {
    return (
      `<label class="sn-row push tb-when"><div class="sn-m">` +
      `<div class="sn-t">Meeting date</div>` +
      `<div class="sn-s">${esc(day ? this.dayWords(day) : "not set")}</div>` +
      `</div><span class="sn-chev">&rsaquo;</span>` +
      `<input class="tb-date" type="date" value="${esc(day ?? "")}"` +
      ` data-was="${esc(day ?? "")}" aria-label="Meeting date"></label>`
    );
  }

  private cutRow(cut: Cut): string {
    const off = cut.started
      ? ""
      : `<button class="pl-btn" type="button" data-cut="${cut.id}" ` +
        `aria-label="take off the agenda">${CROSS}</button>`;
    const said = BALLOT_WORDS[cut.ballot];
    return (
      `<div class="sn-row push tb-cut" data-cut="${cut.id}">` +
      this.cutLines(cut) +
      (said
        ? `<div class="sn-s${WORKING.includes(cut.ballot) ? " dots3" : ""}">${said}</div>`
        : "") +
      `</div>${off}</div>` +
      this.wayIn(cut)
    );
  }

  /** Once the vote is open, the coding task's own vote button (R-0999). */
  private wayIn(cut: Cut): string {
    if (cut.ratified_at !== null) return "";
    if (cut.ballot === BallotState.Open) return taskButton(TaskKind.Vote, cut.id, true);
    if (cut.ballot === BallotState.Built)
      return (
        `<button class="nudge go tb-pairs" type="button" data-cut="${cut.id}">` +
        `review the ballot</button>`
      );
    return "";
  }

  /** Whose the cut is, the days it spans and how many sittings, in a row's
   * words left open for more lines under them. */
  private cutLines(cut: Cut): string {
    return (
      `<div class="sn-m"><div class="sn-t">${esc(cut.owner)}</div>` +
      `<div class="sn-s">${esc(this.spans.get(cut.id) ?? "")}</div>`
    );
  }

  private coderRow(one: CoderLine): string {
    return (
      `<div class="srow"><span class="s1">${esc(one.name)}</span>` +
      `<span class="s2">${esc(one.state)}</span></div>`
    );
  }

  private agendaBox(): string {
    const lines = this.agendaLines();
    if (!lines.length) return "";
    return (
      `<div class="agbox"><div class="aghd">Next meeting's agenda · ` +
      `${lines.length}</div>` +
      lines
        .map(
          (line) =>
            `<div class="agrow"><span class="agt">${esc(line.text)}</span>` +
            (line.rule_id === null
              ? ""
              : `<span class="agx" data-rule="${line.rule_id}">close</span>`) +
            `</div>`,
        )
        .join("") +
      `</div>`
    );
  }

  /** What put itself on the agenda, in the words of the thing it came from. */
  private agendaLines(): { text: string; rule_id: number | null }[] {
    const found = this.next;
    if (!found) return [];
    return found.flagged_rules.map((rule: Rule) => ({
      text: `flagged rule: ${rule.text}`,
      rule_id: rule.id,
    }));
  }
}
