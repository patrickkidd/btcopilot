# Known defects

Rulings the app does not meet yet. Each has a test that asserts the ruling. A visual test is skipped
with the reason "unbuilt ruling, needs a design: <what>", so the suite reports it as skipped, never as
passing; a unit test is marked as an expected failure (vitest `it.fails`, pytest `xfail(strict=True)`).
The mark comes off in the change that fixes it. Kept for the fast-follow PR.

| Ruling | What is wrong today | What it needs |
|---|---|---|
| R-0122 | The defined-self actor turns green while still shaking, before it is stable. | a design: when defined self turns green against the loop the other is battered on |
| R-0123 | The projection arrow carries dashes instead of a smooth gradient. | |
| R-0126 | The functioning move draws a second circle of its own. | |
| R-0127 | Move animations run 8, 10 and 12 seconds instead of one length. | a design: the one loop length every move animation runs |
| R-0187 | The board puts everyone on one ellipse; parents do not stand above their child. | a design: an automatic family arrangement on the board |
| R-0205 | A stored cluster also keeps a title, a summary and start and end dates. | |
| R-0213 | The page behind a cluster's (i) lists every moment in it. | a design: what the picture spot draws behind a cluster's i |
| R-0286 | Triangle views and the outside move carry conflict zigzags; the two-events-side-by-side view still exists. | |
| R-0288 | The triangle view spaces all three people evenly instead of two close and one apart. | |
| R-0291 | In the outside move the two who stay neither move toward each other nor end overlapped. | |
| R-0292 | Triangle positions on the board do not match the ratified drawing. | |
| R-0315 | The coding confirm sheet calls another coder's version a "take". | |
| R-0376 | The page behind a cluster's (i) counts events; the key shift and opening event are not drawn. | a design: what the picture spot draws behind a cluster's i |
| R-0378 | Behind a cluster's (i) the picture spot holds words only. | a design: what the picture spot draws behind a cluster's i |

## Found 2026-09-29 and 30, with no failing test yet

Each needs a test that fails before its fix, citing its ruling once the queued ids are in the store.

| Ruling | What is wrong today | What it needs |
|---|---|---|
| — | The coding screen's title is clipped. | |
| — | The reports route's limit of 20 an hour per sender is held in the server's memory, so every restart resets it. | |
| R-0613 (queued) | Someone who joins a notice's audience after it was sent gets it in the app only, never by push or email, so a pricing notice sent by email misses them. | |
| R-0628 | The persona generator, the simulated client and the realism scorer call Gemini without writing a row in the model-calls table. | a decision: which purpose those rows carry (a new one needs a migration of the purpose enum) and whose user id, since the column is required and these calls have no user |

## Found 2026-11-18 in production's stored conversations

| Ruling | What is wrong today | What it needs |
|---|---|---|
| R-0182, R-0978 | 11 person messages are stored twice, word for word, the copy being that person's next message in the same session (21 September to 12 October; 7 of them in the conversation the coding group votes on). The causes are closed: a failed turn's words were kept and its try again stored them again, a phone keyboard put sent words back in the box (fixed 2026-10-27), and a try again after a lost answer sent the words again (fixed 2026-11-20, the send's `turn_id`). No message is edited; the stored copies stay and, by ruling, every review screen shows them as stored, twice. | nothing; kept as a record of why the repeats are there |

## Observed 2026-10-15 on a fresh production dump by the migration gate (no migration had run)

Cause unknown, predates FD-381, no fix attempted.

| Ruling | What is wrong today | What it needs |
|---|---|---|
| R-0487 | 104 coach change rows are claimed by no statement (249 on the 2026-11-16 dump). | the cause found |
| R-0487 | 4 failed turns matched where 5 were expected (statement 706, 6 October: 3 tool lines for 2 items touched, one unfinished mark; same on the 2026-11-16 dump). | the cause found |
| R-0487 | 1629 of 1665 live write calls had their item in the turn's change rows (2856 of 2953 on the 2026-11-16 dump). | the cause found |
| R-0487 | 127 turn events from 44 turns (20 to 28 October) are carried by no statement and no coder's note (2026-11-16 dump). | the cause found |
| — | Deleting a session whose lines a cut starts or ends on fails with a server error (the cut's foreign key), seen by the migration gate on the 2026-11-16 dump. | a decision: whether that session can be deleted, and what happens to the cut |

## Found 2026-12-01 on production

| Ruling | What is wrong today | What it needs |
|---|---|---|
| R-0979 | In the date catch-up, when the model's reread asks to clear an event's date and sets its certainty in the same write, the event tool refuses the write with its stand-in message and the event keeps its stand-in date, counted "failed when planned". Seen on 1 of 58 events on 2026-12-01; a second plan completed it. | a fix in the catch-up or the event tool |
| — | `flask admin run -- review votes delete <cut>` with no `--yes` prints only the gate's preview and the help, never the command's own listing of what it would delete; with `--yes` it deletes in the same run. The count to check before deleting has to come from a read-only query. | the preview to list the votes, or the gate to run the command's own dry run |
| R-0961 | One failed ballot build is written to the observations table as three rows: the failure itself, plus "the pairing job stopped before it finished: its worker is gone" from page reads that landed while the job was failing. Seen on 2026-12-01: two such extra rows for one failure. | page reads to leave a ballot that is failing to the job, so one failure is one row |
| R-0967 | When two coders' opinions on an item have the same fields they are drawn as one box, and that box shows only the first entry's own words; the other entry's own words are not shown anywhere on the ballot. Found by the browser check on the sandbox copy of production. Not ruled, not fixed. | a decision from Patrick |
| — | Four disputed items on the first cut's ballot show a single option and no "left out", so a voter has nothing to choose. The rule that marks an item disputed compares more stored fields than the opinion box compares and shows (28 disputed items hold versions drawn as one box although their stored fields differ). | Fixed on production by the fifth FD-393 release (2026-12-01): one rule decides it [Oracle: R-0995], and the catch-up moved the four items to agreed. |
| — | The site stops answering for about two and a half minutes whenever the server replaces its one worker process (after about 1,000 requests) while anyone has the app open. At the replacement the worker stops accepting requests and waits 30 seconds for requests in flight; an open app page holds an endless event stream (`GET /app/diagrams/<id>/events`) that never finishes; the master kills the worker 120 seconds later and starts a new one. The replacement flags date from the repo's first commit, before the event streams existed. Fixed on production as of the seventh FD-393 release (2026-12-03, run 47065340305, image fd-393-g0f31ae9) by removing the replacement (R-1002). | none |
| R-1019 | A voter may say why they voted as they did, and the meeting screen does not show those reasons. | Fixed on master (FD-393, merged 2026-12-30), not yet on production. |
| R-0252 | On 7 options of the first cut's vote the meeting screen named one voter under two options: a coder who wrote two entries for one item had each drawn as an option of its own, while the ballot draws them as one, and a vote holds only the coding. | Fixed on master (FD-393, merged 2026-12-30), not yet on production: a coder's entries for an item are one option at the meeting too. |
| R-1020 | The meeting listed one ballot option as two or more when the coders behind it had worded it differently, spelled a person's name differently, or dated it more or less precisely: 41 of the first cut's 111 items could split. | Fixed on master (FD-393, merged 2026-12-30), not yet on production: the meeting lists the ballot's own options. |
| R-1019 | At the meeting, on a phone, a 40-character coder name ran outside its option, on the names and on the reason row, and a 40-character person name with no space ran outside the option's label and the card's title. | Fixed on master (FD-393, merged 2026-12-30), not yet on production: long names wrap inside their box. |
| — | At the meeting, on a phone, the one-line row of a decided or agreed item still runs past the screen when a person's name is about 40 characters with no space. | not fixed: every style that wraps it also moves rows with ordinary names |
| R-0342 | At the meeting the admin read as "you" where their vote counts and as initials where they wrote an entry and have no counted vote: the votes and the entries were named by two different rules. | Fixed on master (FD-393, merged 2026-12-30), not yet on production: initials everywhere. |
| R-0986 | At the meeting, keeping one coder's three pair-bonds (item 40 of the first cut) is refused with "Those two already had a pair-bond." The coder wrote three different partners; the ballot holds those three people in one item, and the ground truth diagram gives every link to that item the one number of its first entry, so the three bonds become the same couple. | a decision from Patrick: whether people paired in one item stay one person in the ground truth diagram |

## Found 2026-12-29 by the independent check of FD-395

| Ruling | What is wrong today | What it needs |
|---|---|---|
| — | In phone Chrome a drag up from the message bar does not open the sessions drawer: the browser takes the vertical pan (the page's root rule hands vertical pans to the browser) and cancels the drag. The gesture is ruled in doc/UI_SPEC.md ("Sheet open / close gestures"). It works in phone Safari since FD-395 and never worked on any phone before; the button on the bar opens the drawer in every browser. | a fix; not fixed in FD-395 |

## Found 2026-12-30 by the checks of FD-395

What is left after FD-395; where a commit fixed part of a row, the row names it. The last two rows belong to another unit: the usage counts in web/src/track.ts.

| Ruling | What is wrong today | What it needs |
|---|---|---|
| — | When a recording is removed or expires while its finished transcript is being read, the cost of that transcript is not recorded. | |
| R-1056 | When the server dies during a Send, AssemblyAI's copy of the sound is not deleted. | |
| R-1022, R-1061 | When a phone dies while recording, a laptop keeps and sends that recording, and the phone then opens still holding its sound, the phone offers the recording again; Keep uploads it as a new recording and pays for a second transcript. The phone offers it again in the same way when the laptop removed it instead of sending it. Nothing is lost. Run against the page's code with the tests' stand-in server. | a new column that links a sent session to the unsent recording it was made from, which covers a sent recording and not a removed one. FD-395 adds no schema in its last stage (R-1073); it waits for the next unit |
| R-1059 | A phone that comes back after 30 days with sound it never sent sends nothing and shows "Expired" (cfea5a96). One exception, with the same cause as the row above: when the person already removed the expired recording on another device, the server answers 404, and the phone offers the recording again, or shows its chip with the round arrow if it had been stopped. Keep or the arrow then sends the sound as a new recording. Run against the page's code with the tests' stand-in server. | the same as the row above; a removed recording needs its own answer |
| R-1059 | Sound the server refused for good leaves the device at the first opening of the page more than 30 days after the recording was made (d3c63b6a), and the page shows no chip and no word about it. "Expired" shows only for a recording the server kept. | |
| R-1057 | When the page closes before Stop is answered and sending the sound on then fails, the device that sent Stop tries again by itself at its next opening (587f54be, walked in a browser). On another of the person's devices, or after signing out and in, the chip still shows the round arrow instead. When AssemblyAI itself failed the transcript after such a closed page, the next opening pays for one more try. No sound is lost. | |
| R-1068 | A recording in parts fails at Stop when joining the parts takes the server longer than eight minutes. Two one-hour parts joined in 21 seconds on a laptop. | a measurement on the box |
| R-1057 | The drawer on a second device can show a length up to ten seconds short, because the page tells the server the running time every ten seconds. The sound is complete. | |
| R-1055 | Not a known fault, but unproven: a recording cut off in iPhone Safari without Stop has not been transcribed on a real iPhone. | a try on a real iPhone |
| R-1035 | In the live eval of the speaker suggestions, the case of a father and a son with the same first name fails on Claude. The Gemini model the app uses has not run that eval; it got the same case right once in the trial. | the eval run on the Gemini model |
| — | Older admin commands walk every diagram without leaving out the ones their owner deleted: both dry runs in btcopilot/admin/casereport.py (the backfill and the rewrite; the rewrite asks the coach model for new cards), the question planner in btcopilot/admin/questions.py, btcopilot/admin/titles.py, btcopilot/admin/dates.py, and the to-JSON conversion in btcopilot/admin/diagrams.py. Read, not tested. FD-395 did not change these; it fixed the same hole in regroup, the questions catch-up, diagrams redate and fd381-catchup, each with a test that failed first. | deleted diagrams left out; the to-JSON conversion may rightly include them, since it only changes how their data is stored |
| R-1055 | Sound the server refused for good is lost when the page closes, after sign-out too, which a recording no longer blocks, in two cases: in a private browsing window, because the browser drops its storage with the window, and on a device that could not store the sound (a full phone), because only the open page holds it. The second case is tested on the page's side; the first is read, not tested. | |
| R-1059 | When a person can no longer open a recording's diagram, the device shows that recording's sound nowhere and the person cannot remove it. The page tries to send it again at each load, and it leaves the device 30 days after the recording was made. Tested. | |
| — | When one piece of sound is larger than 8,000,000 bytes, the server refuses it with 413 and with words that name the 500 MB limit of a whole recording. The page never sends such a piece. Seen on a sandbox. | |
| R-1022 | When AssemblyAI takes the sound and does not answer within 60 seconds, the server answers Stop with 500 and logs an unhandled ReadTimeout. The server marks the recording failed, and the page asks again by itself. Seen on a sandbox. | |
| R-1056 | When a person removes, with the chip's cross, a recording whose transcript answer was lost, the server does not delete the transcript AssemblyAI made, because it holds the upload's address and not the transcript's id. Seen once on a sandbox. The daily job that expires recordings has the same gap: read, not tested. | |
| — | For about three seconds before the page asks for a transcript again, the chip reads "Waiting…" and tells a screen reader "Waiting for a connection", though the connection is there. When the page opens on an expired recording, its chip tells a screen reader "Uploading" for a moment before "Expired". Seen on a sandbox. | |
| — | When the sound file of an earlier part of a recording is missing, the server answers that diagram's list of unsent recordings with 500. Read, not tested. | |
| R-1068 | When two devices of one person open the offer of a cut-off recording within about the same second, both can show it and both drop it until two quiet minutes pass. A drawer left open and in view on one device keeps the offer from the person's other devices (587f54be); one left open but out of view for two minutes does not. Both were walked in a browser. Going on in two places gives two recordings that share their beginning; nothing is lost. The same-second case and its result: read, not tested. | |
| R-1022 | Not a known fault, but not tried on the real AssemblyAI: when AssemblyAI accepts a recording and its answer never reaches the server, the next Stop looks for that transcript in AssemblyAI's list by the exact address of the upload (03a81c6f). On 2026-12-30 the real list showed the address of a finished transcript exactly as the server had stored it, and the server's lookup found that transcript. A transcript still being made was not tried. | |
| — | While the server cannot be reached, the page logs an uncaught error each time it sends its usage counts: "no answer: POST /app/product-events". The counts of that moment are lost. | track.ts to handle a failed send |
| — | At sign-out the page sends its last usage counts after the session has ended. The server refuses them with 400, a CSRF mismatch, and the page logs an uncaught error. It happens to a person who never recorded, too. | the last counts to go before the sign-out |

## Found 2026-12-31 by a full local run of the browser specs (already on master, not caused by FD-395)

40 failing runs in ten groups, and one script. One row, marked so, could not be traced to master or to FD-395. A failing run is one test in one Playwright project.

| Ruling | What is wrong today | What it needs |
|---|---|---|
| — | settings.spec.ts:94 expects the settings hint's wording from before FD-377. 3 failing runs: phone, webkit-phone, desktop. | the spec to follow the page's wording |
| R-0933 | addresses.spec.ts:137 waits for network idle, which the diagram's stream has made impossible since FD-377. 2 failing runs: phone, desktop. | another thing to wait for |
| R-0898 | When the coach's edits land within three frames of each other, the line can show before its event is in the list and on the timeline (lockstepmany.spec.ts:154). Not seen with a real coach turn. 2 failing runs: phone, desktop. | a decision whether the page or the spec is right, then the fix |
| — | These specs cannot pass in the webkit-phone project and are not skipped there, because WebKit's phone emulation, or the project's own settings, lack what they use: fold.spec.ts:49, :96, :110, :155, :169, :178; picture.spec.ts:140, :175; play.spec.ts:878; scroll.spec.ts:55; vote.spec.ts:267; addresses.spec.ts:137; settings.spec.ts:62, :75. 14 failing runs: webkit-phone. Not run on master; the cause is in the specs and the settings, which are unchanged. | a skip in webkit-phone, or another way to do the step |
| — | Four webkit-phone tests assume a window size that project does not have: gestures.spec.ts:17, select.spec.ts:30, taps.spec.ts:71 (two tests). 4 failing runs: webkit-phone. | the window size set in the project or the specs |
| — | gate.ts counts WebKit's resize notice as a page error; the app ignores it on purpose (sittings.spec.ts:50, :116). 2 failing runs: webkit-phone. | the gate to ignore that notice too |
| — | Two specs measure before the opening motion ends: chat.spec.ts:395 and sandboxonboarding.spec.ts:74. 4 failing runs: webkit-phone for the first; sandbox-phone, sandbox-webkit, sandbox-desktop for the second. | a wait for the motion to end |
| — | sandboxonboarding.spec.ts:108 expects a reload of the coding screen to open the chat; a reload stays on the coding screen on purpose. 3 failing runs: sandbox-phone, sandbox-webkit, sandbox-desktop. | the spec to go to the chat itself |
| — | settings.spec.ts:905 fails when the Coding Guide's frame is read before it has an address. 3 failing runs: phone, webkit-phone, desktop. The spec was not run on master. | a wait for the address |
| — | Not known whether master has these: three tests failed only in the full run, and each passed once when run alone. sittings.spec.ts:116 in phone (the words moved 8.75 px); chat.spec.ts:252 in webkit-phone (a bubble jumped 45 px); opening.spec.ts:128 in webkit-phone (the account view's Diagrams row did not come in 30 seconds). FD-395 changes chat.ts and main.ts. If the first two happen on a phone, a person sees the thread jump. 3 failing runs. | each repeated about 20 times on master and on the branch |
| R-0681 | The seed script btcopilot/tests/frontend/seedturns.py stops with an error and prints no sign-in link, because its noted events have no title, and one names no person. | a title on both events and a person on the second |

## Found 2026-12-29 by the review of pull request 168

| Ruling | What is wrong today | What it needs |
|---|---|---|
| R-0267, R-0961 | On a coder's second cut of the same case the vote can never open, and entries from the earlier cut land on the ballot: the second coding reuses the coder's diagram, so the ballot lists everything in it, and the text for an earlier entry looks for its line among this cut's lines. No second cut of a case exists yet. | a design, after the first cut is ratified: how entries carried over from an earlier cut relate to the ground truth diagram |
| R-0995 | Two coders whose relationship shifts differ only in the third person of the triangle are counted as agreeing: that person is neither compared nor drawn on the ballot. Not changed while the first cut's vote is open, because it would change what voters see. | a ballot design change for a later cut |

## Found 2026-12-26 to 29 by the checks of the meeting screen, parked until the first vote is in [R-1070]

| Ruling | What is wrong today | What it needs |
|---|---|---|
| R-0313 | Ratify answers only after the coach model has written its write-ups, and the meeting page stops waiting after 60 seconds. On the local model ratify took 103 to 190 seconds, so the page never showed the result, although the server finished each time. The time on the real model is not measured. | a measurement on the real model in the rehearsal, then a fix if it passes 60 seconds |
| R-0257 | With one item left, the ratify button reads "1 item still need a choice". | the singular wording |
| R-1021 | An item every voter dropped still needs a choice at the meeting, and the room can only change it or mark it unresolved, since no option has anyone behind it. | a design, with the real votes |
| R-1020 | On 8 items of the first cut the meeting words a date in full where the ballot's option shows the year alone (9 dates). | the ballot's own date wording at the meeting |
| R-1021 | When ratify is refused, items that need no choice can already be written into the ground truth diagram while they are still undecided. The next ratify or a later choice writes over them, and the final result was right in the check. | nothing written until ratify is accepted |
| — | After ratify the meeting page still shows an enabled ratify button. | |

## Found 2026-12-29 by the check of the review fixes

| Ruling | What is wrong today | What it needs |
|---|---|---|
| R-0956, R-0957 | An event dated 1 January 1970 reads "no date yet" on the ballot even when the person's words place it there. No event on the open ballot has that date. Left as it is while the vote is open. | the ballot to ask the same date rule as the coach's tool |
| — | Nothing in the app starts the coach's own coding of a cut: the background task is registered and no code queues it. The same was true on master before FD-393. | the place that queues it |
