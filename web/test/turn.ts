import { SpeakerType, type Turn } from "../src/spoken";

export const turn = (
  speaker_id: number,
  speaker_name: string,
  speaker_type: SpeakerType,
  speaker_person_id: number | null,
  text: string,
): Turn => ({ speaker_id, speaker_name, speaker_type, speaker_person_id, text });
