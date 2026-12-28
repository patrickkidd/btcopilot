import * as api from "./api";
import { Feature, tap } from "./track";
import {
  AGREED,
  CHECK,
  counts,
  walkOrder,
  ItemList,
  figure,
  rowOf,
  toPairing,
  whoOf,
  eventsOf,
  group,
  names,
  quote,
  when,
  type Who,
} from "./ballot";
import { conceptLinks, conceptsOf } from "./concepts";
import { closeX, esc, el, type Title } from "./dom";
import {
  openBondEditor,
  openEditor,
  openPersonEditor,
  type Family,
} from "./editor";
import {
  drawVersion,
  isStructure,
  structureName,
} from "./structure";
import { toast } from "./toast";
import {
  ItemStatus,
  Decision,
  VoteChoice,
  ItemKind,
  type BallotItem,
  type CastVote,
  type CodingRecord,
  type Cut,
  type PairBond,
  type Person,
  type Tally,
  type Opinion,
  type TimelineEvent,
} from "./types";

/** The meeting: closing what the vote could not, and ratifying the record.
 *
 * The items the ballot left open are here with the names and the counts shown
 * for the first time (R-0250, R-0252, R-0274), read either most split first or
 * in the order the events happened (R-0316). The ones the vote decided are in
 * the list too and open the same card on a tap (R-0317). Every open item must
 * be given a choice — keep one of the versions, change it, or mark it
 * unresolved — and the ratify button stays dead until each one has, saying how
 * many still need one (R-0257).
 */

export interface MeetingHandlers {
  onTitle(title: string | Title): void;
  /** Ratified: on to what the meeting produced. */
  onRatified(cutId: number): void;
}

/** Which choice a row is showing as taken, worked out from what the item is
 * now rather than kept on the side. */
export function choiceOf(item: Pick<BallotItem, "status">): Decision | null {
  if (item.status === ItemStatus.Unresolved) return Decision.Unresolved;
  if (item.status === ItemStatus.Decided) return Decision.Keep;
  return null;
}

/** One side of an item as the room hears it: the reading, who is behind it and
 * how many that is. */
export interface Side {
  label: string;
  names: string[];
  votes: CastVote[];
  /** The coding a tap keeps, the one whose wording leads the option, and every
   * entry that coder wrote for the item. */
  coding: number;
  entries: Opinion[];
  /** Every coding whose version the option stands for (R-1020). */
  codings: number[];
}

/** The option the room kept, whichever of its versions was the one stored. */
const isKept = (item: Pick<BallotItem, "kept_coding_id">, side: Side): boolean =>
  side.codings.includes(item.kept_coding_id ?? -1);

/** The seats the list keeps. A choice never moves an item: it stays where the
 * sort put it and only the sort control seats the list again (R-0341). What
 * the sort has newly brought in takes a seat at the end. */
export function seated(order: number[], sorted: BallotItem[]): number[] {
  const here = new Set(sorted.map((one) => one.id));
  const kept = order.filter((id) => here.has(id));
  const seen = new Set(kept);
  return [...kept, ...sorted.filter((one) => !seen.has(one.id)).map((one) => one.id)];
}

/** What a settled row says in its one line: the words of the version the room
 * kept, or that the room left it unresolved (R-0341). */
export function markOf(
  item: Pick<BallotItem, "status" | "kept_coding_id">,
  sides: Side[],
): string {
  if (item.status === ItemStatus.Unresolved) return "unresolved";
  if (item.status === ItemStatus.Agreed) return "agreed";
  const kept = sides.find((one) => isKept(item, one));
  return kept?.label.replaceAll("\n", " and ") ?? "agreed";
}

/** The order the list is read in: the most split first, or the day each event
 * happened (R-0316). */
enum Sort {
  Divergence = "divergence",
  Time = "time",
}

/** How long the list takes to travel to a card, and the shorter journey for a
 * reader who has asked for less movement. */
const TRAVEL_MS = 340;
const TRAVEL_MS_QUIET = 160;

/** Take the scroller to a card. The travel is written out rather than left to
 * the browser's own smooth scrolling, which iOS Safari does not honour from
 * every tap, so the room always sees where the list went (R-0341). */
function travel(scroller: HTMLElement, to: number, ms: number): void {
  const from = scroller.scrollTop;
  const far = to - from;
  if (!far) return;
  const began = performance.now();
  const step = (now: number): void => {
    const part = Math.min((now - began) / ms, 1);
    scroller.scrollTop = from + far * (1 - (1 - part) ** 3);
    if (part < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

const dots = (filled: number, empty: number): string =>
  `<i class="vt on"></i>`.repeat(Math.max(filled, 0)) +
  `<i class="vt"></i>`.repeat(Math.max(empty, 0));

/** Who is behind a choice, each named once: the ones who gave no reason in one
 * list, then a row for each who did, the name beside the words (R-1019). */
const behind = (names: string[], votes: CastVote[], silent = ""): string => {
  const said = votes.filter((vote) => vote.reason);
  const rest = names.filter((name) => !said.some((vote) => vote.name === name));
  const list = esc(rest.join(", ")) + silent;
  return (
    (list ? `<span class="swho">${list}</span>` : "") +
    said
      .map(
        (vote) =>
          `<div class="swhy"><span class="swho">${esc(vote.name)}</span>` +
          `<span>${esc(vote.reason!)}</span></div>`,
      )
      .join("")
  );
};

const votedFor = (vote: CastVote, codings: number[]): boolean =>
  vote.choice === VoteChoice.Opinion &&
  codings.includes(vote.value?.coding_id as number);

export class Meeting {
  private cut: Cut | null = null;
  private items: BallotItem[] = [];
  private tallies = new Map<number, Tally>();
  /** The family each coding was written on, which a person or a bond is drawn
   * against (R-0326). */
  private records = new Map<number, CodingRecord>();
  /** Who each coder's person is, across the whole cut (R-0968). */
  private who: Who = whoOf([]);
  private sort = Sort.Divergence;
  /** The seats the sort gave, and how many of them were disputed when it did:
   * a choice leaves both alone (R-0341). */
  private order: number[] = [];
  private settled = 0;
  /** The event the room is on: its dot is green and, when the vote agreed on
   * it, its card is the one open (R-0317, R-0320). */
  private at: number | null = null;
  private list: ItemList;
  /** One number per item for the whole meeting: the ballot's 1 to 97 in the
   * ballot's order, then the agreed; no order of the page renumbers it. */
  private numbers = new Map<number, number>();
  /** The sentence the server refused a keep with, on that item's card until
   * the next action on the card (R-0986). */
  private refused: { id: number; said: string } | null = null;
  /** The sentence the server refused the ratification with, where the ratify
   * control is, until the next action (R-0986). */
  private unratified: string | null = null;
  private scrim = el("div", "fs-scrim");
  private sheet = el("div", "fs-sheet bl-sheet");

  constructor(
    private stats: HTMLElement,
    private view: HTMLElement,
    private key: HTMLElement,
    private sorter: HTMLElement,
    private body: HTMLElement,
    private bar: HTMLElement,
    private overlay: HTMLElement,
    private handlers: MeetingHandlers,
  ) {
    this.list = new ItemList(
      this.view,
      (id) => this.go(id),
      () => undefined,
      (key, filter) => {
        if (key !== this.sort) {
          this.sort = key as Sort;
          this.order = [];
          this.render();
        }
        this.showList(filter, false);
      },
    );
    this.key.addEventListener("click", (clicked) => {
      const fig = (clicked.target as Element).closest<HTMLElement>("[data-list]");
      if (fig) this.showList(fig.dataset.list!);
    });
    this.overlay.append(this.scrim, this.sheet);
    this.scrim.hidden = true;
    this.sheet.hidden = true;
    this.scrim.addEventListener("click", () => this.close());
    this.body.addEventListener("click", (clicked) => void this.onTap(clicked));
    this.bar.addEventListener("click", (clicked) => void this.onBar(clicked));
  }

  async open(cutId: number): Promise<void> {
    // Reading the same cut again — after a choice, say — keeps the seats the
    // sort gave; another cut starts its own list (R-0341).
    if (this.cut?.id !== cutId) {
      this.order = [];
      this.numbers = new Map();
    }
    const [cut, items, tallies, records] = await Promise.all([
      api.cut(cutId),
      api.namedItems(cutId),
      api.tallies(cutId),
      api.records(cutId),
    ]);
    this.cut = cut;
    this.items = items;
    this.who = whoOf(items);
    if (!this.numbers.size) this.number(items);
    this.tallies = new Map(tallies.map((one) => [one.review_item_id, one]));
    this.records = new Map(records.map((one) => [one.coding_id, one]));
    this.render();
  }

  /** What the room has still to decide, the most split first: an item nobody
   * agreed on is read before one that only one coder read differently. */
  private open_(): BallotItem[] {
    return this.listed()
      .filter((one) => this.needsChoice(one))
      .sort((a, b) => this.split(b) - this.split(a));
  }

  /** What the meeting reads: the people, the bonds and the events of the cut
   * the room itself coded. The people and the bonds come first, because an
   * event about somebody nobody has agreed on yet cannot be settled; the wire
   * still draws the events alone (R-0326, 4d). */
  private listed(): BallotItem[] {
    const structure = this.items.filter((one) => isStructure(one.item_kind));
    return [...structure, ...eventsOf(this.items)].filter((one) =>
      this.theirs(one),
    );
  }

  /** How much of the family is on this cut, which is the line under the wire
   * because a person and a bond have no place on it (R-0326, 4d). */
  private structureCount(): string {
    const words: [ItemKind, string, string][] = [
      [ItemKind.Person, "person", "people"],
      [ItemKind.PairBond, "bond", "bonds"],
    ];
    return words
      .map(([kind, one, many]) => {
        const count = this.listed().filter((row) => row.item_kind === kind).length;
        return `${count} ${count === 1 ? one : many}`;
      })
      .join(" · ");
  }

  /** An item somebody in the room wrote. What only the coach wrote down is
   * never the room's to decide; it is read afterwards as an audit
   * (R-0254). The reading only carries the room's own opinions, so an item with
   * none is the coach's alone. */
  private theirs(item: BallotItem): boolean {
    return item.opinions.length > 0;
  }

  /** How split an item is: the more sides it has, and the smaller the biggest
   * of them, the more split the room is on it. */
  private split(item: BallotItem): number {
    const sides = this.sides(item);
    const biggest = Math.max(...sides.map((one) => one.names.length), 0);
    return sides.length * 100 - biggest;
  }

  /** A disputed item, unless every voter picked the same option on it: that
   * one is agreed until the room chooses otherwise (R-1021). */
  private needsChoice(item: BallotItem): boolean {
    return item.status === ItemStatus.Disputed && this.picked(item) === null;
  }

  private picked(item: BallotItem): number | null {
    return this.tallies.get(item.id)?.picked_coding_id ?? null;
  }

  /** The item as its row is named: by the version kept, or the one every
   * voter picked (R-0986, R-1021). */
  private namedBy(item: BallotItem): BallotItem {
    return { ...item, kept_coding_id: item.kept_coding_id ?? this.picked(item) };
  }

  /** What the vote decided, which is not read aloud but can be reopened. */
  private decided(): BallotItem[] {
    return this.listed().filter((one) => !this.needsChoice(one));
  }

  private render(): void {
    const cut = this.cut;
    if (!cut) return;
    this.handlers.onTitle("Meeting");
    const open = this.open_();
    this.stats.innerHTML = this.head(open.length);
    this.view.style.height = "0px";
    this.view.innerHTML = "";
    this.sorter.innerHTML = "";
    this.sorter.hidden = true;
    const seats = this.seats();
    const here = this.current(open);
    this.key.innerHTML =
      figure(`item ${this.numbers.get(here ?? -1) ?? ""} ▾`, "all") +
      figure(`${open.length} need a choice`, "open");
    this.body.innerHTML =
      this.sort === Sort.Time ? this.byTime(seats) : this.byDivergence(seats);
    this.bar.innerHTML = this.ratifyBar(open.length);
  }

  /** The list in the seats the sort gave it. The seats are taken once, when
   * the sort is chosen, so a choice made in the meeting leaves every item
   * where the room last read it (R-0341). */
  private seats(): BallotItem[] {
    const sorted =
      this.sort === Sort.Time
        ? this.listed()
        : [...this.open_(), ...this.decided()];
    if (!this.order.length) this.settled = this.open_().length;
    this.order = seated(this.order, sorted);
    const by = new Map(this.items.map((one) => [one.id, one]));
    return this.order.map((id) => by.get(id) as BallotItem);
  }

  /** One seat: a card while the item still needs a choice or the room has opened
   * it, otherwise the one line it collapsed to (R-0341). */
  private seat(item: BallotItem): string {
    return this.needsChoice(item)
      ? this.row(item)
      : this.agreed(item);
  }

  /** The header: the title and one line of labelled figures, which scroll away.
   * Nothing here is said again below (R-0321, R-0340). */
  private head(open: number): string {
    const cut = this.cut;
    const day = cut?.meeting_date
      ? new Date(`${cut.meeting_date}T00:00:00`).toLocaleDateString(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
        })
      : null;
    const first = (cut?.agreement ?? {}).first_pass ?? null;
    const events = eventsOf(this.items).length;
    return (
      `<div class="mtitle">Meeting${day ? ` · ${esc(day)}` : ""}` +
      `${cut?.session ? ` · ${esc(cut.session)}` : ""}</div>` +
      `<div class="mfigs"><span>${events} event${events === 1 ? "" : "s"}</span>` +
      `<span>${open} disputed</span>` +
      (first?.percent === null || first?.percent === undefined
        ? ""
        : `<span>${first.percent}% agreed before the vote</span>`) +
      // The wire is one dot per event and stays that way, so the family is a
      // count and not a colour: it reads with the other figures (R-0326, 4d).
      `<span class="mcount">${esc(this.structureCount())}</span>` +
      `</div>`
    );
  }

  /** The ballot's items 1 to N in the ballot's order, then the agreed, read
   * from what the vote left them, never from what the room has since chosen:
   * a kept or unresolved item keeps the number it had (R-0981). */
  private number(items: BallotItem[]): void {
    const written = walkOrder(items).filter((one) => one.opinions.length > 0);
    // An item ratified as the voters all picked it was on the ballot.
    const voted = (one: BallotItem) =>
      one.status !== ItemStatus.Agreed || (one.kept_coding_id ?? null) !== null;
    [...written.filter(voted), ...written.filter((one) => !voted(one))].forEach((one, at) =>
      this.numbers.set(one.id, at + 1),
    );
  }

  /** The item the room is on: the one put there, or the first still open. */
  private current(open: BallotItem[]): number | null {
    return this.at ?? open[0]?.id ?? this.order[0] ?? null;
  }

  /** "<" puts the list away when it is open, and says whether it did. */
  back(): boolean {
    if (!this.list.up) return false;
    this.list.close();
    return true;
  }

  /** The item on screen, which the page's address names. */
  onItem(): number | null {
    return this.current(this.open_());
  }

  /** Put the room on one item, as a dot did, from the list. */
  go(id: number): void {
    this.at = id;
    this.render();
    this.bring(id);
  }

  /** The numbered list in the order the page is in: every kind of item, the
   * agreed marked as agreed, the settled with the check mark. */
  private showList(filter: string, slide = true): void {
    const seats = this.seats();
    this.list.open({
      heading: this.cut?.session ?? "",
      current: this.current(this.open_()),
      filters: [["all", "all"], ["open", "need a choice"]],
      sorts: [
        [Sort.Divergence, "by divergence"],
        [Sort.Time, "by time"],
      ],
      sort: this.sort,
      filter,
      note: "",
      foot: "",
      rows: seats.map((item) => ({
        ...rowOf(
          toPairing(item, this.records, this.who),
          this.numbers.get(item.id) ?? 0,
          this.namedBy(item).kept_coding_id,
        ),
        in: [this.needsChoice(item) ? "open" : ""],
        chip:
          item.status === ItemStatus.Agreed || this.picked(item) !== null ? AGREED : "",
        end: item.status === ItemStatus.Agreed || item.status === ItemStatus.Disputed ? "" : CHECK,
      })),
    }, slide);
  }



  /** The most split first, with what the vote agreed on listed after it. */
  private byDivergence(seats: BallotItem[]): string {
    const open = seats.slice(0, this.settled);
    const decided = seats.slice(this.settled);
    return (
      `<div class="div">Disputed<span class="dcount">most split first</span></div>` +
      (open.length
        ? open.map((one) => this.seat(one)).join("")
        : `<div class="none">Every open item has a choice.</div>`) +
      (decided.length
        ? `<div class="div">Everyone agreed` +
          `<span class="dcount">tap one to change it</span></div>` +
          decided.map((one) => this.seat(one)).join("")
        : "")
    );
  }

  /** Every event the room wrote, in the order they happened, the agreed ones in
   * the same list and marked agreed (R-0316). */
  private byTime(seats: BallotItem[]): string {
    if (!seats.length) return `<div class="none">Nothing to decide.</div>`;
    return seats.map((one) => this.seat(one)).join("");
  }

  /** One item's card: its tally, every version with who wrote it, the line it
   * came from, and what else can be done with it (R-0318, R-0319). Tapping a
   * version keeps it, and the kept one lights the way a chosen opinion lights
   * on the ballot (R-0339). An agreed item opens the same card, with a way to
   * close it again (R-0317). */
  private row(item: BallotItem, closable = false): string {
    const chosen = choiceOf(item);
    const sides = this.sides(item);
    const biggest = Math.max(...sides.map((one) => one.names.length), 0);
    const structure = isStructure(item.item_kind);
    const versions = sides
      .map(
        (one) =>
          `<div class="side tap${
            isKept(item, one) ? " on" : ""
          }" data-coding="${one.coding}">` +
          `<span class="sdots">${dots(one.names.length, 0)}</span>` +
          `<span class="slab">${esc(one.label)}</span>` +
          behind(one.names, one.votes) +
          (structure
            ? `<div class="frag">` +
              one.entries.map((entry) => drawVersion(this.records, item.item_kind, entry)).join("") +
              `</div>`
            : "") +
          `</div>`,
      )
      .join("");
    const out = this.leftOut(item);
    const missing =
      out.names.length || out.silent
        ? `<div class="side"><span class="sdots">${dots(out.names.length, out.silent)}</span>` +
          `<span class="slab">left this ${structure ? "out" : "event out"}</span>` +
          behind(
            out.names,
            out.votes,
            out.silent ? `${out.names.length ? " + " : "= "}${out.silent}` : "",
          ) +
          `</div>`
        : "";
    const line = item.line ? quote(item.line) : "";
    return (
      `<div class="drow${closable ? " hasx" : ""}" data-item="${item.id}">` +
      (closable ? closeX() : "") +
      `<div class="top"><span class="tally">` +
      `${dots(biggest, item.coders - biggest)}</span>` +
      `<span class="pick">${esc(this.rowName(item))}</span></div>` +
      line +
      `<div class="tline">${versions}${missing}</div>` +
      (this.refused?.id === item.id ? `<div class="note mt-refused">${esc(this.refused.said)}</div>` : "") +
      conceptLinks(conceptsOf(item.opinions.map((one) => one.item))) +
      `<div class="acts2">` +
      this.choice(Decision.Change, "change…", chosen) +
      this.choice(Decision.Unresolved, "mark unresolved", chosen) +
      `</div></div>`
    );
  }

  private choice(which: Decision, label: string, chosen: Decision | null): string {
    const on = which === chosen ? (which === Decision.Keep ? " primary on" : " on") : "";
    return (
      `<button class="btn${on} mt-choice" type="button" ` +
      `data-choice="${which}">${label}</button>`
    );
  }

  /** Each option of an item, as the ballot lists them, with everybody behind
   * it: whoever wrote it and whoever voted for it. The meeting is where the
   * names appear, and the count beside an option is how many people it is, not
   * how many versions (R-0252, R-0274, R-1020). */
  private sides(item: BallotItem): Side[] {
    const votes = this.votes(item);
    // A vote is a coder's last word: whoever voted counts on the side they
    // voted for, not on the one they first wrote.
    const voters = new Set(votes.map((vote) => vote.user_id));
    return group(item, this.records, this.who)
      .map(({ label, opinions, codings }) => {
        const wrote = item.opinions
          .filter((one) => codings.includes(one.coding_id!) && !voters.has(one.user_id!))
          .map((one) => one.coder!);
        const voted = votes.filter((vote) => votedFor(vote, codings));
        return {
          label,
          names: [...new Set([...wrote, ...voted.map((vote) => vote.name)])],
          votes: voted,
          coding: codings[0],
          entries: opinions,
          codings,
        };
      })
      // An option everybody who wrote it has since voted away from is not a
      // side of the argument any more.
      .filter((one) => one.names.length > 0);
  }

  /** The votes that count at the meeting: one made with change… on the ballot
   * is no vote until its coder picks or drops (R-1005). */
  private votes(item: BallotItem): CastVote[] {
    return (this.tallies.get(item.id)?.votes ?? []).filter(counts);
  }

  /** Who stands behind leaving the item out: every coder who voted drop, by
   * name, and the coders who left it out and have not voted, as a count; a
   * coder who left it out and voted for an opinion is on that side (R-0252). */
  private leftOut(item: BallotItem): { names: string[]; silent: number; votes: CastVote[] } {
    const votes = this.votes(item);
    const dropped = votes.filter((vote) => vote.choice === VoteChoice.Drop);
    const wrote = new Set(item.opinions.map((one) => one.user_id));
    return {
      names: dropped.map((vote) => vote.name),
      votes: dropped,
      silent: item.not_coded - votes.filter((vote) => !wrote.has(vote.user_id)).length,
    };
  }

  /** What a row is named by: an event by its date and who it is about, a person
   * by their name, a bond by both names (R-0318, R-0326). */
  private rowName(row: BallotItem): string {
    const item = this.namedBy(row);
    const first = item.opinions.find((one) => one.coding_id === item.kept_coding_id) ?? item.opinions[0];
    if (!isStructure(item.item_kind))
      return `${when(first?.item.dateTime)} · ${names(item)}`;
    const said = structureName(item.item_kind, first?.item ?? {}, item.people);
    return item.ambiguous ? `${said} · the room decides who is who` : said;
  }

  /** An item the vote settled: one row saying who and what and that it is
   * agreed, which opens the same card as a disputed one on a tap (R-0317). */
  private agreed(item: BallotItem): string {
    if (this.at === item.id) return this.row(item, true);
    return (
      `<div class="collapsed" data-item="${item.id}">` +
      `<span>${esc(this.rowName(item))}</span>` +
      `<span class="mark">${esc(markOf(item, this.sides(item)))}</span></div>`
    );
  }

  /** The ratify button, dead until every open item has a choice and saying how
   * many still need one (R-0257). */
  private ratifyBar(open: number): string {
    return (
      `<button class="btn mt-ratify" type="button"${open ? " disabled" : ""}>` +
      (open
        ? `ratify · ${open} item${open === 1 ? "" : "s"} still need ` +
          `${open === 1 ? "a choice" : "choices"}`
        : "ratify") +
      `</button>` +
      (this.unratified
        ? `<span class="note mt-refused">${esc(this.unratified)}</span>`
        : `<span class="note">${open ? "nothing is ratified yet" : "this writes the agreed record"}</span>`)
    );
  }

  private async onTap(clicked: Event): Promise<void> {
    const target = clicked.target as Element;
    const row = target.closest<HTMLElement>("[data-item]");
    if (!row) return;
    this.unratified = null;
    const item = this.items.find((one) => one.id === Number(row.dataset.item));
    if (!item) return;
    if (this.refused?.id === item.id) this.refused = null;
    if (target.closest(".cardx")) {
      this.at = null;
      this.render();
      return;
    }
    if (row.classList.contains("collapsed")) {
      this.at = item.id;
      this.render();
      return;
    }
    const side = target.closest<HTMLElement>(".side.tap");
    if (side) {
      const coding = Number(side.dataset.coding);
      // Keeping the option that is already kept is no decision at all.
      if (this.sides(item).some((one) => one.coding === coding && isKept(item, one))) return;
      tap(Feature.MeetingKeep);
      const before = item.kept_coding_id ?? null;
      item.kept_coding_id = coding;
      this.render();
      if (!(await this.decide(item, Decision.Keep, { coding_id: coding }))) {
        item.kept_coding_id = before;
        this.render();
      }
      return;
    }
    const choice = target.closest<HTMLElement>(".mt-choice")?.dataset.choice;
    if (choice === Decision.Change) {
      tap(Feature.MeetingChange);
      this.change(item);
    } else if (choice === Decision.Unresolved) {
      tap(Feature.MeetingUnresolved);
      await this.decide(item, Decision.Unresolved);
    }
  }

  /** The card the room is on travels up under the band held at the top of the
   * list, so the reader sees which way the list moved (R-0340, R-0341). */
  private bring(id: number): void {
    const row = this.body.querySelector<HTMLElement>(`[data-item="${id}"]`);
    const scroller = this.body.closest<HTMLElement>(".mscroll");
    const stuck = this.view.closest<HTMLElement>(".mstick");
    if (!row || !scroller || !stuck) return;
    const to =
      scroller.scrollTop +
      row.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      stuck.offsetHeight -
      8;
    travel(
      scroller,
      Math.max(0, Math.min(to, scroller.scrollHeight - scroller.clientHeight)),
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? TRAVEL_MS_QUIET
        : TRAVEL_MS,
    );
  }

  private async decide(
    item: BallotItem,
    choice: Decision,
    value: Record<string, unknown> | null = null,
  ): Promise<boolean> {
    try {
      await api.decide(item.id, choice, value);
    } catch (error) {
      if (!(error instanceof api.Failed && error.status === 400)) {
        toast("Nothing came back");
        return false;
      }
      // The ground truth diagram refuses some versions (a shift with no
      // variable, a person kept before their parents' couple, say) and says
      // why in its own words, which the room reads on the card itself.
      this.refused = { id: item.id, said: error.said };
      this.render();
      return false;
    }
    // The item the room has just chosen on collapses to its one line, in the
    // seat it already had; tapping that line opens it again (R-0341).
    if (this.at === item.id) this.at = null;
    if (this.cut) await this.open(this.cut.id);
    return true;
  }

  /** "change…" opens the app's own event editor over the meeting, prefilled,
   * so the room can decide on something nobody wrote. */
  /** The family one version was written on, which the editor of a person or a
   * bond needs to offer the couples and the partners it can name. */
  private family(item: BallotItem): Family {
    const record = this.records.get(item.opinions[0]?.coding_id ?? -1);
    return {
      people: (record?.people ?? []) as Person[],
      pair_bonds: record?.pair_bonds ?? [],
      events: record?.events ?? [],
    };
  }

  /** A version of a bond in the bond's own editor: whose bond it is stands as
   * one side, and the editor asks for the other and whether they married. */
  private bondEditor(item: BallotItem, bond: PairBond): HTMLElement {
    const family = this.family(item);
    const self =
      family.people.find((one) => one.id === bond.person_a) ?? family.people[0];
    return openBondEditor(bond, self, family, {
      done: () => this.close(),
      onSave: (body) => void this.written(item, { ...bond, ...body }),
    });
  }

  private change(item: BallotItem): void {
    const from = item.opinions[0]?.item ?? {};
    const people = item.people.map(
      (one) => ({ id: one.id, name: one.name }) as Person,
    );
    const editor =
      item.item_kind === ItemKind.Person
        ? openPersonEditor(from as unknown as Person, {
            done: () => this.close(),
            family: this.family(item),
            onSave: (body) => void this.written(item, { ...from, ...body }),
          })
        : item.item_kind === ItemKind.PairBond
          ? this.bondEditor(item, from as unknown as PairBond)
          : openEditor(
              from as unknown as TimelineEvent,
              people,
              () => this.close(),
              undefined,
              undefined,
              (body) => void this.written(item, body),
            );
    editor.querySelector(".save")!.textContent = "decide on this";
    editor
      .querySelector(".acts")
      ?.before(
        el(
          "div",
          "hint",
          "The transcript line and the session it came from are kept with the " +
            "event; they are not edited here.",
        ),
      );
    editor.querySelector(".del")?.remove();
    editor.querySelector(".acts")?.append(el("button", "del", "cancel"));
    editor
      .querySelector(".acts .del")!
      .addEventListener("click", () => this.close());
    this.sheet.innerHTML = `<div class="fs-handle"><div class="fs-grab"></div></div>`;
    const scroller = el("div", "fs-body");
    scroller.append(editor);
    this.sheet.append(scroller);
    this.scrim.hidden = false;
    this.sheet.hidden = false;
    void this.sheet.offsetWidth;
    this.scrim.classList.add("in");
    this.sheet.classList.add("in");
  }

  private async written(
    item: BallotItem,
    body: Record<string, unknown>,
  ): Promise<void> {
    this.close();
    await this.decide(item, Decision.Change, body);
  }

  close(): void {
    this.scrim.classList.remove("in");
    this.sheet.classList.remove("in");
    window.setTimeout(() => {
      this.scrim.hidden = true;
      this.sheet.hidden = true;
    }, 280);
  }

  /** Ratifying writes the agreed record and asks the coach for the guideline
   * changes, which takes about ten seconds. The button goes dead and the app's
   * own three dots say it is working, so a second tap does nothing. */
  private async onBar(clicked: Event): Promise<void> {
    const button = (clicked.target as Element).closest<HTMLButtonElement>(
      ".mt-ratify",
    );
    if (!button || button.disabled) return;
    const cut = this.cut;
    if (!cut) return;
    this.unratified = null;
    tap(Feature.MeetingEnd);
    button.disabled = true;
    button.textContent = "ratifying";
    button.classList.add("dots3");
    try {
      await api.ratify(cut.id);
    } catch (error) {
      // the ground truth diagram refuses some ratifications and says why in
      // its own words, which the room reads where the ratify control is
      if (error instanceof api.Failed && error.status === 400) this.unratified = error.said;
      else toast("The ratification did not go through");
      this.bar.innerHTML = this.ratifyBar(0);
      return;
    }
    this.handlers.onRatified(cut.id);
  }
}
