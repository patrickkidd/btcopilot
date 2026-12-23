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

/** The clinician's turns sit on the coach's side of the thread, everyone
 * else's on the other (R-1017). */
export const sideOf = (type: SpeakerType): Role => (type === SpeakerType.Expert ? Role.Coach : Role.User);

/** A speaker's name over their bubble, on the bubble's side: the one label the
 * recording's drawer and the coders' screens share (R-1017, R-1018). */
export const nameLabel = (name: string, side: Role, attrs = ""): string =>
  `<div class="spk ${side}"${attrs}>${esc(name)}</div>`;

/** A recorded turn: the speaker's name, then the words in the chat's bubble
 * as plain text, never read as the coach's markup. */
export const spokenBubble = (line: Spoken, attrs = ""): string => {
  const side = sideOf(line.speaker_type);
  return nameLabel(line.speaker_name, side, attrs) + `<div class="bub ${side}"${attrs}>${esc(line.text)}</div>`;
};

/** The drawer a sent recording's title opens: its title, the day it was
 * recorded, and the recording as a chat thread from its first turn
 * (R-1017). */
export const threadSheet = (title: string, date: string | null, lines: Spoken[]): string =>
  `${closeX()}<div class="cf-t">${esc(title)}</div>` +
  (date ? `<div class="rc-vals"><span class="rc-v">${esc(when(date, DatePrecision.Day))}</span></div>` : "") +
  `<div class="chat rc-thread">${lines.map((line) => spokenBubble(line)).join("")}</div>`;
