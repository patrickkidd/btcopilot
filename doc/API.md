# Companion API (phase 2)

Everything is under `/personal`, behind the training-app login, on the user's
own free diagram. Writes need the CSRF token from the page's
`<meta name="csrf-token">` in `X-CSRFToken`. A rejected value returns 400 with a
plain-text reason; a write the record refuses returns 400 with the rule in plain
words for the person editing (no ids, no field names), while the coach gets the
same rule in its own words. Another user's resource returns 404. Every answer
carries `X-Request-Id`, the id every server log line written while serving it
names; a proxy's own error page has none.

## Chat and sessions (a session is a `Discussion`)

| | |
|---|---|
| `POST /chat` | `{statement, time_zone?, turn_id?}` into the family's current sitting: the session last spoken in, or a new one once its last statement is 12 hours old. `time_zone` is the browser's IANA zone name (`America/Anchorage`); the coach's "today", the follow-up date check and the day a question was asked on are worked out in it, so an evening in Alaska is not already tomorrow. A known zone is kept on the user's row whenever it changes, and that kept zone is the day for a turn with none (a resumed one), the coach's agreed follow-ups and when they are sent. Left out with none kept, or a name the server does not know, the day is UTC; stored times stay UTC (R-0760) |
| `GET /statements` | the family's one thread across its sessions, 50 statements at a time, oldest first; `?before=<statement id>` reads the page just older. Each carries `session_id`; a session's first statement carries `sitting: {id, started, previous_started}`, the last being when the sitting before it started, or null for the first. Each also carries `attachment_name` and `attachment_text`, the file attached to the person's words and the text read from it, or null (R-0830), and `feedback`, the number of shadow replies its turn has on a coach reply, 0 on the user's words and on a reply made with Conversation Feedback off, and `stopped`, true on the user's words whose turn was ended with Stop, with `conflict`, why that turn's edits stayed in the record, or null when they were taken back (R-0636), and `recording_session_id`, the id of the recording's own session on the message that carried a recording, null on every other statement (R-1017). A recording's session never shows in the thread itself |
| `POST /sessions/<id>/statements` | `{statement, time_zone?, turn_id?}` into a named session |
| `turn_id` on either send | 32 lowercase hex characters the page makes once per message and sends again on every try again of it; with none the server makes one. A send whose `turn_id` already holds the person's words in that session stores nothing: it answers 202 with that statement and turn as they stand, and a turn that failed or was lost goes on as `POST /turns/<id>/resume` would. A `turn_id` of another session is 400; a second send while the first still holds the session and has not stored the words is 409, and its try again gets the stored words (R-0182, R-0477) |
| `POST /chat` and `POST /sessions/<id>/statements` with a file | the same, sent as `multipart/form-data` with the fields `statement`, `time_zone` (optional), `turn_id` (optional) and `file` (optional, one file). Read kinds, by the file name's ending: PDF (`.pdf`), JPEG (`.jpg`, `.jpeg`), PNG (`.png`), HEIC (`.heic`, `.heif`), text (`.txt`, `.text`), Markdown (`.md`, `.markdown`). Text and Markdown must be UTF-8 and are their own text, stored with the words before the 202. A photo or a PDF is read on the worker, where the coach's turns run, after the 202: the request checks the file, stores the statement with `attachment_name` and `attachment_text: null`, leaves the file's bytes in the queue's Redis under the turn's key for one hour at most, and queues the turn; the worker reads the file first (a photo by one model call, a PDF by one call per 25 pages with the texts joined, charged to the person), writes `attachment_text`, deletes the bytes, and only then runs the coach's turn, so the coach never answers without the text. The file is not kept: the person's statement keeps `attachment_name` and `attachment_text`, and the coach reads the text after the words, marked "From the file <name> (enter every person and every dated event in it, births too, before you reply):" (R-0828, R-0829, R-0830). Refusals, each with the words as the body: 415 "The app reads PDF, JPEG, PNG, HEIC, text and Markdown files; this file is none of those."; 415 "The app could not open that file." (a broken PDF or photo, or text that is not UTF-8); 413 "That file is over 20 MB; the app reads files up to 20 MB." (the model's 32 MB request limit, once the file is encoded); 413 "That PDF has more than 100 pages; the app reads up to 100." Nothing is stored or spent on a refusal. The 202 answer carries `attachment_name`, `attachment_text` and `recording_session_id` (the recording's own session on a send that carried a recording, the same on a try again, else null; R-1017) beside `turn_id`, `discussion_id` and `statement_id` (null with no file; `attachment_text` null for a photo or PDF until the worker has read it, when `GET /statements` carries it). A file may go with no words: `statement` is then empty and the coach reads the file alone. A read that fails on the worker stores no text and runs no coach turn: the turn's stream ends in a `failed` event whose `message` is why, the statement reads `unfinished: true` with the same words as `failure`, the session takes the next message, and the words are: "That file holds more than the app can read in one go; send it in parts." for a part of a PDF whose text runs past one call's output limit (no cut text is kept); "The app could not read that file." for a read the model declines, answers with nothing, or breaks on; "The app no longer has that file; send it again." when the hour took the bytes before the worker read them. `POST /turns/<id>/resume` on such a turn reads the file again while its bytes are still held, then runs the turn |
| `POST /chat` and `POST /sessions/<id>/statements` with a recording | the same `multipart/form-data`, with the field `recording`, the id of a row of `unsent_recordings` (below) whose transcript is done, in place of `file`. Who each speaker is, the title and the date are the row's own `voices`, `title` and `recorded_on`, set by `PATCH /recordings/<id>` before the send: `voices` is JSON, each speaker label to `{person_id}`, a person in the diagram, one made before the send included, or `{clinician: true, name?}`, a clinician, under the name given or "The clinician" without one; every label in the transcript is named, any mix, any number of clinicians or none; someone the diagram leaves out is first added as a new person by the page and sent by `person_id` (R-1028, R-1029). The server reads the row's stored utterances and writes their text, stored exactly where a text file's is: the statement's `attachment_name` is the title and `attachment_text` the text, before the 202, with no read call and nothing held in Redis; from there the turn is a text file's, the same words to the coach, the same split into parts, the same checks against duplicates (R-1011, R-1016). The text: `Recording: <title>`, then `Recorded on <12 October 2026>.`, then `Speakers: <the names, comma-separated, in the order they first speak>.`, a blank line, then each turn of talk as the speaker's name on one line and the words on the next, a blank line between turns, one speaker's consecutive utterances joined into one turn. A person carries their full name from the diagram, a clinician the name given or "The clinician" (R-1008, R-1009, R-1010, R-1029). The row is deleted in the one commit that stores the statement and the recording's session, so a sent recording never comes back as an unsent one; then the row's audio, every part of it, is deleted from disk and the transcript is deleted at AssemblyAI; a delete that fails is not the person's error and is written to the observations table, and nothing of the audio is kept after the send. One row of kind `import` in the observations table records the title, the length and who each speaker was said to be. In the same commit as the statement, the recording is also kept as a session of its own (a `discussions` row of kind `recording` on the same diagram for the same user, `title` the title, `discussion_date` the date, no chat speakers, `sent_in_statement_id` the statement): one `speakers` row per speaker label (`name` as in the text, `person_id` the person when the speaker was said to be one, `type` `expert` for the clinician and `subject` for everyone else, people the diagram leaves out included), and one `statements` row per turn of talk, in order, with its speaker and no turn id; the text the coach reads and these rows are built from the same turns. The coach still reads the recording once, as the statement's attachment; the recording's session is no conversation with the coach and never reaches the chat thread, the sessions list or its counts, the coach's history, search or crisis check, the case report, questions, clusters, the observer, proactive messages, the catch-up commands, emails, the side-by-side models or the admin flow reports (R-1017). A try again with the same `turn_id` stores nothing twice. Refusals: 404 for a row that is not the user's or not on this diagram; 410 "That recording expired on <date>." for an expired row; 409 "That recording is not transcribed yet." until the row's state is `transcribed`; 400 for a speaker left unnamed, a `person_id` not in the diagram, a person whose first and last name are both empty ("Person <id> in the diagram has no name"; the placeholder "User" is a name), or no title or date |
| `unsent_recordings` | a recording kept on the server from its first second until it is sent, so no crash of the page, the phone or the server loses it (R-1022; the rulings of 2026-12-30). One row per recording a person has not sent: `id`, `user_id` (who made it), `diagram_id` (the diagram it is for), `state` (`recording`, `stopped`, `transcribing`, `transcribed`, `failed`, `expired`), `file_name` (a picked file's own name; null for one recorded in the app), `audio_path` (its audio's first part, relative to the recordings folder, the setting `RECORDINGS_DIR`, by default `instance/recordings`; each later part is a file beside it, named after it; while the answer to a transcript request is awaited or was lost, a file `<recording>.asked` beside them holds the address of the upload at AssemblyAI, by which the next Stop finds that transcript instead of paying for a second; a new request replaces the address, and the file goes once the transcript's id is stored, and with the parts when the recording is sent, removed or expired), `pieces_held` (how many numbered pieces it holds, all parts together), `bytes` (how many bytes it holds, all parts together), `seconds` (its length: the running time the page sends, then AssemblyAI's), `transcript_id` (its transcript at AssemblyAI, once stopped), `utterances` (`[{speaker, text}]` once transcribed), `voices` (who each speaker is so far, the send's shape), `title`, `recorded_on` (`YYYY-MM-DD`), `created_at`, `updated_at` (the last write; in state `stopped`, when the join or the sending to AssemblyAI under way began), `expires_at` (30 days after it was made). Every route below answers the row as `{id, diagram_id, state, file_name, parts, pieces_held, bytes, bytes_left, seconds, price, utterances, voices, title, recorded_on, created_at, updated_at, expires_at}`: `bytes_left` is what it may still take of 500 MB (500,000,000 bytes), all parts together; `parts` is `[{part, pieces_held, bytes}]`, oldest first, where a part is one unbroken run of a recorder and so a sound file of its own: `part` its number (1, 2, 3, ...), `pieces_held` how many numbered pieces of that part are held, with no gap, and `bytes` how many bytes of it. Every row has part 1, with no pieces until its first arrives, until it expires, when `parts` is `[]`; the last in the list is the newest, the only one that takes more sound. `parts` is worked out from the files, not stored in the row; `price` is what its transcription cost in US dollars, a number once `transcribed` and null in every other state; `created_at`, `updated_at` (the time it was made, until something is written) and `expires_at` carry their zone, UTC (`2026-12-30T02:50:00+00:00`). A row answers only to the user who made it (404 for anyone else), and every write is refused on a diagram the user may only read (403). It replaces the transcription routes and the map of uploads to transcripts that was held in Redis |
| `POST /recordings` | `{file_name?}`, at most 255 characters (400 for more), on the diagram the app is on (`?diagram_id=` another): a new row in state `recording`, with no audio, answered 201 |
| `POST /recordings/<id>/parts` | no body: starts a new part of the recording, for a recorder that starts again after the page or the phone died ("Go on recording"), answered 201 with the row, the new part last in `parts`. From then on no earlier part takes more sound, so a page that still has the tail of the part cut off sends that first. Any device of the person may ask. Each request starts a part of its own, so two devices never write into one part; when no answer came the page asks again, and the part left with no sound is skipped at Stop. Only in state `recording`: otherwise 409, and 410 when expired |
| `PUT /recordings/<id>/audio/<n>?part=<part>` | the bytes of piece `n` of that part as the request body, `Content-Type: application/octet-stream`, at most 8,000,000 bytes, a larger one being refused unread with the same 413 as a recording too large, below; pieces are numbered 1, 2, 3, ... anew in each part, and without `part` it is part 1. Below, `pieces_held` is that part's own, in `parts`. Piece `pieces_held + 1` of the newest part is added to the end of that part and answered 200 with the row. A piece already held (`n <= pieces_held`), of any part, is answered 200 and changes nothing, whoever sends it: a page that sent a piece again because no answer came, or a second device or tab, never writes twice, and the bytes held are the first sender's. 409 with the row, and nothing added, for a piece past the next (`n > pieces_held + 1`), so the page sends from `pieces_held + 1`; for a piece not held of a part that is no longer the newest; and for a part that was never started. After a crash of the page or the phone the page reads the row and sends on from there. A piece that would take the recording, all parts together, past 500 MB is 413 "That recording is over 500 MB; the app takes recordings up to 500 MB." and nothing is added. Only in state `recording`: otherwise 409, and 410 "That recording expired on <date>." when expired |
| `PATCH /recordings/<id>` | any of `{state: "stopped", seconds, voices, title, recorded_on}`. A `title` over 255 characters is 400 "A recording's title is at most 255 characters" and nothing is changed. An empty object, `{}`, says the recording is still in someone's hands: in state `recording`, paused or not (the server knows no pause), it sets `updated_at` to now, changes nothing else and answers 200 with the row, so a page that reads `updated_at` sees it is not left alone. It is allowed in every state but `expired` (410) and never starts anything: in state `stopped` it changes nothing at all, `updated_at` included, and in `transcribing`, `transcribed` and `failed` only `updated_at` moves. `state: "stopped"` ends the recording: no more pieces, its audio as one file goes to AssemblyAI (a recording with sound in one part only is sent as that file, untouched; the parts of any other are first joined, below; the model `assemblyai-stt-3-7`, speakers told apart, filler words left out) and the state is `transcribing`; the answer comes once AssemblyAI has the audio, which takes minutes for a long recording, and until then the state is `stopped`. Sent again it starts nothing twice (R-1022): on a row `transcribing` or `transcribed`, or `stopped` for less than 10 minutes, it answers the row as it stands. A row still `stopped` 10 minutes after its `updated_at` was left by a server that died, and Stop sends its audio again. When the sending fails, or has not finished in 8 minutes, the answer is an error and the state is `failed`, always before the 10 minutes are up. On a `failed` row, whether the sending or the transcription failed, Stop clears the old transcript, `utterances` and `voices`, keeps `title` and `recorded_on`, and starts again from the audio held. The join: ffmpeg decodes every part that holds sound, in order, whatever device or format each came from, and encodes them again, one straight after the other with no gap between, as one Ogg file of Opus sound, mono, 48 kHz, 64 kbit/s. It has 8 minutes of its own before the sending's 8: the state is `stopped` throughout, and `updated_at` is set again when the sending begins, so the 10 minutes above count from there. A part that can be read only so far, such as a file cut off by a crash, gives what can be read of it. A part no sound can be read from is left out, and one `import` row in the observations table, outcome "part not read", names the recording's id and the part. A join that fails, or in which no part gives any sound, answers an error and sets `failed`. The parts are kept as they came, so Stop on that row joins them again; they are deleted only when the recording is sent, removed or expired, and the joined file is deleted once it is sent on or the sending fails. `seconds` the running time the page counted, over all parts. `voices`, `title` and `recorded_on` are kept for the send and checked only at the send. 410 on an expired row |
| `GET /recordings/<id>` | the row. While it is `transcribing`, the read asks AssemblyAI once (up to 30 seconds) and, when the transcript is done, stores its utterances and length, writes its one model-calls row (purpose `transcribe`, priced by the audio's length) and sets `transcribed`; AssemblyAI's error sets `failed`, and its words are written once to the observations table as an `import` row, outcome "not transcribed" (R-1022). When AssemblyAI no longer has the transcript, the read sends the audio held to it again by itself, once in the row's life, and answers when that is done, as Stop does (`stopped` meanwhile, then `transcribing`); a transcript lost again sets `failed`. So 410 on these routes only ever means an expired recording |
| `GET /recordings?diagram_id=<id>` | the user's own unsent rows on that diagram that hold sound, oldest first, expired ones included; a row with 0 `bytes`, such as one left by a `POST /recordings` whose answer was lost, is left out: what the page reads on load to bring each recording back into the message box, on every device of that person |
| `DELETE /recordings/<id>` | a recording removed before it was sent, or an expired one cleared: its audio, every part of it, is deleted from disk, its transcript at AssemblyAI (a delete that fails there is an `import` row, outcome "not deleted at AssemblyAI") and the row; 204 |
| Expiry | every day at 10:00 UTC, and once when Celery beat starts, a job deletes the audio, the AssemblyAI transcript, `utterances` and `voices` of every row past its `expires_at`, 30 days after it was made, and sets the state `expired`, deletes every row that still holds no sound a day after it was made, and deletes every file in the recordings folder that no row names (left by a server that died during a send); the row stays until the person removes it, so the message box can say the recording expired |
| `POST /recordings/voices` | `{utterances}`, from any user who may write to the diagram; answers `{voices, unnamed_person_ids, names_heard}`: `names_heard` every name said in the recording for someone present, each in the fullest form said ("Mr. John Hale"), leaving out a clinician already suggested as such and anyone only talked about, and only names whose words are in the transcript, `[]` when the call fails; `unnamed_person_ids` the ids of the diagram's people who have no name (first and last name both empty or only spaces, or the diagram's own person still under the placeholder "User" with no last name), and `voices` each speaker label in the order it first speaks, `[{label, said, suggestion}]`: `said` the first thing it said, and `suggestion`, never null, one of: a person in the diagram, `{who: "person", person_id, name}`, where `name` is the name heard for the speaker when that person has no name in the diagram, and null for every other person; the clinician, `{who: "clinician", person_id: null, name}`, the name heard (title included) or null; a new person under the name heard, `{who: "new_person", person_id: null, name}`; and, when the model gives nobody, its answer for the speaker is dropped, or the call fails, a new person under a stand-in name the server makes, `{who: "new_person", person_id: null, name: "Person 1", stand_in: true}`, numbered in the order the speakers first talk and taking the next numbers no person of the diagram is already named. `stand_in` is true only on a stand-in name and false on every other suggestion; it is what tells a stand-in from a name heard. A suggestion that rests on the transcript also carries `because`, the words it rests on, quoted exactly from the transcript, and `said_by`, the label of who said them; a stand-in carries both as null. A name is tied to a speaker when the transcript's own words do so (they say it of themself, are addressed by it, or are introduced by it). A suggestion may also be a guess: a name said for someone present that the words do not tie to one voice goes to the most likely voice left (the order people were introduced in against the order they first speak, how they refer to each other, who answers a question put to someone by role), as a person of the diagram when it matches one, else a new person; each name goes to one voice at most, and a voice left over gets a stand-in. `because` holds the words where the name was said and `said_by` the label of whoever said them, which for a guess or an introduction is another speaker; the server sets `said_by` to the speaker of the first line holding those words. A model answer whose quoted words are in no line of the transcript, or that names no person in the diagram, is dropped, so that speaker gets a stand-in (R-1008, R-1035). The suggestions come from one structured model call on the Gemini Flash model (`GEMINI_RESPONSE_MODEL`; on a Bedrock machine its stand-in), given the diagram's people (id, full name or "no name", what they are to the person) and who the user is in the diagram, written to the model-calls ledger with purpose `transcribe` and charged to the person's monthly tokens. When the model call fails, every suggestion is a stand-in, the answer is still 200, and a `turn_failed` row with reason "speaker suggestion: <error>" goes to the observations table (R-1022) |
| `GET /sessions` | the user's sessions on the family the app is on (`?diagram_id=` another readable one, or the one an admin is viewing, whose sessions are its owner's), most recently active first; `?all=true`, admins only (403 otherwise), is every session on every family, whoever had it, each with `family`, its family's name (every row carries `diagram_id`), which is what the meeting page puts one on the agenda from; `?words=` keeps those where something said carries every word, the coach's chat search, each with `match`, the newest line that does, chips shown as their words |
| `POST /sessions` | new empty session, 201 |
| `GET /sessions/<id>` | one session plus `statements: [{id, role, text}]`, role is `user` or `coach`. A recording's session (the `recording_session_id` of a thread statement) answers to whoever may read the message it was sent in, an admin viewing that diagram included, otherwise 404: its `title` and `date` (`YYYY-MM-DD`) are the recording's, each statement's `id` is its statement id, which a cut may start or end on (`POST /review/cuts`), and it also carries `unnamed_person_ids`, the ids of the diagram's people who have no name, by the same rule as `POST /recordings/voices`, and each statement also carries `speaker_id` (its row in the speakers table), `speaker_person_id` (the person in the diagram, or null), `speaker_name` and `speaker_type` (`expert` for a clinician, `subject` for everyone else), in the order spoken (R-1017). Delete and sending into it are 404, and so is a rename of its title; deleting the session that holds the message deletes the recording's session with it |
| `PATCH /sessions/<id>` | `{title}` on a session of the user's own; on a recording's session `{speakers: [{id, ...choice}]}`, from whoever may read the message it was sent in and may write to its diagram (403 for an admin viewing it; 404, as on `GET`, for anyone who may not read that message, a member with a read-only grant included): `id` a speaker of that session (400 otherwise), the choice a voice as the send takes it, `{person_id}` or `{clinician: true, name?}`. Each speaker's name, person and side are set as the send sets them, and the carrying message's `attachment_text` is written again from the session's own statements by the same rule; no coach turn runs and nothing in the diagram changes. A person whose first and last name are both empty is refused with 400 "Person <id> in the diagram has no name", and nothing of the request is kept. The answer is the session as `GET /sessions/<id>` returns it, `unnamed_person_ids` included, read after the change (R-1030, R-1035) |
| `POST /turns/<id>/stop` | 202 `{turn_id}`: asks the running turn to end; the worker checks before each model call and each tool call, writes no reply (the words typed out so far are dropped), takes the turn's edits back as one change, and runs no shadow replies. Its last event is done with `stopped: true`, `statement: null`, `statement_id` (the person's own message), `version` (the record's version after the edits were taken back), `views: []`, `events: []`, `turn_id`, `discussion_id`, `kind`, `session`, `release`; and `conflict` (a sentence) only when an edit had been changed since and the turn's edits were left in place. A turn already past its last call finishes as usual. A stopped turn does not count for the Conversation Feedback timer. 409 when the turn is not running (R-0636) |

A session reads `{id, title, summary, last_activity, message_count}`. The title
and summary are written by the coach after the first exchange and are editable
after that. A session is a sitting: nobody
opens, starts or switches one; the page shows one thread with a dated line where
each sitting starts, which adds the start time when the sitting before it started the same day, and the server starts the next sitting when the family has been
quiet 12 hours (`discussions.sitting`, which coach-first messages use too).

A chat reply reads `{statement, refs, discussion_id, session}`.

## Chips (`refs`)

`refs` is what the coach's reply pointed at, already stripped out of
`statement`. Empty when the reply pointed at nothing. Each entry carries
`kind`, `label`, and the fields for its kind:

| kind | payload |
|---|---|
| `chapter` | `cluster_id` |
| `events` | `event_ids` |
| `person` | `person_id` |
| `range` | `start`, `end` (ISO dates) |

References the diagram cannot aim at are dropped server-side, so every chip
resolves.

## Timeline

`GET /timeline` — unchanged, plus `addressed` (as on `GET /diagrams`, for the diagram it reads), plus `coded_in`: `{event id: {discussion_id,
statement_id}}` for events whose coding session is known, which is what "coded
in …" reads. Events never traced are absent.

Each entry of `asked_questions` also carries `case_report_card`: `main_guess`,
`what_brought`, `couple`, `own_part`, `choice`, `work_on`, `coach_guess` or null, the case report card the
coach put it on (R-0709, R-0732). One guess is on each card, the newest;
`work_on` and `coach_guess` hold up to three, in record order. A question is only ever on `own_part` or `choice`. And
`answer`: null, or the person's own message that answered the question,
`{kind: "statement", id, label, discussion_id, at, text}`, with `text` their
words (null once the session is gone); on the `own_part` question it is the
person's view of their own part (R-0708). The case report reads this same
`/timeline`.

`report_out_of_date`: null, or the newest change to a person, an event or a
pair-bond made after a case report card was last written:
`{change_id, at, sentence}`, the `diagram_changes` row id, its UTC time (ISO),
and one sentence naming it, such as "Ada's death in 2019 was added after the
coach wrote this report." or "The date of Ada's death in 2019 changed after the
coach wrote this report.", or "3 changes to the diagram since the coach wrote
this report." when there are several. One item in one turn is one change, and a
pair-bond written with an event is part of that event. A new guess or question
is no change. Each card keeps its own last write, so the coach writing one card
again leaves the report out of date while another card is older than the
change; the rewrite writes every card and clears it (R-0825, R-0826). A change
taken back counts for nothing, and a report the coach never wrote is never out of date (R-0827). The page keeps the
`change_id` the person last chose "Show the last report" on and offers the
sheet again only for a newer one (R-0826, R-0827).

## Case report

`GET /case-report-passages?diagram_id=` — the passages behind each card's book
button, `{key: [{text, by}]}`, read from `case-report/passages.json` in the
private corpus the way the theory pages are, and given only to a signed-in user
who may open the diagram; any other is a 404 (R-0692, R-0715). The keys are the
mockup's: `why`, `1` to `6`, `7a`, `9a`, `10`, `3s` and `order`.

`POST /case-report-rewrites?diagram_id=` — write every card the coach writes
again from the diagram as it stands: Executive Summary (`main_guess`), the
coach's guess, the couple (one statement on the person's own couple, its events as chips), own part, the choice and what to work on, in one model call in
the worker, given every event's words and notes (R-0825). 202 `{id, state: "running"}`; 409 while a rewrite of that
family's report is running, or when the family has no session yet; a read-only
diagram is refused as every write is.

`GET /case-report-rewrites/<id>` — `{id, state}`, `state` one of `running`,
`done`, `failed`. The rewrite is one model call, bounded by the model's own
time limit; one whose worker stopped reads `failed` within three minutes, so
polling always ends. A rewrite of a family the reader may not open,
or one older than an hour, is a 404. After `done`, read `/timeline` again: the
new guesses are on their cards, the guesses they replaced are on none, and
`report_out_of_date` is null. A card the coach could not fill keeps what it
had; the questions on the own part and choice cards and the person's own answer
stay. The model calls are charged to the person's monthly tokens like a coach
turn, and a refused tool call or a failed or refused rewrite is written to the
observations table.

## Preferences

`GET /preferences`, `PATCH /preferences` — one object: `speak`, `proactive`,
`mode`, `theme`, `bug_reports` (`ask` or `always`), `first_name`, `last_name`,
`birthdate`. PATCH takes any subset; an unknown key or a bad value is a 400.
`shadow_models` (the Conversation Feedback switch, a list of names from
`shadow_candidates`; empty is off; turning it on is auditors only, 403
otherwise; a name not in `shadow_candidates` is a 400) turns itself off 5 minutes after the latest of the coach's last
reply being written, the person's last vote (a pick saved with a choice) and
the switch going on [Oracle: R-0637]. `shadow_since` (UTC ISO time
it went on, null when off) is set by the server and is a 400 in a PATCH;
`shadow_expires_at` (UTC ISO time it turns off: 5 minutes after the latest of
those three, null when off) is read-only.
GET, PATCH and every coach turn turn an expired switch off and store that; a
turn sent more than 5 minutes after all three runs no shadow replies.
`shadow_candidates` is the admin setting `shadow_candidates` (set with
`flask admin coach-model shadows set`), `["sonnet"]` when unset; GET, PATCH
and every coach turn first drop from `shadow_models` any name no longer in it,
and turn the switch off when none is left [Oracle: R-0637].

## Reports

`POST /reports` — a bug or feedback the coach offered from the conversation and
the person answered on the page, one row in the reports table. It takes no CSRF
token, so only a post from this site is taken (403 otherwise); one sender (the
person, or a signed-out page's address) gets 20 an hour, then 429. `kind` is
`bug` or `feedback`, `status` is `sent` or `declined`, `release` is the app's
version; `address` (the screen), `turn_id` and `statement_id` (the coach's
reply that offered it) are optional. `diagram_id`, also optional, names the
diagram the report is about, as a coding screen names the coder's copy; one the
person cannot read is a 403; without it the report is on the diagram the app is
on. A report sent carries the offered `words`;
one declined, none. During the beta a declined bug is a 400. Any other field is a
400; answers `{"id"}` with 201. An
error in the page or the server is never a report: the page posts its own to
`/browser-errors` and the server's go to its log, and every answer's
`X-Request-Id` names the server's log lines for that request.

`POST /browser-errors` — an uncaught error or rejected promise in the page,
written as one log line `Browser error {json}` and never a row
(doc/MONITORING.md). Like `/reports` it takes no CSRF token, only a post from
this site, 20 an hour per sender (counted apart from reports), then 429.
`source` is `error` or `rejection`, `message` is required; `stack`, `address`
and `release` are optional; any other field is a 400. Answers 204.

## Account

`GET /account` — `email`, `sign_in_method`, `plan` (placeholder text until
Patrick sets the numbers), `diagrams` (`id`, `name`, `last_activity`, `free`),
`licenses` (`id`, `policy`, `status`). Sign out is the existing auth route.

| | |
|---|---|
| `GET /diagrams` | the diagrams the caller may write to, most recently active first, each with `addressed`: true when the person the diagram is about is on it (the page writes to them as "you"), false when nobody on it is (the page names them, as the case report does); `?user_id=` lists another person's, admins only (403 otherwise), with `current` still meaning the caller's own; a coder's coding copy of a case (a diagram a `review_codings` row points at) is internal and listed to no one, its owner included, and is reached from the coding pages [Oracle: R-0951] |
| `POST /diagrams` (JSON) | `{"name": "..."}` makes an empty diagram and puts the app on it; professionals only (404 otherwise); answers the diagram as `GET /diagrams` lists it, 201 |
| `POST /diagrams` (`multipart/form-data`) | makes a new diagram from a Family Diagram desktop file [Oracle: R-0899, R-0902, R-0905, R-0947]. Fields: `file`, either the bytes of `diagram.pickle` from inside the `.fd` folder or a `.zip` of the `.fd` folder, and `name`, the new diagram's name (the page sends the `.fd` folder's name without ".fd"). Anyone may make one, as with the JSON create; the owner's row on it names no person, since which person in the file the importer is, if any, is not known. A request over 20 MB, or a zip whose `diagram.pickle` is over 20 MB, is a 413. A file that is not a Family Diagram file, a zip that is damaged or locked with a password, or one saved by a desktop version too old ("open it in the current desktop app and save it again", R-0914), is a 400 with one plain sentence as the response text, and nothing is kept. Otherwise the request itself builds the diagram from the file as it stands, with no model call, checking each person, pair-bond, event and relationship line on its own: one with no id, an id another item has, no kind, a kind the app has no word for, or that names a person who did not come in is skipped by itself, and a person the record's rules refuse is skipped with every pair-bond and event that names them [Oracle: R-0947]. A shift the file codes nothing for comes in as a noted event, an event's whole description is its title however long, and an item the record's rules still refuse is left out, with a question about it kept for the coach to ask later (held, in the diagram's questions) [Oracle: R-0906, R-0907]. It saves the diagram as one change-log turn, puts the app on it (the user's current diagram), and answers 201 with the diagram as `GET /diagrams` lists one plus `"imported": {"people": N, "events": N, "pair_bonds": N, "failed": [{"kind": "person" | "pair_bond" | "event", "id": file id or null, "label": "Event 'Moved to Denver' (2019)", "reason": "It has no kind."}], "note": "Your file is in: …", "primary": [person ids]}`. The counts and `failed` are the import's report, kept as the `detail` of the import's `import` row in the observations table. `note` is the same report in words (the counts, then "One part of the file could not come in:" and one "<label> was skipped. <reason>" line per skipped object), which the request also writes into the new diagram's chat as an ordinary coach message (a statement of kind `turn` from the coach's speaker, in a new session) and which the page's sheet after the import shows [Oracle: R-0947]; and the import record the worker mails is written by this request from the same build. `primary` is every person the file marks primary, in file order, by their ids in the new diagram (the diagram itself marks one only when the file marks exactly one). `coding_cost` is `{"low": dollars, "high": dollars}` for the one coach turn the "should the coach code it" question's Yes starts, on the user's coach model. High is the diagram's noted events and shifts with no code for what moved, times $0.016, measured on 2026-10-24 as the coach's first coding pass over a clinic case: $1.23 without prompt caching for 78 such events.
Low is the median cost of that model's coach turns over the last 30 days (with 20 or more of its calls; with fewer, the model's prices on this diagram's coach prompt and the median output of any coach call in those 30 days), never above high. The worker then emails the import record, every field of the file and every choice made, each left-out item with its question; the diagram's clusters are grouped once the person says who the case is about (`PATCH /diagrams/<id>/access` or a primary pick) |
| `DELETE /diagrams/<id>` | the owner deletes one of their diagrams [Oracle: R-0904, R-0908]: it is hidden (its `deleted_at` is set) and nothing is removed, and every user the app was on it goes back to their personal diagram. 204. Not the owner, no such diagram, or one already deleted: 404. The personal diagram (`free`): 400 with the words "Your personal diagram cannot be deleted." Every read the app does skips a deleted diagram: `GET /diagrams`, `GET /account`, `select` and `?diagram_id=` answer 404 for one; the admin commands still list it, marked hidden |
| `GET /diagrams/<id>/events` | a server-sent-events stream of every write to that diagram, from every writer and every process: the person's edits, the coach's tool calls, the worker's cluster grouping and case report, an import, an undo [Oracle: R-0933]. Anyone who may open the diagram (its owner, a granted user, an admin viewing it); anyone else, or a deleted diagram, gets 404. Each event is `{"type": "record_patch", "deltas": [{item_kind, item_id, field, before, after}, ...], "turn_id", "author", "version"}`, the deltas the change log holds for that write and the diagram's version after it; its SSE `id` is `<epoch>-<seq>`. Without `Last-Event-ID` the stream first sends `{"type": "ready"}` with the current id and then every write after it, so a reconnect always has an id to replay from; a `ready` event may also arrive among replayed writes and changes nothing. With one, it first replays every write after it; when that id is from a log that has since expired or been replaced (the log keeps a diagram's writes for an hour after its last one), the first event is `{"type": "reload"}` with the current id, and the page reads the whole diagram again before applying what follows. A comment line is sent every 15 seconds of quiet. The per-turn stream keeps its own `record_patch` events, so a write can arrive on both; applying one twice changes nothing, since each carries its `after` |
| `PATCH /diagrams/<id>/access` | `{"person_id": <id or null>}` sets who the signed-in user is on that diagram, on their own row in `access_rights`: a person in it, or no one (null). The owner, or anyone with a row on it; the owner's row is made when it has none. Anyone else, or a deleted diagram: 404. A person not in the diagram: 400 with the words "That person is not in this diagram." Answers 200 with the diagram as `GET /diagrams` lists it, `person_id` included; the person named is also marked the one the diagram is about, in the same request, with the mark taken off everyone else (one change, by the user); with a person set the coach speaks to that person |
| `POST /diagrams/<id>/select` | puts the app on that diagram and answers it with `access` (`own`, `shared`, `admin-view`) and `owner` (the owner's full name, or email) and `owner_name` (the owner's first name, null when the account has none, which the case report's header shows); an admin may open anyone's diagram as `admin-view`, which writes no row in `access_rights`; anyone else gets 404 for a diagram they cannot write to |
| `admin-view` | the admin reads the diagram, its timeline and its owner's sessions (`/statements`, `/sessions`, `/sessions/<id>`); every write on it (a turn, a session, a note, a record edit, a question, a play, a rename or delete) is a 403 with the words "this diagram is open read-only", and nothing is written; selecting one of the admin's own diagrams ends it |
| `GET /users?q=` | admins only (403 otherwise): up to 20 people whose email or full name contains the words, any case, each `id`, `username`, `name`; fewer than two letters is a 400 |

## Notifications

| | |
|---|---|
| `GET /notifications` | the signed-in person's unread rows of every kind, newest first, as a bare array; `?all=true` adds the opened ones. Each call first makes a row, channel `app`, for every running notice meant for them that they have none for: one whose audience they joined after it was sent |
| `PATCH /notifications/<id>` | `{"opened": true}` only, for opening and for dismissing alike; the first stamp counts; answers the row |
| `GET /push-subscriptions`, `POST /push-subscriptions` | the server's public key with this person's browsers; a browser's own subscription, 201 |

A row reads `{id, kind, channel, title, body, link, statement_id,
discussion_id, cut_id, created_at, opened_at}`. `kind` is `coach`, `task`,
`reminder` or `notice`. `channel` is `push`, `email`, or `app` for a notice sent
nowhere but this list. A notice carries its own `title`, `body` and `link`; any
other kind carries the push's title, a null body, and the link `task` for a task
or reminder, null for a coach message, which opens its thread at
`statement_id`. `link` is one of the fixed screens `account`, `coach_settings`,
`task` or `agenda`, or any address in the app starting with `/app/` (the address
table is in [SCREENS.md](SCREENS.md#addresses)), or null. The notices table keeps
it as text with a check that it is one or the other, and `flask admin notice send
--link` refuses an address the app does not have.

`flask admin notice send` writes a notice and sends it at once to everyone it
is for, each getting their own row: a push to every browser the person
subscribed, with the notice's title as its words under the kind `notice`, which
is its own tag, so it neither replaces nor waits on a coach message; with no
browser, an email only when the command was given `--email`; otherwise nothing
leaves the app. Someone who joins the audience later gets their row on their
next open, in the app only.
The body may carry `**bold**`, `_italics_`, `[words](https://…)` or `[words](/path)` links that open in a new tab, and line breaks; the app shows anything else as written, never as HTML.

## People

`POST /people`, `PATCH /people/<id>`, `DELETE /people/<id>` (204), each a change by the user. The body carries `name`, `last_name`, `gender`, `notes`, `parents` and, on a PATCH, `primary`: `{"primary": true}` makes that person the one the diagram is about and takes the mark off everyone else in the same change; `false` is a 400, since the mark moves and is never only taken off. No write leaves two people marked primary. The answer carries those fields, `primary` included.

## Events

`POST /events`, `PATCH /events/<id>`, `DELETE /events/<id>` (204). The body
carries any field `btcopilot.schema.Event` has except `id`; an unknown name is a
400, as is a person id that is not in the diagram. Dates are ISO in and out.
A noted event or a shift needs a `title` of 2 to 4 words (R-0681); a write
leaving one without it is a 400.

Every write takes the diagram's optimistic lock, so an edit racing a background
extraction re-reads instead of clobbering; sustained contention is a 409.

Saving normalizes rather than refusing: a non-shift kind clears the four shift
values, targets need a relationship kind, triangles survive only for inside and
outside. So a stored event can never break the editor's rules, and switching a
shift to a death clears its shift values.

## Review picks (`/review`, the model_picks table)

| | |
|---|---|
| `GET /review/picks?turn=<turn id>` | the owner of that turn's session, admin or auditor (403 otherwise): `{replies: [{key, text}], real_key, picks: [{id, left_key, right_key, choice, left_acceptable, right_acceptable, note, shown}], pending, expected}`, a pick's last five null until it is voted, the real reply and each finished shadow reply keyed `a`, `b`, `c` in a random order, and one pick per shadow against the real reply, made here if missing, its side order fixed at random when it is made; a shadow with an error is left out and no model is named; `expected` counts the shadow replies started for the turn and `pending` those with neither text nor error yet |
| `PUT /review/picks/<id>` | `{choice, note, left_acceptable, right_acceptable, source, shown}`, `shown` (`left` or `right`, optional) the side shown first on screen, kept as `shown_first` in that side's ref [Oracle: R-0640]; an admin, or an auditor on their own session's pick; answers the pick with both model names |

`choice` is `left`, `right` or `tie`; the client sends it already resolved. A
reply marked unacceptable never wins; with only one acceptable, that one wins;
with neither, it is a tie; any other `choice` is a 400. The two flags are
optional, true or false. `source` is optional and may only be `chat`, which a
pick voted in the chat sets. `note` is optional, at most 200 characters.

## Coding (`/review/codings`, a coder's coding of one cut)

| | |
|---|---|
| `POST /review/codings` | `{cut_id}`; an auditor: their coding of the cut, made here if missing (201) on their coding copy of the case from an earlier cut, or on a new copy holding only the given facts, the case's own person with their name and their dated birth [Oracle: R-0940] |
| `GET /review/turns?discussion_id=<id>` | Patrick's cut-placing screen: the family's whole thread, `turns: [{id, order, sitting_id, who, client, recorded, text, day}]`, `who` the speaker's name and `recorded` true on a line of a recording's session, plus `sittings`, `agreed` and `on_agenda`. In this thread, and in every place the coders' side places or compares lines (a cut's lines, overlap, at or before the last ratified line, the ballot's numbers), a recording's lines come straight after the message that carried it and before anything stored later, such as the coach's reply; they show in that message's sitting (`sitting_id`) and add no sitting of their own (R-1017, R-1018). The coach's own coding of a cut reads the carrying message's typed words only, and the recording's lines that fall inside the cut as one turn at the first of them: their transcript, each turn under its speaker's name, as an attached file is read; a cut holding the whole recording reads the same transcript the coach read in the chat |
| `GET /review/codings/<id>/thread` | the coder's own coding: the conversation up to the cut, every statement as stored and the same for every coder [Oracle: R-0978], `start_statement_id` the cut's first line, where the screen opens, each turn with `who` (the speaker's name), `recorded` (true on a line of a recording's session) and `said: [{text, lines, event_ids, reply}]`, what the coder typed about it, the rows the scribe wrote from those words, the events they are, and `reply`, what the scribe said back, `""` when it said nothing [Oracle: R-0942] |
| `POST /review/codings/<id>/scribe` | `{statement_id, text, person_id}`; the scribe writes the coder's words into their copy: `{lines, refused, choices, made, turn_id, reply, report}`, `reply` being the scribe's answer to a question the coder asked or its short question when it cannot tell who is meant, `""` otherwise [Oracle: R-0942]; `report` is `{kind, words}` when the scribe offered to send the coder's words as a bug or feedback, as the coach does in the chat, and `null` otherwise; the page then opens the chat's report sheet and posts `/reports` with the coding's diagram and address [Oracle: R-0946]; each call's message carries the coder's earlier statements on the coding, each with what it produced [Oracle: R-0941, R-0946] |

## Ballot by pairing (`/review`, the review_cuts and review_items tables) [Oracle: R-0961, R-0962, R-0963]

A pairing is one review_items row: every coder's version of one thing said in the cut. Its
`opinions` column is a flat list of entries `{coding_id, item_id, item}`, one coder possibly
holding several entries (a joined move and shift); every entry of one pairing is of the row's
`item_kind`. Every human coder's entry is in exactly one pairing of the cut (the fixed check).

The cut payload (`GET /review/cuts/<id>`) adds `pairing_agent` (`{model, prompt}` or null) and
`ballot`, one of `none` (no pairings), `building` (the pairing job is running; the page shows
"building the ballot"), `built` (pairings ready for Patrick, vote not open), `failed` (the build's
fixed check failed, or the job stopped on any error, or its worker died; an observations row of kind
`pairing_check` on the cut's diagram says which entries or what error), `opening` (the job that
writes the open vote's text is running; the page shows "opening the vote"), `open` (vote open).
The payload also carries `vote_open_failed`, true after an opening that failed until the next
open is asked for [Oracle: R-0994]. The
job holds its cut in Redis while its worker runs, held again every minute; a cut read as
`building` with no hold (gone within three minutes of its worker dying) reads `failed` from
then on, the way a case report rewrite does. A failed ballot can be asked for again. `building`, `built` and
`failed` are stored as `state` inside `review_cuts.pairing_agent`; the payload's
`pairing_agent` leaves it out. A pairing Patrick joins or splits, and one that lost an entry
to it, reads `pairing_reason` "Set by Patrick" and `pairing_confidence` `sure`.

Patrick checks the ballot on the vote screen itself [Oracle: R-0980]. Every item is agreed or
disputed from the moment the ballot is built, and again after every join or split and at the
opening, by one rule [Oracle: R-0995]: agreed when its coders' versions fill one lettered box (they
read the same on screen, people compared by who they are through the people pairings) and no
coder left it out. `flask admin review statuses plan`, `apply PATH` and `undo PATH` bring the
items of ballots not yet open and not ratified to that rule, removing the votes on an item that
goes agreed. On a built ballot before the vote opens
he alone votes, changes and takes back his votes (every coder is refused, "The vote is not
open.", until he opens it), and his votes stand as his coder's vote once it opens. A join or a
split deletes every vote on the pairings it changes, the ones it merges into, splits off or
empties, and on no other.

Patrick can close an open vote again [Oracle: R-0987]: the ballot is then exactly as before it was
first opened (his alone to vote, join and split on, the reasons and marks his alone, every coder
refused "The vote is not open."), and every vote cast stays stored. A join or a split while it is
closed deletes every coder's votes on the pairings it changes, so a coder whose vote there was
deleted has that item open again once the vote reopens. Opening again is opening as above.
Closing is refused once any item of the cut has a meeting decision or the cut is ratified.

| | |
|---|---|
| `POST /review/items` | `{cut_id}`; admin: starts the pairing job (202, `{ballot: "building"}`) on Fable through the structured output option; it replaces the cut's items when it finishes; 409 while building, once open, or while any vote stands on the cut's items (votes are deleted, and the vote un-opened, only by `flask admin review votes delete <cut_id> --yes`) |
| `POST /review/items` | `{cut_id, opinions: [{coding_id, item_id}]}`; admin, vote not open: a split, a new pairing of those entries, each moved out of the pairing it was in; a pairing left empty is deleted; 201 `{items, deleted}` |
| `PATCH /review/items/<id>` | before open, admin: `{opinions: [{coding_id, item_id}]}`, the pairing's whole entry list, which keeps its own entries; a join: entries named leave their old pairing, a pairing left empty is deleted; `{items, deleted}`; after open it is the meeting decision as before |
| `GET /review/items?cut_id=<id>` | as before (`voting_payload`); each opinion adds `box`, its box's letter ("A" to "Z", in the screen's order: the coders by id in the page's fixed shuffle per item, each box where its first version falls), and `same`, an opaque string equal for entries that read the same on screen; each item adds `left_out_box`, the letter after the last box, or null when no coder left it out [Oracle: R-0996]; once the vote is open, every reader gets `choices_description`, the open vote's text with each box named as `{A}`, or null on an agreed item, and before it opens the key is absent [Oracle: R-0992, R-0993]; each item adds `lines`, how many lines the cut holds, and every `line` (each opinion's and the item's) adds `number`, its place among the cut's own lines counted from 1 (null outside the cut), since a cut's statement ids skip; the join list's first section is the pairings whose passage is within three lines of this one's [Oracle: R-0974]; each opinion is one entry, plus `toward_names` (names of its relationship targets in that coder's copy); before open, admin only, each item adds `pairing_reason` and `pairing_confidence` (`sure`, `likely`, `unsure`), and so does each item a join or split answers; after open nobody gets them, and coders never do (R-0254, R-0980) |
| `GET /review/cuts/<id>/lines` | the cut's conversation behind the (i) on the vote and on Patrick's look over the pairings: `{count, lines: [{id, number, who, client, recorded, text}]}`, the person's and the coach's statements of the cut only, never a coder's scribe thread, note or anything a coder wrote; `number` as the ballot's `line.number`, `count` the cut's line count; every statement of the cut is listed as stored, a message stored twice twice [Oracle: R-0978]; readable by whoever reads the cut's items (Patrick throughout, a coder whose coding is done once the vote is open), otherwise refused [Oracle: R-0977] |
| `PATCH /review/cuts/<id>` | `{vote_opened_at}`: 409 while `opening`; needs `ballot` `built`, runs the fixed check again; if it fails the vote does not open, an observations row of kind `pairing_check` is written, and nothing else changes (the ballot stays `built` with every vote), the answer 400 with one plain sentence, for a coding finished after the build "The vote did not open: the coding by <initials> was finished after the ballot was built, so it is not on this ballot." [Oracle: R-0987]; sets each item agreed or disputed again, people compared by who they are through the people pairings; a person's name is never a difference, their last name is [Oracle: R-0968]; no rebuild; then starts the job `review_choices` and answers 202 with the cut (`ballot` `opening`). The job makes one model call (`choices.WRITER`, ledger purpose `choices` [Oracle: R-0997]) for every disputed item on the ballot, holds each text to naming its item's letters once each, in order, with no other brace (the two sentences are the prompt's instruction, not the check); the items whose text fails are asked again once in one more call on the same purpose; then it stores the texts in `review_items.choices_description` and opens the vote; a failed check, an error or a lost worker leaves `ballot` `built` with `vote_open_failed` true and one `pairing_check` observation with `step: "choices"`, and is not tried again until Patrick opens again; an opening that had any failing text writes one `pairing_check` observation whose `failed` lists each such item's text, the rule it broke and whether the repair fixed it [Oracle: R-0994]. While opening, votes, joins, splits and a rebuild are refused |
| `PATCH /review/cuts/<id>` | `{vote_opened_at: null}`, admin: closes the open vote again; answers the cut with `vote_opened_at` null and `ballot` `built`; no vote is deleted; every item's `choices_description` is emptied, to be written again at the next opening. Refused with 400 and one plain sentence as the whole body (`text/plain`): "The vote is not open." when it is not open; "The meeting has already decided items on this ballot; reopen them at the meeting before closing the vote." once an item is kept, changed or marked unresolved; "This cut is ratified, so its vote cannot be closed again." after ratify [Oracle: R-0987] |
| `PUT /review/items/<id>/vote` | open to every coder from the vote's opening until the cut is ratified, and to Patrick alone on a built ballot before that; for an opinion the page groups entries by `coding_id` and merges identical versions, and sends any one `coding_id` of the picked opinion; a new vote with choice `change` is refused with a 400 and one plain sentence (votes already stored with it stay, and count as no vote on the ballot and at the meeting) [Oracle: R-1004, R-1005] |
| `DELETE /review/items/<id>/vote` | the caller's own vote taken back, the second tap on a pick or a drop; whenever the PUT is open to the caller, else 400 as the PUT answers; 204 [Oracle: R-0965] |

### The meeting's decisions and the ground truth diagram [Oracle: R-0986]

The meeting never writes the person's own diagram. Every decision is written into the ground
truth diagram of the cut's original diagram (`diagrams.ground_truth_diagram_id`), made by the
first decision that needs it, named "ground truth of <name>", owned by the admin deciding, and
never listed by `GET /diagrams`; a later cut on the same original diagram writes into the same
one. Every entry there has a number of its own; `review_items.item_id` is the pairing's number in
the ground truth diagram, and each link an entry carries (a person's `parents`, a pair-bond's
`person_a` and `person_b`, an event's `person`, `spouse`, `child`, `relationshipTargets`,
`relationshipTriangles`) is the number of the pairing that holds the coder's linked entry.

| | |
|---|---|
| `PATCH /review/items/<id>` | after open, admin: `{choice: "keep", value: {coding_id}}` writes every entry that coder has in the pairing (the first under the pairing's number, any further one under a new number); `{choice: "change", value: {...}}` writes the item as given, its links read in the numbers of the pairing's first coder's version (the one the editor opened from, whose people are the item's `people`); `{choice: "unresolved"}` and `{choice: "reopen"}` write nothing. The first decision on a cut also writes every agreed item. Decisions go in any order: an entry linked to a pairing not yet decided puts that pairing in as a stand-in, a coder's version of it, which its own decision later writes over; a stand-in person has no `parents` until their own decision. Answers the item as before |
| `PATCH /review/cuts/<id>` | `{ratified_at}`: writes the agreed items not yet written, then takes out of the ground truth diagram every stand-in and entry of a pairing left unresolved, emptying the links to it (a person's `parents`, an event's `spouse` outside a couple event, a move's target or third person); refused, with nothing written, when a kept entry cannot stand without it (a pair-bond's person, an event's person or child, a couple event's spouse). The export and the coach's score read this cut's entries of the ground truth diagram, by kind |

A refused keep, change or ratify answers 400 with one plain sentence as the whole body
(`text/plain`), shown on the card as it stands, for example "The event “moved out” is kept, but
Bo on it was left unresolved: keep Bo, or leave that one unresolved too." or the record's own
words, "The shift did not say what moved or which way." [Oracle: R-0869].

An event carries `dateEvidence`, a string of the person's own words about when, or null/absent
when nothing was said [Oracle: R-0957]; the timeline payload passes it through, and the event
tool takes it as `date_evidence`, clearable with `date` and `date_certainty`.
