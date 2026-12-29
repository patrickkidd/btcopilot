import { closeX, el } from "./dom";

/** What is attached, told by the mark before its name. */
export enum Kind {
  Recording = "recording",
  Page = "page",
  Photo = "photo",
}

const MARKS: Record<Kind, string> = {
  [Kind.Recording]: `<path d="M3 7.5v3M6 5v8M9 2.5v13M12 5.5v7M15 7.5v3"/>`,
  [Kind.Page]: `<path d="M5 2.5h5.5l4 4v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM10.5 2.5v4h4"/>`,
  [Kind.Photo]:
    `<rect x="2.5" y="3.5" width="13" height="11" rx="1.5"/><circle cx="6.6" cy="7.4" r="1.2"/>` +
    `<path d="M2.8 12.6l3.6-3.2 2.6 2.2 2.4-2.1 3.8 3.3"/>`,
};
const AGAIN = `<path d="M17.25 3v4.5h-4.5"/><path d="M15.37 11.25a6.75 6.75 0 1 1-1.59-7.02L17.25 7.5"/>`;
/** The account button's silhouette, as an outline. */
const SPEAKERS = `<circle cx="9" cy="5.8" r="3.1"/><path d="M2.8 15.6c0-3.3 2.8-5.3 6.2-5.3s6.2 2 6.2 5.3"/>`;

const svg = (paths: string, cls = "") =>
  `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 18 18" aria-hidden="true">${paths}</svg>`;

export const kindMark = (kind: Kind): string => svg(MARKS[kind], "att-kind");

/** What stands at the row's right end, before the cross. */
export const lengthOf = (minutes: number): string => `<span class="att-v">${minutes} min</span>`;
const timeOf = (time: string) => `<span class="att-v" aria-hidden="true">${time}</span>`;
/** Asks who is speaking. */
export const UNNAMED = `<span class="chip ask">${svg(SPEAKERS)}?</span>`;

/** Why the box cannot send yet, as the dimmed Send says it. */
export enum Wait {
  Work = "Send, dimmed",
  Names = "Send, after each speaker is named",
}

/** What the row draws at one time, and what it says to a screen reader. */
export interface Look {
  kind: Kind;
  name: string;
  /** Said when it changes, never drawn. */
  say: string;
  /** Drawn where the name stands, in its place. */
  instead?: string;
  /** How much of the upload has gone, from 0 to 1. Once all of it has, the
   * ring turns until the transcript is back; null when neither is under way. */
  sent?: number | null;
  /** The time since it was attached, "0:41", for as long as the ring shows. */
  time?: string;
  /** Waiting for a connection: the ring stands still. */
  held?: boolean;
  /** Refused, or no speech in it. */
  out?: boolean;
  values?: string;
  /** What a tap on the row does; a row without it takes no tap. */
  opens?: string | null;
  again?: boolean;
}

/** What the row is made of: nothing in it is a word but what a screen reader
 * is told. */
export const ROW =
  `<span class="att-say" role="status" aria-live="polite"></span>` +
  `<div class="att-open"><span class="att-mark">` +
  `<svg class="att-ring off" viewBox="0 0 32 32"><circle class="att-track" cx="16" cy="16" r="14"/>` +
  `<circle class="att-gone" cx="16" cy="16" r="14" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/></svg>` +
  `</span><span class="att-name"></span><span class="att-vals"></span></div>` +
  `<button class="att-act" type="button" aria-label="Try again" hidden>${svg(AGAIN)}</button>${closeX()}`;

/** The attachment in the message box, on the paperclip's line: its mark, its
 * name, one place for values, and the cross. One row for the attachment's
 * whole life: each look changes it in place. */
export class AttachedRow {
  private row = el("div", "attached", ROW);
  private shown: Look | null = null;

  constructor(field: HTMLElement, acts: { open: () => void; again: () => void; remove: () => void }) {
    this.row.setAttribute("role", "group");
    this.row.hidden = true;
    field.prepend(this.row);
    const open = this.part(".att-open");
    const tapped = () => open.hasAttribute("role") && acts.open();
    open.addEventListener("click", tapped);
    open.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      tapped();
    });
    this.part(".att-act").addEventListener("click", acts.again);
    this.part(".cardx").addEventListener("click", acts.remove);
  }

  private part<T extends Element = HTMLElement>(sel: string): T {
    return this.row.querySelector<T>(sel)!;
  }

  draw(look: Look): void {
    const was = this.shown;
    this.shown = look;
    const noun = look.kind === Kind.Recording ? "Recording" : "File";
    this.row.hidden = false;
    this.row.classList.toggle("still", !!look.held);
    this.row.classList.toggle("out", !!look.out);
    this.row.setAttribute("aria-label", `${noun}, ${look.name}`);
    if (was?.kind !== look.kind) {
      this.row.querySelector(".att-kind")?.remove();
      this.part(".att-mark").insertAdjacentHTML("beforeend", kindMark(look.kind));
      this.part(".cardx").setAttribute("aria-label", `Remove ${noun.toLowerCase()}`);
    }
    const words = look.instead ?? look.name;
    if (was?.name !== look.name || (was.instead ?? was.name) !== words) {
      this.part(".att-name").textContent = words;
      this.part(".att-name").title = look.name;
    }
    this.ring(look.sent ?? null);
    const values = this.part(".att-vals");
    // the time counts on where it stands, and never fades in again
    if (was?.time && look.time) values.firstElementChild!.textContent = look.time;
    else if (was?.time !== look.time || was?.values !== look.values)
      values.innerHTML = look.time ? timeOf(look.time) : (look.values ?? "");
    this.opens(look.opens ?? null);
    this.part(".att-act").hidden = !look.again;
    if (was?.say !== look.say) this.part(".att-say").textContent = look.say;
  }

  /** The upload's share around the mark, then an arc going round the same
   * ring; it fades where it stands once the transcript is back. */
  private ring(sent: number | null): void {
    const ring = this.part<SVGElement>(".att-ring");
    ring.classList.toggle("off", sent === null);
    if (sent !== null) ring.classList.toggle("turns", sent === 1);
    if (sent === null || sent === 1) {
      for (const name of ["role", "aria-label", "aria-valuenow"]) ring.removeAttribute(name);
      ring.setAttribute("aria-hidden", "true");
      return;
    }
    const percent = Math.round(sent * 100);
    ring.removeAttribute("aria-hidden");
    ring.setAttribute("role", "progressbar");
    ring.setAttribute("aria-label", "Uploading");
    ring.setAttribute("aria-valuenow", String(percent));
    this.part(".att-gone").setAttribute("stroke-dashoffset", String(100 - percent));
  }

  private opens(what: string | null): void {
    const open = this.part(".att-open");
    if (what === null) {
      for (const name of ["role", "tabindex", "aria-label"]) open.removeAttribute(name);
      return;
    }
    open.setAttribute("role", "button");
    open.tabIndex = 0;
    open.setAttribute("aria-label", what);
  }

  clear(): void {
    this.row.hidden = true;
    this.shown = null;
    this.part(".att-vals").innerHTML = "";
    this.part(".att-say").textContent = "";
  }
}
