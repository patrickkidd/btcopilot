import * as api from "./api";
import { Part, store } from "./store";
import { closeX, el, esc } from "./dom";
import { dragScroll } from "./drag";
import { Sheet } from "./sheet";
import { type Spoken, SpeakerType, threadSheet, type Turn } from "./spoken";
import { toast } from "./toast";
import { type Person, Role, type Utterance } from "./types";

/** Who each speaker of a recording put into the chat is, said in the drawer
 * that opens once the transcript is in, before the message goes (R-1008,
 * R-1010). */

/** Who a voice is: a person in the diagram, a person to add to it on Save,
 * or a clinician, who is never added to the diagram and may go by a name. */
export enum Who {
  Person = "person",
  New = "new",
  Clinician = "clinician",
}

export type Choice =
  /** `name`: the name heard for a person in the diagram who has none yet, put on them on Save. */
  | { who: Who.Person; id: number; name?: string }
  /** `stand`: a name the server made up, "Person 1", because no name was heard. */
  | { who: Who.New; name: string; last: string; stand?: true }
  | { who: Who.Clinician; name: string };

/** What the pick-list's rows and buttons do, besides picking a person. */
enum Act {
  New = "new",
  Add = "add",
  Own = "own",
  Back = "back",
  /** Keep the speaker as the clinician. */
  Clinician = "clinician",
  /** Type the clinician's name, and save it. */
  Naming = "naming",
  Clinic = "clinic",
}

const CLINICIAN = "The clinician";
/** The name the server gives the person a new diagram is about, until they give their own. */
const PLACEHOLDER = "User";

export const fullName = (person: { name: string; last_name: string | null }) =>
  [person.name, person.last_name].filter(Boolean).join(" ");

/** A person with no name of their own yet: none at all, or the server's
 * placeholder, and no last name. */
export const nameless = (person: Person) =>
  (!person.name?.trim() || person.name === PLACEHOLDER) && !person.last_name;

/** Who has no name: the people the server listed as nameless when its list
 * is at hand, else by the name the page holds. */
export const noName =
  (ids: number[] | null | undefined) =>
  (person: Person): boolean =>
    ids ? ids.includes(person.id) : nameless(person);

/** A person given a name: off the server's list of people without one. */
export function given(draft: Draft, id: number): void {
  if (draft.unnamed) draft.unnamed = draft.unnamed.filter((one) => one !== id);
}

/** The diagram's own person, still nameless. */
export const unnamed = (person: Person, own: number | null, blank = nameless) => person.id === own && blank(person);

const named = (person: Person, own: number | null, blank = nameless) =>
  unnamed(person, own, blank) ? "You" : blank(person) ? "Someone" : fullName(person);

/** The first speaker, in the speakers' order, whose chosen person is nameless
 * and was heard by no name: they are given a name before the save goes
 * through. */
export function nameFirst(
  labels: string[],
  chosen: Map<string, Choice>,
  people: Person[],
  blank = nameless,
): { label: string; id: number } | null {
  for (const label of labels) {
    const choice = chosen.get(label);
    if (choice?.who === Who.Person && !choice.name && blank(people.find((one) => one.id === choice.id)!))
      return { label, id: choice.id };
  }
  return null;
}

/** The name form's heading: a new person, the diagram's own, or another nameless person. */
export const formTitle = (id: number | null, own: number | null): string =>
  id === null ? "New person" : id === own ? "Your name" : "This person's name";

/** A name heard as first and last: its first word, and the rest. */
const parted = (name: string): [string, string] => {
  const [first = "", ...rest] = name.split(/\s+/);
  return [first, rest.join(" ")];
};

/** The server's suggestion as a choice: a person of the diagram, with the name
 * heard when they have none; the clinician under the name heard; or someone
 * new under the name heard, its first word the first name, or under the
 * server's stand-in, "Person 1", whole. */
export function guessed(suggestion: api.Suggestion): Choice {
  const name = suggestion.name ?? "";
  if (suggestion.who === api.SuggestedWho.Clinician) return { who: Who.Clinician, name };
  if (suggestion.who === api.SuggestedWho.Person)
    return name ? { who: Who.Person, id: suggestion.person_id!, name } : { who: Who.Person, id: suggestion.person_id! };
  if (suggestion.stand_in) return { who: Who.New, name, last: "", stand: true };
  return newNamed(name);
}

export const shown = (choice: Choice, people: Person[], own: number | null = null, blank = nameless): string => {
  if (choice.who === Who.Clinician) return choice.name.trim() || CLINICIAN;
  if (choice.who === Who.Person) return choice.name ?? named(people.find((one) => one.id === choice.id)!, own, blank);
  return fullName({ name: choice.name, last_name: choice.last });
};

export const ready = (labels: string[], chosen: Map<string, Choice>) =>
  labels.every((label) => chosen.has(label));

/** Who each speaker of a recording sent with a message is. Any mix is
 * taken, clinicians or none (R-1009); a clinician goes with the name typed,
 * if any, and a new person with the id made for them on Save. */
export const namedFor = (chosen: Map<string, Choice>, made: Map<string, number>): Record<string, api.Named> =>
  Object.fromEntries(
    [...chosen].map(([label, choice]): [string, api.Named] => {
      if (choice.who === Who.Clinician)
        return [label, choice.name.trim() ? { clinician: true, name: choice.name.trim() } : { clinician: true }];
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
  /** The diagram's people the server said have no name, when its list is at hand. */
  unnamed: number[] | null;
  /** Names said in the recording, each offered to every speaker as someone new. */
  heard: string[];
}

/** A file's name without its ending: "Talk with Mom.m4a" is "Talk with Mom". */
export const bare = (name: string) => name.replace(/\.[a-z0-9]{1,5}$/i, "");

/** The drawer the first time it opens: the app's suggestion for every
 * speaker, the file's own name and the day it was made. */
export function drafted(file: Pick<File, "name" | "lastModified">, voices: api.Suggested[], unnamed: number[] | null = null, heard: string[] = []): Draft {
  const guesses = voices.flatMap(({ label, suggestion }): [string, Choice][] =>
    suggestion ? [[label, guessed(suggestion)]] : [],
  );
  return {
    chosen: new Map(guesses),
    suggested: new Set(guesses.map(([label]) => label)),
    title: bare(file.name),
    date: dayOf(file),
    unnamed,
    heard,
  };
}

/** The drawer of a recording saved on another device: each speaker as saved. */
export function savedDraft({ voices, title, date }: Saved): Draft {
  const chosen = Object.entries(voices).map(([label, one]): [string, Choice] => [
    label,
    "person_id" in one ? { who: Who.Person, id: one.person_id } : { who: Who.Clinician, name: one.name ?? "" },
  ]);
  return { chosen: new Map(chosen), suggested: new Set(), title, date, unnamed: null, heard: [] };
}

/** What a sent recording's drawer of speakers starts from: each speaker as
 * the thread names them now, lettered in the order they first speak; `ids`
 * gives each letter's speaker row back for the save. */
export function spokenDraft(lines: Turn[], title: string, date: string, unnamed: number[] | null = null) {
  const firsts = lines.filter((one, i) => lines.findIndex((other) => other.speaker_id === one.speaker_id) === i);
  const letter = new Map(firsts.map((one, i) => [one.speaker_id, String.fromCharCode(65 + i)]));
  const label = (one: Turn) => letter.get(one.speaker_id)!;
  const chosen = new Map(
    firsts.flatMap((one): [string, Choice][] => {
      if (one.speaker_type === SpeakerType.Expert)
        return [[label(one), { who: Who.Clinician, name: one.speaker_name === CLINICIAN ? "" : one.speaker_name }]];
      return one.speaker_person_id === null ? [] : [[label(one), { who: Who.Person, id: one.speaker_person_id }]];
    }),
  );
  return {
    voices: firsts.map((one): api.Suggested => ({ label: label(one), said: one.text, suggestion: null })),
    said: lines.map((one): Utterance => ({ speaker: label(one), text: one.text })),
    draft: { chosen, suggested: new Set<string>(), title, date, unnamed, heard: [] },
    ids: new Map(firsts.map((one) => [label(one), one.speaker_id])),
  };
}

/** Who each speaker of a sent recording is, by the speaker row each letter stands for. */
export const respoken = (voices: Record<string, api.Named>, ids: Map<string, number>) =>
  Object.entries(voices).map(([label, one]) => ({ id: ids.get(label)!, ...one }));

const among = (people: Person[], id: number) => people.some((one) => one.id === id);

/** A Clinician box unticked: the person chosen before it was ticked is back,
 * suggested only if they were; with nobody before, the speaker is asked again
 * and nothing stands suggested. */
export function untick(draft: Draft, label: string, before?: { choice: Choice; suggested: boolean }): void {
  draft.suggested.delete(label);
  if (!before) return void draft.chosen.delete(label);
  draft.chosen.set(label, before.choice);
  if (before.suggested) draft.suggested.add(label);
}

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

/** Whether everyone saved for a recording is still in the diagram, each with a name. */
export const stands = (saved: Saved, people: Person[]): boolean =>
  Object.values(saved.voices).every((one) => {
    if (!("person_id" in one)) return true;
    const person = people.find((other) => other.id === one.person_id);
    return !!person && !nameless(person);
  });

const year = (person: Person) => person.birth?.slice(0, 4) ?? "";

/** The calendar day a file was made on the person's device, as the date
 * field takes it. */
export const dayOf = (file: Pick<File, "lastModified">) => new Date(file.lastModified).toLocaleDateString("en-CA");

/** The (i) the ballot's passage carries to open the conversation at its line,
 * here drawn in the speaker's preview, which is the button itself. */
const OPENS =
  `<span class="info" aria-hidden="true"><svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5"/>` +
  `<path d="M8 7.25v4M8 4.75v.01"/></svg></span>`;

/** The most of a speaker's words a preview is given before it is fitted. */
const START = 320;

/** Ends a speaker's preview at the last whole word inside its three lines. */
function fit(words: HTMLElement): void {
  const most = parseFloat(getComputedStyle(words).lineHeight) * 3 + 1;
  const all = words.textContent!.split(" ");
  while (words.offsetHeight > most && all.length > 1) {
    all.pop();
    words.textContent = `${all.join(" ").replace(/[,.;:]$/, "")}\u2026`;
  }
}

const row = (attrs: string, title: string, side = "", cur = false) =>
  `<button class="sn-row push${cur ? " cur" : ""}" type="button" ${attrs}>` +
  `<span class="sn-t">${esc(title)}</span>${side ? `<span class="sn-s">${esc(side)}</span>` : ""}</button>`;

const field = (name: string, label: string, value: string) =>
  `<div class="sn-srch rv-in"><input type="text" data-f="${name}" placeholder="${label}" aria-label="${label}" ` +
  `value="${esc(value)}"></div>`;

/** The pick-list for one speaker: the diagram's people, first the diagram's
 * own person while they have no name yet, then the suggested one; under it,
 * New person. */
export function pickList(
  voice: api.Suggested,
  choice: Choice | undefined,
  people: Person[],
  own: number | null,
  held = "",
  blank = nameless,
  offered: string[] = [],
): string {
  const clinician = choice?.who === Who.Clinician ? choice : null;
  const guess = voice.suggestion ? guessed(voice.suggestion) : null;
  const isCur = (test: Choice) => JSON.stringify(test) === JSON.stringify(choice);
  const suggested = guess?.who === Who.Person ? guess.id : null;
  const person = (one: Person) =>
    row(
      `data-person="${one.id}" data-name="${esc(named(one, own, blank).toLowerCase())}"`,
      named(one, own, blank),
      one.id === suggested ? "suggested" : year(one),
      isCur({ who: Who.Person, id: one.id }),
    );
  const you = people.find((one) => unnamed(one, own, blank))?.id ?? null;
  const firsts = [...new Set([you, suggested])].filter((id): id is number => id !== null);
  const listed = [
    ...firsts.map((id) => people.find((one) => one.id === id)!),
    ...people.filter((one) => !firsts.includes(one.id)),
  ];
  return (
    `${closeX()}<div class="cf-t">Who is Speaker ${esc(voice.label)}</div>` +
    `<div class="sn-srch rv-find"><input type="search" placeholder="Find or type a name" aria-label="Find or type a name"></div>` +
    `<div class="sn-grp rv-who">` +
    (clinician ? row(`data-act="${Act.Clinician}"`, "Keep as the clinician", clinician.name.trim(), true) : "") +
    listed.map(person).join("") +
    `</div>` +
    `<div class="fs-foot">` +
    (clinician ? `<button class="fs-new" type="button" data-act="${Act.Naming}">${CLINICIAN}'s name</button>` : "") +
    offered.map((name) => `<button class="fs-new" type="button" data-heard="${esc(name)}">+ New person: ${esc(name)}</button>`).join("") +
    `<button class="fs-new" type="button" data-act="${Act.New}">` +
    `+ New person${held ? `: ${esc(held)}` : ""}</button></div>`
  );
}

/** The names heard in the recording that no speaker's field holds now and no
 * person of the diagram goes by, each to offer as someone new. */
export const offeredNames = (draft: Draft, people: Person[]): string[] => {
  const held = new Set(
    [...draft.chosen.values()].map((choice) =>
      choice.who === Who.New ? fullName({ name: choice.name, last_name: choice.last }) : choice.who === Who.Person ? (choice.name ?? "") : "",
    ),
  );
  const theirs = new Set(people.map(fullName));
  return (draft.heard ?? []).filter((name) => !held.has(name) && !theirs.has(name));
};

/** Someone new under a name, its first word the first name. */
export const newNamed = (name: string): Choice => {
  const [first, last] = parted(name);
  return { who: Who.New, name: first, last };
};

/** The name heard for a speaker who arrived as someone new under it; a
 * stand-in, "Person 1", is no name. */
export const heldFor = (choice: Choice | undefined): string =>
  choice?.who === Who.New && !choice.stand ? fullName({ name: choice.name, last_name: choice.last }) : "";

/** One speaker: the label and Clinician, the start of their own words in a
 * bubble that opens all of them in the thread, then who they are, with the
 * cross that takes it back. */
export function speakerBlock(voice: api.Suggested, draft: Draft, said: Utterance[], people: Person[], own: number | null): string {
  const label = esc(voice.label);
  const choice = draft.chosen.get(voice.label);
  const suggested = draft.suggested.has(voice.label);
  const clinician = choice?.who === Who.Clinician;
  const tag = (word: string) => `<span class="rv-sugg">${word}</span>`;
  const tags = [suggested ? "suggested" : "", choice?.who === Who.New ? "new person" : ""].filter(Boolean);
  const words = said.filter((one) => one.speaker === voice.label).map((one) => one.text).join(" ");
  const start = words.length <= START ? words : `${words.slice(0, START + 1).replace(/\s+\S*$/, "")}\u2026`;
  const who =
    `<span class="rv-name"><button class="rv-pick${choice ? "" : " rv-none"}" type="button" data-voice="${label}">` +
    (choice?.who === Who.New ? `<span class="rv-plus" aria-label="New person">+</span>` : "") +
    `${esc(choice ? shown(choice, people, own, noName(draft.unnamed)) : "Choose who this is")}</button>` +
    (choice && !clinician ? `<button class="rv-clear" type="button" aria-label="Clear Speaker ${label}" data-unset="${label}"></button>` : "") +
    `</span>` +
    (tags.length && !clinician ? `<span class="rv-tags">${tags.map(tag).join("")}</span>` : "");
  return (
    `<div class="rv-voice" data-for="${label}">` +
    `<div class="rv-said"><span class="rv-lab">Speaker ${label}</span>` +
    `<label class="tick"><input type="checkbox" data-tick="${label}"${clinician ? " checked" : ""}>` +
    `<span class="tick-t">Clinician${clinician && suggested ? tag("suggested") : ""}</span></label></div>` +
    `<button class="bub user rv-hear" type="button" data-hear="${label}" aria-label="What Speaker ${label} said">` +
    `${OPENS}<span class="rv-words">${esc(start)}</span></button>` +
    `<div class="rv-box"><div class="rv-field">${who}</div>` +
    `</div></div>`
  );
}

/** The longest title the server takes. */
const TITLE_CHARS = 255;

export const titleField = (title: string): string =>
  `<input class="rwhen said" type="text" maxlength="${TITLE_CHARS}" data-name="title" aria-label="Title" value="${esc(title)}">`;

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
  /** One speaker's turns among everyone's, as a sent recording's thread. */
  private thread: Sheet;

  private voices: api.Suggested[] = [];
  private said: Utterance[] = [];
  /** Who a speaker was before Clinician was ticked, to be back when it is not. */
  private unticked = new Map<string, { choice: Choice; suggested: boolean }>();
  private sent = false;
  /** The diagram's own person, while the name form gives them their name. */
  private naming: number | null = null;
  /** Set while Save waits for the name of the diagram's own person. */
  private resume = false;
  /** Set while the sheet names the speakers of a recording in the chat;
   * answered with what Save keeps, or null once the sheet goes down without. */
  private saved: ((answer: Saved | null) => void) | null = null;
  /** Takes what Save keeps to the server, before the sheet goes down. */
  private keep!: (saved: Saved) => Promise<void>;
  private saving = false;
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
    this.thread = new Sheet(overlay, "fl");
    this.body = this.sheet.querySelector<HTMLElement>(".fs-body")!;
    this.make = this.sheet.querySelector<HTMLButtonElement>(".fs-new")!;
    this.scrim.addEventListener("click", () => this.lower());
    this.sheet.querySelector(".cardx")!.addEventListener("click", () => this.lower());
    this.sheet
      .querySelector(".fs-handle")!
      .addEventListener("click", () => this.lower());
    this.make.addEventListener("click", () => void this.save());
    this.body.addEventListener("click", (e) => {
      const target = e.target as Element;
      const chip = target.closest<HTMLElement>("[data-voice]");
      if (chip) this.offer(chip.dataset.voice!);
      const unset = target.closest<HTMLElement>("[data-unset]");
      if (unset) {
        this.draft.chosen.delete(unset.dataset.unset!);
        this.settled(unset.dataset.unset!);
      }
      const hear = target.closest<HTMLElement>("[data-hear]");
      if (hear) this.hear(hear.dataset.hear!);
      const tick = target.closest<HTMLElement>("[data-tick]");
      if (tick) this.tick(tick.dataset.tick!);
    });
    // a field taking the focus to be typed in; a button's focus moves nothing
    this.body.addEventListener("focusin", (e) => {
      if ((e.target as Element).matches("input")) this.reveal(e.target as HTMLElement);
    });
    this.body.addEventListener("input", (e) => {
      const typed = e.target as HTMLInputElement;
      if (typed.type === "checkbox") return;
      if (typed.dataset.name === "date") this.draft.date = typed.value;
      else this.draft.title = typed.value;
      this.changed(this.draft);
    });
    overlay.addEventListener("click", (e) => {
      const target = e.target as Element;
      if (target.closest(".fs-scrim.rv, .fs-sheet.rv .cardx")) return this.list.lower();
      if (target === this.thread.scrim || (this.thread.panel.contains(target) && target.closest(".cardx")))
        return this.thread.lower();
      const picked = target.closest<HTMLElement>(".fs-sheet.rv [data-person], .fs-sheet.rv [data-act], .fs-sheet.rv [data-heard]");
      if (picked) this.answer(picked);
    });
    this.list.panel.addEventListener("input", (e) => {
      const typed = e.target as HTMLInputElement;
      if (typed.type === "search") {
        const query = typed.value.trim().toLowerCase();
        for (const one of this.list.panel.querySelectorAll<HTMLElement>("[data-name]"))
          one.hidden = !!query && !one.dataset.name!.includes(query);
        const named = this.unmatched() || this.held();
        this.list.panel.querySelector(`[data-act="${Act.New}"]`)!.textContent = `+ New person${named ? `: ${named}` : ""}`;
      } else this.addable();
    });
    dragScroll(this.body);
  }

  /** A recording put into the chat, transcribed: who each speaker is, and the
   * date and title it is kept under (R-1008, R-1010); or, `sent`, who each
   * speaker of one already sent is, its date and title left as they are.
   * `draft` is what the drawer was last left holding for it; `keep` takes what
   * was saved to the server, and the drawer stays up when it fails. */
  name(
    voices: api.Suggested[],
    said: Utterance[],
    draft: Draft,
    changed: (draft: Draft) => void,
    sent = false,
    keep: (saved: Saved) => Promise<void> = async () => {},
  ): Promise<Saved | null> {
    this.saved?.(null);
    const people = this.people();
    this.voices = suggestable(voices, people);
    this.said = said;
    this.unticked.clear();
    this.draft = standing(draft, people);
    this.changed = changed;
    this.keep = keep;
    this.sent = sent;
    const answer = new Promise<Saved | null>((done) => (this.saved = done));
    this.render();
    this.raise();
    this.fitted(this.body);
    return answer;
  }

  private async save(): Promise<void> {
    if (!this.sent && !this.draft.title.trim()) {
      toast("Give the recording a title");
      return;
    }
    const you = nameFirst(this.voices.map((one) => one.label), this.draft.chosen, this.people(), this.blank());
    if (you) {
      // a speaker is a person with no name yet: their name first, then the save
      this.picking = you.label;
      this.resume = true;
      return this.form(you.id);
    }
    if (this.saving) return;
    // the drawer may be down, or hold another recording, once this is stored
    const { draft, changed, keep } = this;
    const answer = this.saved!;
    let saved: Saved;
    this.saving = true;
    try {
      const made = await this.made(draft, changed);
      saved = { voices: namedFor(draft.chosen, made), title: draft.title.trim(), date: draft.date };
      await keep(saved);
    } catch (error) {
      // the drawer stays up with what was chosen; anyone already added stays added
      return toast(api.whatFailed(error), true);
    } finally {
      this.saving = false;
    }
    if (this.saved === answer) {
      this.saved = null;
      this.lower();
    }
    answer(saved);
  }

  /** The new people the speakers named, added to the diagram, by speaker, and
   * a name heard written onto a person who had none. Each is from then on a
   * person in the diagram with a name, never added or named again. */
  private async made(draft: Draft, changed: (draft: Draft) => void): Promise<Map<string, number>> {
    const made = new Map<string, number>();
    let renamed = false;
    for (const [label, choice] of [...draft.chosen])
      if (choice.who === Who.New) {
        const { id } = await api.savePerson(null, { name: choice.name, last_name: choice.last || null }, store.id()!);
        made.set(label, id);
        draft.chosen.set(label, { who: Who.Person, id });
        changed(draft);
      } else if (choice.who === Who.Person && choice.name) {
        const [name, last] = parted(choice.name);
        await api.savePerson(choice.id, { name, last_name: last || null }, store.id()!);
        given(draft, choice.id);
        draft.chosen.set(label, { who: Who.Person, id: choice.id });
        changed(draft);
        renamed = true;
      }
    if (made.size || renamed) await store.refresh(Part.Record);
    return made;
  }

  /** Who has no name, by the server's list when it is at hand. */
  private blank(): (person: Person) => boolean {
    return noName(this.draft.unnamed);
  }

  /** The name heard for the speaker being picked, when they arrived as someone new under it. */
  private held(): string {
    return heldFor(this.draft.chosen.get(this.picking));
  }

  private people(): Person[] {
    return store.current().record.people;
  }

  /** The person the diagram is about. */
  private own(): number | null {
    return store.current().diagram?.person_id ?? null;
  }

  private block(voice: api.Suggested): string {
    return speakerBlock(voice, this.draft, this.said, this.people(), this.own());
  }

  /** Ticked, a speaker is a clinician, nobody from the diagram, under the
   * name they were given; unticked, the person chosen before is back, and so
   * is the suggestion if it was one. */
  private tick(label: string): void {
    const choice = this.draft.chosen.get(label);
    if (choice?.who === Who.Clinician) {
      untick(this.draft, label, this.unticked.get(label));
      this.unticked.delete(label);
      this.changed(this.draft);
      return this.redraw(label);
    }
    if (choice) this.unticked.set(label, { choice, suggested: this.draft.suggested.has(label) });
    const carried = choice && !(choice.who === Who.Person && !choice.name && this.blank()(this.people().find((one) => one.id === choice.id)!));
    this.draft.chosen.set(label, { who: Who.Clinician, name: carried ? shown(choice, this.people(), null, this.blank()) : "" });
    this.settled(label);
    this.reveal(this.body.querySelector<HTMLElement>(`[data-voice="${CSS.escape(label)}"]`)!);
  }

  /** Scrolls the drawer's body so this field is in view, clear of its edges. */
  private reveal(one: HTMLElement): void {
    const box = this.body.getBoundingClientRect();
    const at = one.getBoundingClientRect();
    if (at.bottom > box.bottom) this.body.scrollTop += at.bottom - box.bottom + 8;
    else if (at.top < box.top) this.body.scrollTop -= box.top - at.top + 8;
  }

  private render(): void {
    this.body.innerHTML =
      this.voices.map((voice) => this.block(voice)).join("") +
      (this.sent ? "" : this.dated());
    this.settle();
  }

  /** Fitted once the drawer is laid out, so the lines are measured at its width. */
  private fitted(within: HTMLElement): void {
    for (const words of within.querySelectorAll<HTMLElement>(".rv-words")) fit(words);
  }

  /** The date and title a recording is kept under, set before it is sent. */
  private dated(): string {
    return (
      `<div class="ghead">Recording</div>` +
      `<div class="row side"><div class="rmain"><div class="r1 rtitle">Date</div></div>` +
      `<input class="rwhen said" type="date" data-name="date" aria-label="Date" ` +
      `value="${esc(this.draft.date)}"></div>` +
      `<div class="row side"><div class="rmain"><div class="r1 rtitle">Title</div></div>` +
      `${titleField(this.draft.title)}</div>`
    );
  }

  /** The one speaker that changed, drawn again where it stands. */
  private redraw(label: string): void {
    const voice = this.voices.find((one) => one.label === label)!;
    this.body.querySelector(`[data-for="${CSS.escape(label)}"]`)!.outerHTML = this.block(voice);
    this.fitted(this.body.querySelector<HTMLElement>(`[data-for="${CSS.escape(label)}"]`)!);
    this.settle();
  }

  private settle(): void {
    this.make.disabled = !ready(this.voices.map((voice) => voice.label), this.draft.chosen);
  }

  /** The recording as a chat thread, opened at this speaker's first turn:
   * theirs are the filled bubbles on a person's own side, everyone else's on
   * the other, each under the name chosen for them so far. */
  private hear(label: string): void {
    const called = (one: string) => {
      const choice = this.draft.chosen.get(one);
      return choice ? shown(choice, this.people(), this.own(), this.blank()) : `Speaker ${one}`;
    };
    const lines = this.said.map(
      (one): Spoken => ({
        speaker_name: called(one.speaker),
        speaker_type: this.draft.chosen.get(one.speaker)?.who === Who.Clinician ? SpeakerType.Expert : SpeakerType.Subject,
        text: one.text,
      }),
    );
    const theirs = new Set(lines.filter((_, i) => this.said[i].speaker === label));
    this.thread.show(threadSheet(called(label), null, lines, (line) => (theirs.has(line) ? Role.User : Role.Coach)));
    const view = this.thread.panel.querySelector<HTMLElement>(".rc-thread")!;
    const first = view.querySelector<HTMLElement>(".spk.user")!;
    // to the middle of the gap above that speaker's name, so nothing of the statement before shows
    const before = first.previousElementSibling?.getBoundingClientRect().bottom ?? first.getBoundingClientRect().top;
    view.scrollTop += (before + first.getBoundingClientRect().top) / 2 - view.getBoundingClientRect().top;
    dragScroll(view);
  }

  /** Raises the pick-list for one speaker. */
  private offer(label: string): void {
    this.picking = label;
    this.resume = false;
    const voice = this.voices.find((one) => one.label === label)!;
    this.list.show(
      pickList(voice, this.draft.chosen.get(label), this.people(), this.own(), this.held(), this.blank(), offeredNames(this.draft, this.people())),
    );
    dragScroll(this.list.panel.querySelector<HTMLElement>(".rv-who")!);
  }

  /** The name form, holding what was typed in the search when it found
   * nobody: its first word the first name, the rest the last. Or, for a
   * nameless person in the diagram, their name, empty. */
  private form(own: number | null = null): void {
    this.naming = own;
    const [first = "", ...rest] = own === null ? (this.unmatched() || this.held()).split(/\s+/) : [];
    this.list.show(
      `${closeX()}<div class="cf-t">${formTitle(own, this.own())}</div>` +
        field("name", "First name", first) +
        field("last", "Last name", rest.join(" ")) +
        `<div class="cf-btns"><button class="cf-go" type="button" data-act="${own === null ? Act.Add : Act.Own}">` +
        `${own === null ? "Add" : "Save"}</button>` +
        `<button class="cf-no" type="button" data-act="${Act.Back}">Back</button></div>`,
    );
    this.addable();
    this.list.panel.querySelector<HTMLInputElement>("input")!.focus({ preventScroll: true });
  }

  /** The clinician's name, to type or change; nobody is added for them. */
  private clinicianForm(): void {
    const choice = this.draft.chosen.get(this.picking);
    this.list.show(
      `${closeX()}<div class="cf-t">${CLINICIAN}'s name</div>` +
        field("name", "Name (optional)", choice?.who === Who.Clinician ? choice.name : "") +
        `<div class="cf-btns"><button class="cf-go" type="button" data-act="${Act.Clinic}">Save</button>` +
        `<button class="cf-no" type="button" data-act="${Act.Back}">Back</button></div>`,
    );
    this.list.panel.querySelector<HTMLInputElement>("input")!.focus({ preventScroll: true });
  }

  /** What was typed in the search when it found nobody, or nothing. */
  private unmatched(): string {
    const query = this.list.panel.querySelector<HTMLInputElement>('input[type="search"]')!.value.trim();
    const found = [...this.list.panel.querySelectorAll<HTMLElement>("[data-name]")].some((one) => !one.hidden);
    return found ? "" : query;
  }

  private addable(): void {
    const go = this.list.panel.querySelector<HTMLButtonElement>(".cf-go")!;
    // the clinician may go by no name
    if (go.dataset.act !== Act.Clinic) go.disabled = !this.typed("name");
  }

  private typed(name: string): string {
    return this.list.panel.querySelector<HTMLInputElement>(`[data-f="${name}"]`)?.value.trim() ?? "";
  }

  private answer(picked: HTMLElement): void {
    const label = this.picking;
    if (picked.dataset.heard) return this.set(label, newNamed(picked.dataset.heard));
    if (picked.dataset.person) {
      const id = Number(picked.dataset.person);
      if (this.blank()(this.people().find((one) => one.id === id)!)) return this.form(id);
      return this.set(label, { who: Who.Person, id });
    }
    const act = picked.dataset.act as Act;
    if (act === Act.New) return this.form();
    if (act === Act.Clinician) return this.set(label, this.draft.chosen.get(label)!);
    if (act === Act.Naming) return this.clinicianForm();
    if (act === Act.Clinic) return this.set(label, { who: Who.Clinician, name: this.typed("name") });
    if (act === Act.Own) return void this.rename(label);
    if (act === Act.Back) {
      if (!this.resume) return this.offer(label);
      this.resume = false;
      return this.list.lower();
    }
    this.set(label, { who: Who.New, name: this.typed("name"), last: this.typed("last") });
  }

  /** The nameless person takes the name typed; nobody is added. */
  private async rename(label: string): Promise<void> {
    const id = this.naming!;
    try {
      await api.savePerson(id, { name: this.typed("name"), last_name: this.typed("last") || null }, store.id()!);
    } catch (error) {
      return toast(api.whatFailed(error), true);
    }
    given(this.draft, id);
    await store.refresh(Part.Record);
    this.set(label, { who: Who.Person, id });
    if (this.resume) {
      this.resume = false;
      await this.save();
    }
  }

  /** A person or someone new chosen for a clinician unticks Clinician by itself. */
  private set(label: string, choice: Choice): void {
    if (choice.who !== Who.Clinician) this.unticked.delete(label);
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
    // over a sent recording's thread, which stilled it when it went up
    this.scrim.inert = this.sheet.inert = false;
    this.sheet.parentElement!.append(this.scrim, this.sheet);
    this.scrim.hidden = false;
    this.sheet.hidden = false;
    void this.sheet.offsetWidth;
    this.scrim.classList.add("in");
    this.sheet.classList.add("in");
  }

  /** Down with everything over it: its recording is no longer here. */
  drop(): void {
    this.list.lower();
    this.thread.lower();
    this.lower();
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
