import * as api from "./api";
import { esc, isCoder } from "./dom";
import { Place } from "./place";
import { TaskKind, type FinishedTask, type Task, type Tasks } from "./types";

/** The coder's one task. One card, one button, and under it a faint record of
 * what is already finished — never a list to choose from (R-0265). What to
 * code comes from what Patrick put on the agenda. */

export interface TaskHandlers {
  /** Start this task: the conversation opens as the coding screen. */
  onStart(task: Task): void;
  /** A finished task whose cut the room has ratified opens what the meeting
   * produced (R-0275). */
  onResult(cutId: number): void;
}

/** The task card's one button; Next meeting draws the same one for an open
 * vote (R-0999). */
export function taskButton(kind: TaskKind, cut: number, ready: boolean): string {
  return (
    `<button class="addbtn" type="button" data-cut="${cut}"${ready ? "" : " disabled"}>` +
    `${kind === TaskKind.Vote ? "vote" : "start"}</button>`
  );
}

/** The meeting a task is for, which is what the title row says. */
export function beforeMeeting(task: Task | null): string {
  if (!task?.meeting_date) return "Your task";
  const when = new Date(`${task.meeting_date}T00:00:00`);
  return `Before ${when.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  })}`;
}

/** Whether this reader takes part in the coding work at all: only a user with
 * the auditor role does, Patrick included (R-0311). A professional licence is
 * not a coding role. */
export const CODER = isCoder();

/** The task card opens over the chat once per cut: the first time a coder
 * opens the app with a cut they have not seen, which is then noted so the
 * next open lands on the chat. */
export async function cardDue(): Promise<boolean> {
  const [found, prefs] = await Promise.all([api.tasks(), api.preferences()]);
  if (!found.task || found.task.cut_id === prefs.task_card_seen) return false;
  await api.setPreferences({ task_card_seen: found.task.cut_id });
  return true;
}

/** Where a coder's first load of the app opens: on the task card once per
 * cut, and for a cut already seen never on it again, so a reload onto the
 * card's own address lands on the chat (R-0944). Any other address stays
 * where it opened. */
export async function landing(place: Place | undefined): Promise<Place | undefined> {
  if (!CODER || (place !== Place.Chat && place !== Place.Task)) return place;
  return (await cardDue()) ? Place.Task : Place.Chat;
}

const CHECK = "&#10003;";

/** What a coder reads above the start button until they tap Got it, so
 * nobody has to be told what the task is or how to do it. Kept per person
 * rather than per browser. */
const HOW_IT_WORKS: { line: string; examples?: string[] }[] = [
  { line: "A cut is the part of one conversation Patrick put on the agenda for the next meeting." },
  {
    line: "Tap a line of it and type what that line tells you happened: who, what changed, and when. For example:",
    examples: [
      "Steve had a symptom shift up in May 1997",
      "Martha and John separated in June 2006",
      "Steve moved toward his father sometime around 2003",
      "Ann was born to Martha and John on 3 March 1990",
    ],
  },
  { line: "The app writes what you type onto the family diagram for you." },
  { line: "When you are finished, tap Done, then Submit for the meeting, before the meeting day." },
];

const HELP =
  `<div class="r2" data-help>How this works</div><div data-help>` +
  HOW_IT_WORKS.map(
    ({ line, examples }, at) =>
      `<p class="cta-p">${at + 1}. ${esc(line)}</p>` +
      (examples
        ? `<ul class="hs-steps">${examples.map((one) => `<li>${esc(one)}</li>`).join("")}</ul>`
        : ""),
  ).join("") +
  `</div><button class="donebtn" type="button" data-help>Got it</button>`;

/** One task already finished. A cut the room has ratified opens what the
 * meeting produced, so that row is a way in and reads like one; a cut still
 * waiting on the room is only a record and stays faint (R-0275, R-0344). */
export function finishedRow(one: FinishedTask): string {
  const opens = one.ratified
    ? ` data-result="${one.cut_id}"` +
      ` role="button" tabindex="0" class="plrow done opens"`
    : ` class="plrow done"`;
  return (
    `<div${opens}><span class="ck">${CHECK}</span>` +
    `<div class="pm"><div class="r1">${esc(one.title)}</div>` +
    `<div class="r2">${esc(one.detail)}</div></div>` +
    (one.ratified ? `<span class="sn-chev">&rsaquo;</span>` : "") +
    `</div>`
  );
}

export class OneTask {
  private task: Task | null = null;
  private help = false;

  constructor(
    private body: HTMLElement,
    private handlers: TaskHandlers,
  ) {
    this.body.addEventListener("click", (e) => {
      if ((e.target as Element).closest("button[data-help]")) {
        void this.gotIt();
        return;
      }
      const start = (e.target as Element).closest(".addbtn");
      if (start && this.task?.ready) {
        this.handlers.onStart(this.task);
        return;
      }
      const done = (e.target as Element).closest<HTMLElement>(".plrow.done");
      if (done?.dataset.result)
        this.handlers.onResult(Number(done.dataset.result));
    });
  }

  /** What the coder has to do now, and what they have already finished. */
  async load(): Promise<Tasks> {
    const [found, prefs] = await Promise.all([api.tasks(), api.preferences()]);
    this.task = found.task;
    this.help = prefs.how_it_works;
    this.render(found);
    return found;
  }

  showing(): Task | null {
    return this.task;
  }

  private async gotIt(): Promise<void> {
    this.help = false;
    for (const part of this.body.querySelectorAll("[data-help]")) part.remove();
    await api.setPreferences({ how_it_works: false });
  }

  private render(found: Tasks): void {
    this.body.innerHTML =
      (found.task ? this.card(found.task) : this.nothing()) +
      (found.done.length
        ? `<div class="plprog tkdone">done before</div>` +
          found.done.map(finishedRow).join("")
        : "");
  }

  private card(task: Task): string {
    const waiting = task.ready ? "" : " waiting";
    return (
      `<div class="row tkcard${waiting}">` +
      `<div class="r1">${esc(task.title)}</div>` +
      `<div class="r2">${esc(task.detail)}</div>` +
      (this.help && task.kind === TaskKind.Code ? HELP : "") +
      taskButton(task.kind, task.cut_id, task.ready) +
      `</div>`
    );
  }

  private nothing(): string {
    return `<div class="none">Nothing is on the agenda to code yet.</div>`;
  }
}
