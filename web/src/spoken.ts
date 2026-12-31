import { closeX, esc } from "./dom";
import { when } from "./rows";
import { DatePrecision, Role } from "./types";

/** Who a speaker in a recording is: the clinician, or anyone else. Mirrors
 * the server's speaker type. */
export enum SpeakerType {
  Expert = "expert",
  Subject = "subject",
}

/** One turn of talk in a recording, under its speaker's name. */
export interface Spoken {
  speaker_name: string;
  speaker_type: SpeakerType;
  text: string;
}

/** A turn of a sent recording: which of its speakers said it, and the person
 * in the diagram that speaker is, if any. */
export interface Turn extends Spoken {
  speaker_id: number;
  speaker_person_id: number | null;
}

/** The clinician's turns sit on the coach's side of the thread, everyone
 * else's on the other (R-1017). */
export const sideOf = (type: SpeakerType): Role => (type === SpeakerType.Expert ? Role.Coach : Role.User);

/** A recording's thread is never all on one side: the clinicians on the
 * coach's side; with none, the person the diagram is about on a person's own
 * side; with neither, the first speaker on the coach's side; and everyone
 * else opposite. */
export function sidesOf(lines: Turn[], about: number | null): (line: Turn) => Role {
  if (lines.some((line) => line.speaker_type === SpeakerType.Expert)) return (line) => sideOf(line.speaker_type);
  if (about !== null && lines.some((line) => line.speaker_person_id === about))
    return (line) => (line.speaker_person_id === about ? Role.User : Role.Coach);
  const first = lines[0]?.speaker_id;
  return (line) => (line.speaker_id === first ? Role.Coach : Role.User);
}

/** A speaker's name over their bubble, on the bubble's side: the one label the
 * recording's drawer and the coders' screens share (R-1017, R-1018). */
export const nameLabel = (name: string, side: Role, attrs = ""): string =>
  `<div class="spk ${side}"${attrs}>${esc(name)}</div>`;

/** A recorded turn: the speaker's name, then the words in the chat's bubble
 * as plain text, never read as the coach's markup. */
export const spokenBubble = (line: Spoken, attrs = "", side = sideOf(line.speaker_type)): string => {
  return nameLabel(line.speaker_name, side, attrs) + `<div class="bub ${side}"${attrs}>${esc(line.text)}</div>`;
};

/** The drawer a sent recording's title opens: its title, the day it was
 * recorded, and the recording as a chat thread from its first turn
 * (R-1017). `side` puts one speaker's turns apart from the rest. */
export const threadSheet = <T extends Spoken>(
  title: string,
  date: string | null,
  lines: T[],
  side: (line: T) => Role,
  head = "",
): string =>
  `${closeX()}<div class="cf-t">${esc(title)}</div>` +
  (date || head
    ? `<div class="rc-vals">${date ? `<span class="rc-v">${esc(when(date, DatePrecision.Day))}</span>` : ""}${head}</div>`
    : "") +
  `<div class="chat rc-thread">${lines.map((line) => spokenBubble(line, "", side(line))).join("")}</div>`;
