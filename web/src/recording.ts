import * as api from "./api";
import { Part, store } from "./store";
import { closeX, el, esc } from "./dom";
import { dragScroll } from "./drag";
import { Sheet } from "./sheet";
import { toast } from "./toast";
import type { Person } from "./types";

/** Who each speaker of a recording put into the chat is, said in the drawer
 * that opens once the transcript is in, before the message goes (R-1008,
 * R-1010). */

/** Who a voice is: a person in the diagram, a person to add to it on Save,
 * the clinician, or someone the diagram leaves out. */
export enum Who {
  Person = "person",
  New = "new",
  Clinician = "clinician",
  Outside = "outside",
}

export type Choice =
  | { who: Who.Person; id: number }
  | { who: Who.New; name: string; last: string }
  | { who: Who.Clinician }
  | { who: Who.Outside; name: string };

/** What the pick-list's rows and buttons do, besides picking a person. */
enum Act {
  New = "new",
  Clinician = "clinician",
  Outside = "outside",
  Add = "add",
  Back = "back",
  Clear = "clear",
}

const CLINICIAN = "The clinician";

export const fullName = (person: { name: string; last_name: string | null }) =>
  [person.name, person.last_name].filter(Boolean).join(" ");

export const guessed = (suggestion: api.Suggestion): Choice =>
  suggestion.person_id === null ? { who: Who.Clinician } : { who: Who.Person, id: suggestion.person_id };

export const shown = (choice: Choice, people: Person[]): string => {
  if (choice.who === Who.Clinician) return CLINICIAN;
  if (choice.who === Who.Person) return fullName(people.find((one) => one.id === choice.id)!);
  if (choice.who === Who.New) return fullName({ name: choice.name, last_name: choice.last });
  return choice.name;
};

export const ready = (labels: string[], chosen: Map<string, Choice>) =>
  labels.every((label) => chosen.has(label));

/** Who each speaker of a recording sent with a message is. Any mix is
 * taken, the clinician or not (R-1009); a new person goes in with the id made
 * for them on Save. */
export const namedFor = (chosen: Map<string, Choice>, made: Map<string, number>): Record<string, api.Named> =>
  Object.fromEntries(
    [...chosen].map(([label, choice]): [string, api.Named] => {
      if (choice.who === Who.Clinician) return [label, { clinician: true }];
      if (choice.who === Who.Outside) return [label, { name: choice.name }];
      return [label, { person_id: choice.who === Who.Person ? choice.id : made.get(label)! }];
    }),
  );

/** What a recording in the chat is kept as once its speakers are named. */
export interface Saved {
  voices: Record<string, api.Named>;
  title: string;
  date: string;
}

/** What the drawer holds for one recording, saved or not. It is kept with the
 * recording, so it is there again after a reload (R-1022). */
export interface Draft {
  chosen: Map<string, Choice>;
  /** The voices still showing the app's suggestion, untouched. */
  suggested: Set<string>;
  title: string;
  date: string;
}

/** The drawer the first time it opens: the app's suggestions, the file's own
 * name and the day it was made. */
export function drafted(file: File, voices: api.Suggested[]): Draft {
  const guesses = voices.flatMap(({ label, suggestion }): [string, Choice][] =>
    suggestion ? [[label, guessed(suggestion)]] : [],
  );
  return {
    chosen: new Map(guesses),
    suggested: new Set(guesses.map(([label]) => label)),
    title: file.name,
    date: dayOf(file),
  };
}

const among = (people: Person[], id: number) => people.some((one) => one.id === id);

/** What was kept may name a person taken out of the diagram since: that
 * speaker is asked again, and that person is no longer suggested. */
export const standing = (draft: Draft, people: Person[]): Draft => {
  const chosen = new Map(
    [...draft.chosen].filter(([, choice]) => choice.who !== Who.Person || among(people, choice.id)),
  );
  return { ...draft, chosen, suggested: new Set([...draft.suggested].filter((label) => chosen.has(label))) };
};

export const suggestable = (voices: api.Suggested[], people: Person[]): api.Suggested[] =>
  voices.map((voice) => {
    const id = voice.suggestion?.person_id ?? null;
    return id === null || among(people, id) ? voice : { ...voice, suggestion: null };
  });

/** Whether everyone saved for a recording is still in the diagram. */
export const stands = (saved: Saved, people: Person[]): boolean =>
  Object.values(saved.voices).every((one) => !("person_id" in one) || among(people, one.person_id));

const year = (person: Person) => person.birth?.slice(0, 4) ?? "";

/** The calendar day a file was made on the person's device, as the date
 * field takes it. */
export const dayOf = (file: File) => new Date(file.lastModified).toLocaleDateString("en-CA");

/** The words a suggestion rests on, under the speaker's block: said by
 * another speaker, they say whose; this speaker's own, they stand alone, or
 * not at all when they are already the first words shown. */
export function because(voice: api.Suggested, guess: api.Suggestion): string {
  if (guess.speaker !== voice.label)
    return `<div class="rv-because">Speaker ${esc(guess.speaker)} said: <q>${esc(guess.because)}</q></div>`;
  if (voice.said.includes(guess.because)) return "";
  return `<div class="rv-because"><q>${esc(guess.because)}</q></div>`;
}

const row = (attrs: string, title: string, side = "", cur = false) =>
  `<button class="sn-row push${cur ? " cur" : ""}" type="button" ${attrs}>` +
  `<span class="sn-t">${esc(title)}</span>${side ? `<span class="sn-s">${esc(side)}</span>` : ""}</button>`;

const field = (name: string, label: string) =>
  `<div class="sn-srch rv-in"><input type="text" data-f="${name}" placeholder="${label}" aria-label="${label}"></div>`;

export class Recording {
  private scrim = el("div", "fs-scrim");
  private sheet = el(
    "div",
    "fs-sheet",
    `<div class="fs-handle"><div class="fs-grab"></div></div>${closeX()}
     <div class="rv-head"><div class="cf-t">Who is each speaker</div></div>
     <div class="fs-body"></div>
     <div class="fs-foot"><button class="fs-new" type="button">Save</button></div>`,
  );
  private body: HTMLElement;
  private make: HTMLButtonElement;
  private list: Sheet;

  private voices: api.Suggested[] = [];
  /** Set while the sheet names the speakers of a recording in the chat;
   * answered with what Save keeps, or null once the sheet goes down without. */
  private saved: ((answer: Saved | null) => void) | null = null;
  private draft!: Draft;
  /** Told of each change to the draft. */
  private changed!: (draft: Draft) => void;
  /** The voice the pick-list is choosing for. */
  private picking = "";

  constructor(overlay: HTMLElement) {
    this.scrim.hidden = true;
    this.sheet.hidden = true;
    this.sheet.id = "recording-sheet";
    this.scrim.id = "recording-scrim";
    overlay.append(this.scrim, this.sheet);
    this.list = new Sheet(overlay, "rv");
    this.body = this.sheet.querySelector<HTMLElement>(".fs-body")!;
    this.make = this.sheet.querySelector<HTMLButtonElement>(".fs-new")!;
    this.scrim.addEventListener("click", () => this.lower());
    this.sheet.querySelector(".cardx")!.addEventListener("click", () => this.lower());
    this.sheet
      .querySelector(".fs-handle")!
      .addEventListener("click", () => this.lower());
    this.make.addEventListener("click", () => void this.save());
    this.body.addEventListener("click", (e) => {
      const chip = (e.target as Element).closest<HTMLElement>("[data-voice]");
      if (chip) this.offer(chip.dataset.voice!);
    });
    overlay.addEventListener("click", (e) => {
      const target = e.target as Element;
      if (target.closest(".fs-scrim.rv, .fs-sheet.rv .cardx")) return this.list.lower();
      const picked = target.closest<HTMLElement>(".fs-sheet.rv [data-person], .fs-sheet.rv [data-act]");
      if (picked) this.answer(picked);
    });
    this.list.panel.addEventListener("input", (e) => {
      const typed = e.target as HTMLInputElement;
      if (typed.type === "search") {
        const query = typed.value.trim().toLowerCase();
        for (const one of this.list.panel.querySelectorAll<HTMLElement>("[data-name]"))
          one.hidden = !!query && !one.dataset.name!.includes(query);
      } else {
        this.list.panel.querySelector<HTMLButtonElement>(`[data-act="${Act.Add}"]`)!.disabled =
          !this.typed("name");
      }
    });
    dragScroll(this.body);
  }

  /** A recording put into the chat, transcribed: who each speaker is, and the
   * date and title it is kept under (R-1008, R-1010). `draft` is what the
   * drawer was last left holding for it. */
  name(
    file: File,
    voices: api.Suggested[],
    draft: Draft | null,
    changed: (draft: Draft) => void,
  ): Promise<Saved | null> {
    this.saved?.(null);
    const people = this.people();
    this.voices = suggestable(voices, people);
    this.draft = standing(draft ?? drafted(file, this.voices), people);
    this.changed = changed;
    const answer = new Promise<Saved | null>((done) => (this.saved = done));
    this.render();
    this.raise();
    return answer;
  }

  private async save(): Promise<void> {
    if (!this.draft.title.trim()) {
      toast("Give the recording a title");
      return;
    }
    // another recording may be in the drawer once the new people are added
    const { draft, changed } = this;
    const voices = namedFor(draft.chosen, await this.made(draft, changed));
    const answer = this.saved!;
    this.saved = null;
    this.lower();
    answer({ voices, title: draft.title.trim(), date: draft.date });
  }

  /** The new people the speakers named, added to the diagram, by speaker. Each
   * is from then on a person in the diagram, never added again. */
  private async made(draft: Draft, changed: (draft: Draft) => void): Promise<Map<string, number>> {
    const made = new Map<string, number>();
    for (const [label, choice] of [...draft.chosen])
      if (choice.who === Who.New) {
        const { id } = await api.savePerson(null, { name: choice.name, last_name: choice.last || null }, store.id()!);
        made.set(label, id);
        draft.chosen.set(label, { who: Who.Person, id });
        changed(draft);
      }
    if (made.size) await store.refresh(Part.Record);
    return made;
  }

  private people(): Person[] {
    return store.current().record.people;
  }

  /** One speaker: the label and first words outside, who they are inside,
   * and the words a suggestion rests on when they are not those first words. */
  private block(voice: api.Suggested): string {
    const choice = this.draft.chosen.get(voice.label);
    const guess = this.draft.suggested.has(voice.label) ? voice.suggestion : null;
    return (
      `<div class="rv-voice" data-for="${esc(voice.label)}">` +
      `<div class="rv-said"><span class="rv-lab">Speaker ${esc(voice.label)}</span> ` +
      `&ldquo;${esc(voice.said)}&rdquo;</div>` +
      `<div class="rv-box"><div class="rv-field">` +
      `<button class="rv-pick${choice ? "" : " rv-none"}" type="button" data-voice="${esc(voice.label)}">` +
      `${esc(choice ? shown(choice, this.people()) : "Choose who this is")}</button>` +
      (guess ? `<span class="rv-sugg">suggested</span>` : "") +
      `</div>` +
      (guess ? because(voice, guess) : "") +
      `</div></div>`
    );
  }

  private render(): void {
    this.body.innerHTML =
      this.voices.map((voice) => this.block(voice)).join("") +
      `<div class="ghead">Recording</div>` +
      `<div class="row side"><div class="rmain"><div class="r1 rtitle">Date</div></div>` +
      `<input class="rwhen said" type="date" data-name="date" aria-label="Date" ` +
      `value="${esc(this.draft.date)}"></div>` +
      `<div class="row side"><div class="rmain"><div class="r1 rtitle">Title</div></div>` +
      `<input class="rwhen said" type="text" data-name="title" aria-label="Title" ` +
      `value="${esc(this.draft.title)}"></div>`;
    for (const input of this.body.querySelectorAll<HTMLInputElement>("input"))
      input.addEventListener("input", () => {
        if (input.dataset.name === "date") this.draft.date = input.value;
        else this.draft.title = input.value;
        this.changed(this.draft);
      });
    this.settle();
  }

  /** The one speaker that changed, drawn again where it stands. */
  private redraw(label: string): void {
    const voice = this.voices.find((one) => one.label === label)!;
    this.body.querySelector(`[data-for="${CSS.escape(label)}"]`)!.outerHTML = this.block(voice);
    this.settle();
  }

  private settle(): void {
    this.make.disabled = !ready(this.voices.map((voice) => voice.label), this.draft.chosen);
  }

  /** The pick-list for one speaker: the suggestion first, then the diagram's
   * people as it lists them, then the three choices that are not one of them. */
  private offer(label: string): void {
    this.picking = label;
    const voice = this.voices.find((one) => one.label === label)!;
    const choice = this.draft.chosen.get(label);
    const guess = voice.suggestion ? guessed(voice.suggestion) : null;
    const isCur = (test: Choice) => JSON.stringify(test) === JSON.stringify(choice);
    const person = (one: Person, side = year(one)) =>
      row(
        `data-person="${one.id}" data-name="${esc(fullName(one).toLowerCase())}"`,
        fullName(one),
        side,
        isCur({ who: Who.Person, id: one.id }),
      );
    const clinician = row(`data-act="${Act.Clinician}"`, CLINICIAN, "", choice?.who === Who.Clinician);
    const people = this.people();
    const first =
      guess?.who === Who.Person
        ? person(people.find((one) => one.id === guess.id)!, "suggested")
        : guess
          ? row(`data-act="${Act.Clinician}"`, CLINICIAN, "suggested", choice?.who === Who.Clinician)
          : "";
    this.list.show(
      `${closeX()}<div class="cf-t">Who is Speaker ${esc(label)}</div>` +
        `<div class="sn-srch rv-find"><input type="search" placeholder="Find a name" aria-label="Find a name"></div>` +
        `<div class="sn-grp rv-who">` +
        first +
        people
          .filter((one) => !(guess?.who === Who.Person && guess.id === one.id))
          .map((one) => person(one))
          .join("") +
        row(`data-act="${Act.New}"`, "New person", "", choice?.who === Who.New) +
        (guess?.who === Who.Clinician ? "" : clinician) +
        row(`data-act="${Act.Outside}"`, "Someone not in the diagram", "", choice?.who === Who.Outside) +
        (choice ? row(`data-act="${Act.Clear}"`, "Clear this choice") : "") +
        `</div>`,
    );
    dragScroll(this.list.panel.querySelector<HTMLElement>(".rv-who")!);
  }

  private form(title: string, fields: string, hint = ""): void {
    this.list.show(
      `${closeX()}<div class="cf-t">${esc(title)}</div>` +
        (hint ? `<p class="cf-p">${esc(hint)}</p>` : "") +
        fields +
        `<div class="cf-btns"><button class="cf-go" type="button" data-act="${Act.Add}" disabled>Add</button>` +
        `<button class="cf-no" type="button" data-act="${Act.Back}">Back</button></div>`,
    );
    this.list.panel.querySelector<HTMLInputElement>("input")!.focus({ preventScroll: true });
  }

  private typed(name: string): string {
    return this.list.panel.querySelector<HTMLInputElement>(`[data-f="${name}"]`)?.value.trim() ?? "";
  }

  private answer(picked: HTMLElement): void {
    const label = this.picking;
    if (picked.dataset.person) return this.set(label, { who: Who.Person, id: Number(picked.dataset.person) });
    const act = picked.dataset.act as Act;
    if (act === Act.Clinician) return this.set(label, { who: Who.Clinician });
    if (act === Act.New)
      return this.form("New person", field("name", "First name") + field("last", "Last name"));
    if (act === Act.Outside)
      return this.form("Someone not in the diagram", field("name", "Name"), "Nobody is added to the diagram.");
    if (act === Act.Back) return this.offer(label);
    if (act === Act.Clear) {
      this.draft.chosen.delete(label);
      return this.settled(label);
    }
    const last = this.list.panel.querySelector(`[data-f="last"]`);
    this.set(
      label,
      last ? { who: Who.New, name: this.typed("name"), last: this.typed("last") } : { who: Who.Outside, name: this.typed("name") },
    );
  }

  private set(label: string, choice: Choice): void {
    this.draft.chosen.set(label, choice);
    this.settled(label);
  }

  /** The person has said who this speaker is, or taken it back. */
  private settled(label: string): void {
    this.draft.suggested.delete(label);
    this.changed(this.draft);
    this.list.lower();
    this.redraw(label);
  }

  private hiding: number | null = null;

  private raise(): void {
    if (this.hiding !== null) window.clearTimeout(this.hiding);
    this.hiding = null;
    this.scrim.hidden = false;
    this.sheet.hidden = false;
    void this.sheet.offsetWidth;
    this.scrim.classList.add("in");
    this.sheet.classList.add("in");
  }

  lower(): void {
    this.saved?.(null);
    this.saved = null;
    this.scrim.classList.remove("in");
    this.sheet.classList.remove("in");
    this.hiding = window.setTimeout(() => {
      this.hiding = null;
      this.scrim.hidden = true;
      this.sheet.hidden = true;
    }, 280);
  }
}
