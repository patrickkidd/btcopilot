import { Drawer } from "./drawer";
import { untold } from "./snapshots";
import * as api from "./api";
import { conceptLinks, conceptsOf } from "./concepts";
import { el, esc, slideOver, type Title } from "./dom";
import { dragScroll } from "./drag";
import { Picture, Target, type Tap } from "./picture";
import { Menu, Tab } from "./menu";
import { toast } from "./toast";
import { onReturn } from "./keyboard";
import { Typing } from "./typing";
import { listButton, PLAY_MARK, tok } from "./tokens";
import { did, html } from "./tools";
import { reply, waiting } from "./chat";
import { asWritten, drawn, tokenize } from "./chips";
import { WIDE } from "./pro";
import { fold } from "./viewport";
import { fullName, when } from "./rows";
import type { Reports } from "./report";
import { nameLabel } from "./spoken";
import {
  emptyTimeline,
  Role,
  ItemKind,
  Touch,
  type CodingThread,
  type CodingTurn,
  type ScribeLine,
  type Scribed,
  type Timeline,
  type TimelineEvent,
} from "./types";

/** The coding screen: one conversation, read-only, up to the cut Patrick put
 * on the agenda. You tap a line, say in your own words what it tells you
 * happened, and the scribe writes it into your own record of that family.
 *
 * Nobody else's coding is ever on this screen, and nothing here submits the
 * task: Done lives in the title row, where it cannot read as "add" (R-0271).
 */

export interface CodingHandlers {
  /** Done: the coding is submitted and the next single task card takes its
   * place. */
  onDone(): void;
  /** The (i) in the title row: the guidelines. */
  onGuidelines(): void;
  /** What the screen is called, which the title row shows. */
  onTitle(title: string | Title): void;
  /** The scribe offered to send the coder's words, as the coach does in the
   * chat; the coding is the sitting (R-0946). */
  onReport: Reports["offer"];
}

/** The list button on the coding screen's own picture. */
const LIST_ID = "coding-list";

/** Under the first line a coder ever taps, once per person. */
const LINE_HINT = "Type what this line tells you happened, then send.";

const PLACEHOLDER = {
  none: "tap a line, then say what happened",
  picked: "say what this line tells you happened",
};

/** The concept page of each code the scribe wrote, under what it wrote, so
 * the coder reads a code's page with one tap (R-0541). */
export function writtenConcepts(
  ids: number[],
  events: TimelineEvent[],
): string {
  return conceptLinks(
    conceptsOf(events.filter((event) => ids.includes(event.id))),
  );
}

/** What a coder reads when the scribe call did not succeed, whatever the
 * server said: one muted row, never its words (R-0869, R-0883). */
export const NOT_SAVED = "not saved, try again";

/** A row for something that is not in the diagram, muted. */
const unsaved = (words: string) => `<div class="did no">${esc(words)}</div>`;

/** What a refused row says after what it tried to enter (R-0883). */
const REFUSED = "Not saved";

/** One row, verb first, read the way the chat reads a tool call (R-0883). */
const row = (line: ScribeLine, refusal: string | null = null) =>
  `<div class="did${refusal ? " no" : ""}">${html(did(line.verb, [{ name: line.text }], refusal))}</div>`;

/** The call to action over the people the scribe could mean: their shared
 * first name when they have one (R-0883). */
function asked(choices: Scribed["choices"]): string {
  const first = choices.map((one) => one.name.split(" ")[0]);
  return first.every((name) => name === first[0])
    ? `Which ${first[0]} do you mean?`
    : "Who is this about?";
}

/** What the scribe did, as rows the way the chat shows tool calls: one per
 * entry that went in, one muted per entry the diagram refused, or one button
 * per person when it cannot tell who is meant; then its own words, when it
 * said any, as the row its question to pick a person is (R-0883). */
export function scribedRows(written: Scribed): string {
  const rows = written.choices.length
    ? [
        `<div class="did ask">${esc(asked(written.choices))}</div>`,
        ...written.choices.map(
          (one) =>
            `<button class="did pick" type="button" data-person="${one.id}">${esc(one.name)}</button>`,
        ),
      ]
    : [
        ...written.lines.map((line) => row(line)),
        ...written.refused.map((line) => row(line, REFUSED)),
      ];
  if (written.reply) rows.push(`<div class="did ask">${esc(written.reply)}</div>`);
  return rows.join("") || unsaved("nothing saved");
}

/** What the coding copy started with that the coder did not code: the
 * subject's name and birth, copied from their own diagram. The subject is the
 * primary person, or the one person a copy nobody has written into holds. */
export function given(timeline: Timeline, said: boolean): string {
  const { people } = timeline;
  const subject =
    people.find((one) => one.primary) ??
    (people.length === 1 && !said ? people[0] : undefined);
  if (!subject) return "";
  const birth = timeline.events.find((one) => one.id === subject.birth_event);
  const born = birth?.dateTime
    ? `, born ${when(birth.dateTime, birth.datePrecision)}`
    : "";
  return `Given: ${fullName(subject)}${born}`;
}

/** A line of the conversation, drawn as the chat draws it: the coach's markup
 * is its chips and its closing question, never brackets; nothing in it can be
 * answered from here, and the coder's own copy has nothing for a chip to name. */
export const line = (turn: Pick<CodingTurn, "client" | "text"> & Partial<Pick<CodingTurn, "recorded">>): string =>
  // a recording's words are what was said aloud, never the coach's markup (R-1018)
  turn.recorded
    ? esc(turn.text)
    : turn.client
      ? drawn(tokenize(turn.text), asWritten)
      : reply(tokenize(turn.text), null, asWritten, asWritten);

/** Where the thread opens when it is not opened at one line. */
export enum Resume {
  Top = "top",
  End = "end",
}

/** The coder picks up where they left off: the line after the last one they
 * coded sits at the top of the thread. Nothing coded yet opens where coding
 * starts, under the last ratified cut or at the top; everything coded opens
 * on the last line. */
export function resumeAt(thread: CodingThread): number | Resume {
  const { turns } = thread;
  const last = turns.map((turn) => turn.said.length > 0).lastIndexOf(true);
  if (last === -1)
    return thread.agreed
      ? (turns.find((turn) => !turn.above)?.id ?? Resume.End)
      : Resume.Top;
  return turns[last + 1]?.id ?? Resume.End;
}

/** Which record events a piece of the thread wrote, for the concept pages
 * hung under it once the record is read. */
function wrote(node: HTMLElement, ids: number[]): HTMLElement {
  if (ids.length) node.dataset.events = ids.join(",");
  return node;
}

export class Coding {
  private thread: CodingThread | null = null;
  private timeline: Timeline = emptyTimeline();
  private picked: number | null = null;
  private drawer: Menu | null = null;
  private sending = false;
  private hint = false;
  private picture: Picture;
  private pbp: Drawer;
  /** Wide enough for the drawer to stand beside the thread; narrower and it
   * comes up over it instead (R-0345). */
  private wide = window.matchMedia(WIDE);
  private scrim = el("div", "fs-scrim");
  private sheet = el("div", "fs-sheet cf-sheet");
  private typing: Typing;

  constructor(
    private list: HTMLElement,
    private composer: HTMLElement,
    private caption: HTMLElement,
    private send: HTMLElement,
    private rows: HTMLElement,
    private panel: HTMLElement,
    private search: HTMLInputElement,
    private tabs: HTMLElement,
    view: HTMLElement,
    private overlay: HTMLElement,
    private handlers: CodingHandlers,
  ) {
    this.picture = new Picture(view, {
      onTap: (tap: Tap) => this.onPicture(tap),
    });
    // The play-by-play drawer over this screen, told by nobody: a coding has no
    // coach turn (R-0570). Its path goes back to the picture the way the
    // chat's does.
    const drawer = el("div");
    view.closest<HTMLElement>(".screen")!.append(drawer);
    this.pbp = new Drawer(
      drawer,
      (step, events) => {
        this.pbp.close();
        if (step) this.picture.spotlight(events);
        else this.picture.back(0);
        this.marks();
      },
      () => {
        throw new Error("a case nobody told has no question to answer");
      },
    );
    this.typing = new Typing(composer);
    this.overlay.append(this.scrim, this.sheet);
    this.scrim.hidden = true;
    this.sheet.hidden = true;
    this.wire();
    // While the phone's keyboard is up the timeline shrinks to the chat's strip,
    // as the chat's does, and the tapped line stays in view (R-0949).
    fold(
      composer,
      view.closest<HTMLElement>(".screen")!,
      () => this.list.querySelector(".bub.line.sel")?.scrollIntoView({ block: "nearest" }),
      () => Promise.resolve(),
    );
    this.wide.addEventListener("change", () =>
      this.showRows(this.wide.matches),
    );
    this.showRows(this.wide.matches);
    dragScroll(this.list);
    dragScroll(this.rows);
  }

  /** Open one coding: its conversation, and the record it is being coded
   * onto. */
  async open(codingId: number, atStatement?: number): Promise<void> {
    const [thread, prefs] = await Promise.all([
      api.codingThread(codingId),
      api.preferences(),
    ]);
    this.thread = thread;
    this.hint = prefs.line_hint;
    this.picked = null;
    // The drawer edits the record this coding is of, never the coder's own
    // family, so it is built on that record's id (R-0267).
    const coded = this.thread.diagram_id;
    this.drawer = new Menu(
      this.rows,
      () => this.reread(),
      () => coded,
    );
    this.drawer.onTab = (tab) => this.markTab(tab);
    this.handlers.onTitle({
      name: this.thread.session,
      tail: `up to ${this.thread.cut_day}`,
    });
    this.render();
    await this.refresh();
    // The ballot opens the transcript at the line an item came from, which is
    // a turn far above the cut (R-0278).
    // It is outlined the way a tapped line is, so the line the item was read
    // from is picked out of the ones around it (R-0337).
    if (atStatement !== undefined) {
      const line = this.list.querySelector(`.bub.line[data-turn="${atStatement}"]`);
      line?.classList.add("sel");
      line?.scrollIntoView({ block: "center" });
    } else this.resume(resumeAt(this.thread));
  }

  /** The record after something was written into it: the picture, the drawer
   * beside it and the row under it all read the one re-read, the way the chat
   * screen does after a coach turn. */
  private async refresh(): Promise<void> {
    this.drawer?.show(await this.reread());
    this.marks();
    this.paintConcepts();
    this.paintGiven();
  }

  /** The given facts head the thread, read off the copy as it stands. */
  private paintGiven(): void {
    this.list.querySelector(".given")?.remove();
    const said = this.list.querySelector(".bub.said") !== null;
    const words = given(this.timeline, said);
    if (words)
      this.list.prepend(el("div", "bub coach sub left given", unsaved(words)));
  }

  /** The codes are read off the record as it stands, so a line written long
   * ago shows its pages as well as one just written. */
  private paintConcepts(): void {
    for (const node of this.list.querySelectorAll<HTMLElement>(
      "[data-events]",
    )) {
      node.querySelector(".concepts")?.remove();
      const ids = node.dataset.events!.split(",").map(Number);
      node.insertAdjacentHTML(
        "beforeend",
        writtenConcepts(ids, this.timeline.events),
      );
    }
  }

  showing(): CodingThread | null {
    return this.thread;
  }

  /** A coding that has been submitted cannot be added to (R-0271), which is
   * how the ballot reads it: the conversation and what was written from it. */
  finished(): boolean {
    return this.thread?.done_at != null;
  }

  /** Done asks once, in a sheet, and says where the coding goes (R-0271). */
  confirm(): void {
    const thread = this.thread;
    if (!thread) return;
    const meeting = thread.meeting_date
      ? new Date(`${thread.meeting_date}T00:00:00`).toLocaleDateString(
          undefined,
          {
            weekday: "short",
            month: "short",
            day: "numeric",
          },
        )
      : "the next meeting";
    this.sheet.innerHTML =
      `<div class="fs-handle"><div class="fs-grab"></div></div>` +
      `<div class="cf-t">Finish coding?</div>` +
      `<p class="cf-p">Your coding of ${esc(thread.session)} up to ` +
      `${esc(thread.cut_day)} will be saved and submitted for the meeting on ` +
      `${esc(meeting)}.</p>` +
      `<p class="cf-p">You will not be able to change it after this, and you ` +
      `will see the other coders' takes only after the vote.</p>` +
      `<div class="cf-btns">` +
      `<button class="cf-go" type="button">Submit for the meeting</button>` +
      `<button class="cf-no" type="button">Keep coding</button></div>`;
    this.scrim.hidden = false;
    this.sheet.hidden = false;
    void this.sheet.offsetWidth;
    this.scrim.classList.add("in");
    this.sheet.classList.add("in");
  }

  close(): void {
    this.scrim.classList.remove("in");
    this.sheet.classList.remove("in");
    window.setTimeout(() => {
      this.scrim.hidden = true;
      this.sheet.hidden = true;
    }, 280);
  }

  private async finish(): Promise<void> {
    const thread = this.thread;
    if (!thread) return;
    await api.finishCoding(thread.coding_id);
    this.close();
    this.handlers.onDone();
  }

  private wire(): void {
    this.list.addEventListener("click", (e) => {
      const bubble = (e.target as Element).closest<HTMLElement>(".bub.line");
      if (bubble) this.pick(Number(bubble.dataset.turn));
    });
    this.send.addEventListener("click", () => void this.say());
    onReturn(this.composer, () => void this.say());
    this.scrim.addEventListener("click", () => this.close());
    this.sheet.addEventListener("click", (e) => {
      const target = e.target as Element;
      if (target.closest(".cf-go")) void this.finish();
      else if (target.closest(".cf-no")) this.close();
    });
    this.search.addEventListener("input", () =>
      this.drawer?.search(this.search.value),
    );
    this.panel
      .querySelector(".backbtn")
      ?.addEventListener("click", () => this.showRows(false));
    this.tabs.addEventListener("click", (e) => {
      const tab = (e.target as Element).closest<HTMLElement>(".tab");
      if (!tab) return;
      const which = tab.id.endsWith("people") ? Tab.People : Tab.Events;
      this.search.value = "";
      this.drawer?.search("");
      this.drawer?.open(which);
      this.markTab(which);
    });
  }

  /** The two tab buttons say which list the drawer is on, including when the
   * drawer changes it itself. */
  private markTab(which: Tab): void {
    const people = which === Tab.People;
    this.search.placeholder = people ? "Search people" : "Search events";
    for (const one of this.tabs.querySelectorAll<HTMLElement>(".tab")) {
      const on = one.id.endsWith("people") === (which === Tab.People);
      one.classList.toggle("on", on);
      one.setAttribute("aria-selected", String(on));
    }
  }

  /** A turn above the last agreed line is there to read, and tapping it says
   * so and selects nothing: coding happens inside the cut (R-0271). */
  private pick(turnId: number): void {
    const turn = this.thread?.turns.find((t) => t.id === turnId);
    if (!turn) return;
    for (const line of this.list.querySelectorAll(".abv")) line.remove();
    if (turn.above) {
      this.picked = null;
      this.paint();
      const agreed = this.thread?.agreed;
      const said = `this part was agreed on ${agreed?.ratified ?? "an earlier day"} — code below the line`;
      this.after(turnId, el("div", "abv", esc(said)), turnId);
      return;
    }
    this.picked = turnId;
    this.paint();
    if (this.hint) {
      this.hint = false;
      this.after(turnId, el("div", "abv", esc(LINE_HINT)), turnId);
      void api.setPreferences({ line_hint: false });
    }
  }

  private paint(): void {
    for (const bubble of this.list.querySelectorAll<HTMLElement>(".bub.line"))
      bubble.classList.toggle(
        "sel",
        Number(bubble.dataset.turn) === this.picked,
      );
    this.composer.dataset.ph =
      this.picked === null ? PLACEHOLDER.none : PLACEHOLDER.picked;
    this.marks();
  }

  /** The row under the picture. Nothing in a coding speaks to the coach, so
   * the chat's "ask" and "in chat" are not here: the one thing the row offers
   * is the play-by-play of an open cluster, told by nobody, on the record this
   * coding is being written onto (R-0570). With none open it asks for the
   * coder's own action, a line, whatever the copy holds. */
  private marks(): void {
    const open = this.picture.openCluster();
    if (!open) {
      this.caption.innerHTML =
        `<span class="cta">tap a line</span>` + listButton(LIST_ID);
      this.wireList();
      return;
    }
    const dated = this.picture.countDated(open.event_ids);
    this.caption.innerHTML =
      tok("coding-play", "g", PLAY_MARK, "play-by-play", dated > 0) +
      listButton(LIST_ID);
    if (dated)
      this.caption
        .querySelector("#coding-play")
        ?.addEventListener("click", () =>
          this.pbp.open(
            this.timeline,
            untold(this.timeline, open.event_ids),
            null,
          ),
        );
    this.wireList();
  }

  /** The way into the list, in the same place on the picture as the chat's
   * (R-0345): on a narrow window it brings the drawer up over the thread, and
   * where the drawer already stands beside it the search takes the cursor. */
  private wireList(): void {
    this.caption.querySelector(`#${LIST_ID}`)?.addEventListener("click", () => {
      if (this.wide.matches) this.search.focus({ preventScroll: true });
      else this.showRows(true);
    });
  }

  private showRows(up: boolean): void {
    slideOver(this.panel, up);
  }

  /** What the coder typed, sent to the scribe: their own words go into the
   * thread under the line, and what the scribe wrote goes under those. */
  private async say(): Promise<void> {
    if (!(await this.typing.free())) return;
    const thread = this.thread;
    const said = (this.composer.textContent ?? "").trim();
    if (!thread || this.sending || !said) return;
    if (this.picked === null) {
      toast("Tap a line first");
      return;
    }
    const turn = this.picked;
    // the hint under the first line tapped has been followed
    this.list.querySelector(".abv")?.remove();
    this.composer.innerHTML = "";
    this.after(turn, el("div", `bub said${this.side(turn)}`, esc(said)), turn);
    await this.scribe(turn, said, null);
  }

  /** The coder's words to the scribe, with the person they tapped when it
   * asked which; a tap on one of its buttons sends the same words again with
   * that person (R-0883). */
  private async scribe(
    turn: number,
    said: string,
    person: number | null,
  ): Promise<void> {
    const thread = this.thread;
    if (!thread) return;
    const side = this.side(turn);
    this.picture.untouch();
    this.sending = true;
    // the chat's own dots, where the rows will be, until the answer lands
    const dots = waiting(` sub${side}`);
    this.after(turn, dots, turn);
    let written;
    try {
      written = await api.scribe(thread.coding_id, turn, said, person);
    } catch {
      this.after(
        turn,
        el("div", `bub coach sub${side}`, unsaved(NOT_SAVED)),
        turn,
      );
      // A scribe that stopped part way has still written that part.
      await this.refresh();
      return;
    } finally {
      this.sending = false;
      dots.remove();
    }
    const events = written.made
      .filter((one) => one.kind === ItemKind.Event)
      .map((one) => Number(one.id));
    const rows = wrote(
      el("div", `bub coach sub${side}`, scribedRows(written)),
      events,
    );
    rows.addEventListener("click", (e) => {
      const pick = (e.target as Element).closest<HTMLElement>(".pick");
      if (!pick || this.sending) return;
      rows.remove();
      void this.scribe(turn, said, Number(pick.dataset.person));
    });
    this.after(turn, rows, turn);
    if (written.report)
      this.handlers.onReport(
        written.report.kind,
        written.report.words,
        written.turn_id,
        turn,
        thread.coding_id,
        {
          address: `/app/coding/${thread.coding_id}`,
          diagram_id: thread.diagram_id,
        },
      );
    if (written.made.length) {
      await this.refresh();
      // what the scribe writes, it adds
      this.picture.light(
        written.made.map((one) => ({ ...one, touch: Touch.Add })),
      );
    }
  }

  /** The record this coding is being written onto, which the picture and the
   * drawer both read. */
  private async reread(): Promise<Timeline> {
    if (!this.thread) return this.timeline;
    this.timeline = await api.timeline(this.thread.diagram_id);
    this.picture.setData(this.timeline);
    return this.timeline;
  }

  /** The picture on this screen is the record being coded: a tap opens one
   * cluster, and a tap on the ground beside it puts it down. */
  private onPicture(tap: Tap): void {
    if (tap.target === Target.Ground) this.picture.dismiss();
    else if (tap.target === Target.Cluster) {
      const cluster = this.picture.clusterAt(tap.index);
      if (cluster) this.picture.spotlight(cluster.event_ids);
    }
    this.marks();
  }

  private render(): void {
    const thread = this.thread;
    if (!thread) return;
    this.list.innerHTML = "";
    let hairline = thread.agreed === null;
    for (const turn of thread.turns) {
      if (!hairline && !turn.above) {
        hairline = true;
        this.list.append(this.cutline(thread, false));
      }
      this.list.append(this.bubble(turn));
      for (const said of turn.said) {
        this.list.append(
          this.tagged(
            el("div", `bub said${this.side(turn.id)}`, esc(said.text)),
            turn.id,
          ),
        );
        // One statement's rows share one bubble, as they did when it was
        // sent; refused rows are not kept, so only what went in comes back,
        // with what the scribe said back.
        const rows = scribedRows({
          lines: said.lines,
          refused: [],
          choices: [],
          made: [],
          turn_id: "",
          reply: said.reply,
          report: null,
        });
        this.list.append(
          this.tagged(
            wrote(
              el("div", `bub coach sub${this.side(turn.id)}`, rows),
              said.event_ids,
            ),
            turn.id,
          ),
        );
      }
    }
    this.list.append(this.cutline(thread, true));
    this.paint();
  }

  /** The web font lands after the bubbles are measured and every one of them
   * grows, so the place is held in view until the page has settled. */
  private resume(at: number | Resume): void {
    const place = () => {
      if (at === Resume.Top) this.list.scrollTop = 0;
      else if (at === Resume.End) this.list.scrollTop = this.list.scrollHeight;
      else {
        const line = this.list.querySelector(`[data-turn="${at}"]`)!;
        this.list.scrollTop +=
          line.getBoundingClientRect().top - this.list.getBoundingClientRect().top;
      }
    };
    place();
    requestAnimationFrame(place);
    void document.fonts?.ready.then(place);
  }

  /** A line, and over a recording's line its speaker's name (R-1018). */
  private bubble(turn: CodingTurn): HTMLElement {
    const side = turn.client ? Role.User : Role.Coach;
    if (turn.recorded) this.list.insertAdjacentHTML("beforeend", nameLabel(turn.who, side, ` data-turn="${turn.id}"`));
    return this.tagged(el("div", `bub line ${side}`, line(turn)), turn.id);
  }

  /** What hangs under a turn hangs on that turn's side of the thread. */
  private side(turnId: number): string {
    return this.thread?.turns.find((t) => t.id === turnId)?.client
      ? ""
      : " left";
  }

  private tagged(node: HTMLElement, turnId: number): HTMLElement {
    node.dataset.turn = String(turnId);
    return node;
  }

  /** The two lines across the thread: the last ratified cut as a faint
   * hairline, and this cut, dashed amber, with nothing shown after it. */
  private cutline(thread: CodingThread, now: boolean): HTMLElement {
    const label = now
      ? `cut here · ${thread.cut_day}`
      : `last cut · ratified ${thread.agreed?.ratified}`;
    return el(
      "div",
      `cutline${now ? " now" : ""}`,
      `<div class="ln"></div><span class="lb">${esc(label)}</span><div class="ln"></div>`,
    );
  }

  /** Put something in the thread under the turn it belongs to, after anything
   * already written from that turn. */
  private after(turnId: number, node: HTMLElement, tag: number): void {
    this.tagged(node, tag);
    const mine = [
      ...this.list.querySelectorAll<HTMLElement>(`[data-turn="${turnId}"]`),
    ];
    const last = mine[mine.length - 1];
    if (last) last.after(node);
    else this.list.append(node);
    // The new line belongs under the turn the coder tapped, which may be far
    // above the cut: bring it into view there, never jump to the end.
    node.scrollIntoView({ block: "nearest" });
  }
}
