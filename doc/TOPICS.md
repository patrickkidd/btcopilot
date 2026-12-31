# Open topics — the state clock, one block per topic

This file is rewritten in full by the flush at the end of every session (`/two-clocks`). Each block
is the current truth for one topic and stands on its own: what is decided (ruling ids in the
private oracle store), what is open, where the work lives, and the next action. The event
clock is [HISTORY.md](HISTORY.md), whose entries are tagged with the topic ids below. A topic
is never deleted; when it closes its status says CLOSED and the block stays.

Fields every block carries: **Status · Decided · Open · Lives in · Next action · Updated.**
Every numbered item under **Open** begins with one of four tags in square brackets: `[ruling]`
needs Patrick's word, `[build]` is work not yet done, `[verify]` is built but unchecked or
unmeasured, `[waiting]` is blocked on something outside the topic; an item that mixes two is
split into two items.

Patrick never reads a page generated from this file; the register and the dashboard pages are
retired (his word, 2026-09-11: too verbose to read). The ledger `events.json` is kept for the
record only.

Pages the flush republishes (same links every time, Artifact tool with `url`): the topic
register https://claude.ai/artifact/AG6fBUrJwLKWSeKRfPWKG5 (bin/topicpage.py) and the thought
trace https://claude.ai/artifact/Xixnp1rqdJL9WAv6ygRyy8 (bin/tracepage.py), both first published
2026-10-27; the older copies of 2026-09-11 and 12 are no longer updated.

---

## T-1 · Ship the personal app to the first beta users

**Status:** the app is live at familydiagram.com/app and Patrick tests every batch in his own
thread. The fast-follow FD-363 went to production twice on 2026-09-25: kept tool calls with
[try again], record versions, the map of the record, the check after each turn, hand edits
through the coach's writer, and the Questions tab with its one-time backfill. A second batch —
his fixes from his own use, required date certainty, and the coach's impressions — went out on
2026-09-26 at commit 1faeeaa with the database at 1b00000000ae. A third went out on 2026-09-26
at commit 5b2a6bb, by hand on the box: the play button under each coach reply, italic names in
tool lines, the iPhone message-box fix, the coach's notes behind a circled (i) for admins and
auditors, and questions dated in UTC. Two more deploys through the GitHub environment followed:
2a797b0 on 2026-09-26 and f66d603/cf62be6 on 2026-09-27, carrying the rebuilt play-by-play. On
2026-09-28, commit 07b9d8b (database 1b00000000b2) carried the cluster-select slide fix, the
stale home-screen app fix, the pill strip (R-0543, R-0544), play turns writing a done turn
event, refusals for an invalid event kind and an unknown evidence kind, a couple event with no
spouse refused at the writer, the first migration's table order fixed so an empty Postgres
builds (a one-time exception to R-0417, R-0574), the dashboard's Person filter, and the sandbox
kit moved into the repo. The first release attempt that day failed on a full disk (unpruned
docker images); pruned by hand, not yet automatic. Later on 2026-09-28, commit 8ad08dc (database
1b00000000b4) carried the timeline's zoom, width and scroll restored to exactly what they were
before the pill strip with snap points rounded to whole pixels (R-0381, R-0577, R-0542); explain
reusing a cluster's last play-by-play telling until its events or the play prompt change
(R-0576); and the observations queue feeding the quality dashboard's new "Tuning queue" panel
from refused tool calls, refused or failed plays, failed turns, step caps and declined turns
(R-0578, R-0579). On 2026-10-02 two releases went out from branch FD-368 (PR #147): commit ac878f9b at about 09:24 UTC with migration 1b00000000c1, and 9e1ccd95 at about 16:33 UTC. They carried voting on coach replies in the chat (its own topic below), Send turning into Stop while the coach replies, moving dots while the coach composes, the sitting before retitled when a new one opens, the add person and add event buttons taken out of the chat app and the coding screen, every event kind word emphasised in the events list, the picture header holding still under a thumb drag, and a session opened from its own link opening the app instead of raw data. PR #147 is out of draft with CI green and waits for his squash-merge. Master was rewritten on 2026-10-01 at his request so FD-365 and FD-366 are one commit each, and FD-368 was rebased onto it.
**Decided:** one server for Pro, training and the chat app; old Pro diagrams stay pickle and
new rows are JSON in the same column [Oracle: R-0241]; the beta users are the app working
group of three clinicians [R-0079]; sign-in is passwordless with Face ID on a capable phone;
the beta starts from empty records, invited by email, with no import of the old Pro database at
cutover [R-0355]; the app is served at familydiagram.com/app [R-0356]; pricing and plans are
deferred to the first $20–40 bill [R-0354]. Production is where the beta iterates, and every
deploy keeps the old container up until the new one answers. Proving a deploy is never done on
the live site with scratch accounts; one reusable test account stays. The fast-follow is one
batch PR pushed to production continuously and tested in his own thread with no data loss
[R-0484]; before any push, evidence is shown from the stored rows and from the page [R-0483].
Added 2026-09-25, not yet numbered: a build for him to test goes to the box by a release run
dispatched from the ticket branch, never by a merge, and only after the 14-point pre-deploy
test bar passes; production and testing run on separate keys. The deploy credentials live in a
GitHub environment only branch FD-363 may use, deploying only on a manual dispatch [R-0530]; a
paid response is paid for once and replayed after [R-0531]. Added 2026-10-01 and 02: nothing goes to production until his message names the release [R-0670], and a release from a ticket branch makes no git tag [R-0651]; a person or an event is added by telling the coach, with the two forms read only for now [R-0887]; a reload never changes what any screen shows [R-0652]; Send is Stop while the coach replies, a message typed meanwhile goes when the reply ends, and a stopped turn's record edits are taken back and seen to be gone [R-0674]; the events list emphasises the kind word on every row [R-0675]; the coach composing shows moving dots [R-0653].
**Open:** (1) [ruling] whether the 4 questions the backfill found in his whole history
are too few; (2) [build] production's
title bar reads "Free Diagram" instead of the diagram's real name; (3) [build] onboarding the
first beta users [R-0400]; the two invite links for their email addresses have not been sent;
(4) [build] the summary shown for a session in the sessions list answers the first message
with generic advice instead of summarising the exchange; (5) [verify] the app has never been
opened on Android; (6) [verify] passkeys have never been tried on a real https domain;
(7) [waiting] cluster quality on anyone else's record stays unmeasured until the coding loop
produces numbers; (8) [verify] saved paid responses are
proven to replay for each case's first call only; one paid run followed by a replay-only run
proves the rest; (9) [verify] the message-box fix is checked in desktop WebKit, not yet on his
iPhone; (10) [build] the release workflow does not prune old docker images, so the box's disk
filled and stopped the 2026-09-28 deploy until it was pruned by hand; (11) [ruling] the pill
strip's one-screen line (R-0543) contradicts the earlier crowded-line ruling [R-0402]; not
superseded until he says so (R-0381 is resolved: it stands, unchanged by the pill strip
[R-0577]); (12) [ruling] a candidate with no id yet needs his yes: "after a deploy, the
home-screen app loads the new release when it comes back to the front"; its tests cite R-0486
until then; (13) [verify] the 8ad08dc batch — the restored timeline zoom, explain's caching,
and the tuning queue — is deployed but untested by him. (14) [waiting] PR #147 waits for his squash-merge. (15) [verify] the dictation send fix on a real iPhone over several days of his own use; it was checked in phone Safari and Chrome emulation and once on his phone in the sandbox.
**Lives in:** btcopilot PR #138 (branch FD-363, open, not merged); doc/STATE.md; the private
corpus's PREDEPLOY_TESTING_RULES.md, session-dc02180f/ and
session-b147ab7f/; deploy/; .github/workflows/release.yml; btcopilot/tests/live/replay.py; the
backup prod-2026-09-26-0540-pre-fd363-5b2a6bb.dump in btcopilot-sources.
**2026-10-24 to 27 (FD-389 PR 166 and FD-390 PR 167, both merged; session "First Coding Bugs"):** Patrick tested on production in his own diagram throughout. Fixed and deployed: a message is read and emptied only once the phone has put all its dictated words into the box, by one send path for the chat and the coding screen, and a send waits at most 300 ms for them, so the last phrase of a dictation is never left behind and a keyboard that never finishes never blocks a send; the timeline page no longer breaks when a question is taken off. A deploy lost one of his coach replies mid-turn; what changed so it cannot recur is under the platform topic [R-0950].
**Next action:** he keeps testing on production in his own account; new bugs go to the session he opened for them on 2026-10-28.
**Updated:** 2026-10-27.

## T-2 · The coach knows the clinical definitions, and we can measure it

**Status:** the coach runs on a map of the record and reads the rest through tools; it keeps
open questions and impressions through its own tools; a date it adds must say how sure it is.
The paid live suite holds behaviour evals only; every clinical-coding eval waits for ground
truth from the IRR review group. The prompts' clinical content is still unreviewed by Patrick
and unmeasured. Since 2026-09-26 the coach keeps its own notes each turn through a tool and reads
them back the next; admins and auditors see them behind a circled (i). The frame of reference —
the theory written as requirements for the coach and the picture — has a first draft, kept out
of the repo and waiting for its own session.
**Decided:** the agent loop is the only writer and must carry the data model and clinical
definitions [R-0236]; placement rule — a rule the computer can test becomes a refusal in the
record's commit function, a field's meaning goes on the tool parameter, judgement goes in the
system prompt; Claude Code stays the entry point for improving prompts [R-0239]; IRR compares
final records, not per-statement deltas [R-0242]; every variable definition, prompt and
fragment is private [R-0305, R-0314], encrypted with sops in this repo. The coach onboards the
person first, birth date required [R-0360]; replies end with one question and no offered
answers [R-0361]; the coach owns which events belong together and never says the technical
word for a grouping [R-0371, R-0373, R-0374]. The coach works over the record like Claude Code
over code, with a map, reads and only the necessary changes [R-0479]; reads carry the record
version [R-0480]; repeats are observed, never blocked [R-0481, R-0482]; coverage of the history
is its judgement, with no number bar [R-0485]. Added 2026-09-25, not yet numbered: a refusal
that is right every time stays as code; every tool call draws a line; a fact to find is kept
only when the coach judges it relevant, including it when in doubt; impressions are stored
before they are said; prompt evals come only from a human oracle; clinical-coding evals wait
for ratified ground truth; his over- and under-functioning coding rulings are rescinded as
evals; R-0428 and R-0057 are undecided. Gaps in the coding rules are filled from the literature
with no provisional label and judged by F1 after coding [R-0519]. The coach states its own read
of each turn through a notes tool, not a field in a structured reply, and whether it is on track
stays a judgement, never a code check [R-0520, R-0485]. Anything an agent proposes about the
coach or the picture starts from his clinical frame, not the model's training, and the frame is
built and checked in a separate Fable session [R-0524, R-0525]. Added 2026-10-01 and 02: a chip label over 28 characters gets one retry for the labels alone and is then cut at a word, so no turn fails on a label [R-0654, in place of R-0169]; a notes call from the coach that lacks a required field is refused and no later turn reads it [R-0520]; the descriptions on tool parameters stay whole, and any change to tool text is worked out with him first [R-0625]; the coach offers the coder and reviewer screens only to someone signed in as one [R-0626]; sitting titles and summaries stay on Gemini [R-0661], and the sitting before is retitled from all of its content when a new one opens [R-0662]; a failed title or summary call no longer loses the coach's reply.
The theory corpus (btcopilot-sources/theory/) gained notes on how a case is presented on
2026-10-01 (T-19); its quote checker fell from 451 to 237 problems, all older than that day and
not repaired. Three case cards flagged for re-run were re-run on fresh readers that day and none
matched the recorded verdict cleanly; nothing was overwritten.
**Open:** (1) [ruling] the date-certainty rule (exact day certain, month or year approximate,
hedge unknown) was built without words of his and needs his yes; (2) [ruling] his review of the
"What goes in the record" section of the prompt; (3) [waiting] every clinical-coding eval waits
for the IRR review group to ratify the code it asserts; (4) [waiting] the first measurement
cannot run until his two conversations are coded as ground truth; (5) [build] the induction
instructions have not been retargeted at the agent path; (6) [build] the coach does not yet ask
about the older households around each death, separation and move; (7) [build] the scribe adds
a generically named parent or partner when the coder names a relation not on the record
[R-0325]; (8) [build] an old kept tool call that changes an existing event still shows that
event's old words; (9) [ruling] whether the separate Fable session on the frame starts from
this session's draft or from nothing; (10) [build] the frame itself: one document of the theory
as requirements, passed when a fresh session reading only it and one cluster names the key shift
the way he does, across about ten of his and clinic clusters; (11) [verify] the coach's notes
were proven on the real model for one first turn; the read-back is proven by a unit test only; (12) [waiting] the evaluation suite for the coach
is parked since 2026-10-02 until Patrick asks for it, concept drafted and direction not yet approved,
nothing built, two new tables and one new field his to rule first [R-0669]; its files are in the
private corpus folder private/eval-suite/. (13) [waiting] the turn that takes one request instead of two is built and parked on branch FD-368-one-request; dropped for now because it raises the risk of bugs [R-0664]; picked up only when he asks; (14) [ruling] whether to spend more thinking on the variables: measured 2026-09-30 on 8 turns with noise of about 0.10, variables scored 0.49 at low thinking against 0.60 to 0.70 at medium, while events scored 0.75 against 0.55; there is no free way to test it, so it waits for his word.
(15) [ruling] the three re-run theory case cards: two readers graded readability stricter than
the record (Havstad's Client L partial rather than traceable; the death-reaction anchor not
usable rather than partial), and the third records his agreement on six eval items, so a re-run
does not apply to it — the stale re-run items stay for his judgment; (16) [build] the theory
checker's 237 older quote problems.
**2026-10-28 to 12-30 (FD-393 PR 168, merged):** the coach always keeps an event and never gives it a
made-up date: an estimate from a time the person gave, a place in an order they gave, or no date for a
standing pattern, with the person's own words about when stored beside it, and it adjusts an uncertain
date as they say more [R-0956 to R-0959]. The catch-up `flask admin diagrams redate` re-dated 56 stored
events on production on 2026-12-01 [R-0960, R-0979]. Merged and not released: a date in 1970 is kept when
the person's words place it there.
**Lives in:** btcopilot/{record.py,toolbox.py,recordtext.py,timeline.py}; the prompts under
private/prompts/; btcopilot/tests/live (the paid suite and its waiting list in README.md);
doc/PROMPT_ENGINEERING_LOG.md; doc/HOW_THIS_PROJECT_WORKS.md (spend and eval rules); the frame
draft doc/FRAME_OF_REFERENCE.md in the FD-363 worktree (uncommitted) and its copy in the private
corpus's session-b147ab7f/.
**Next action:** his word on the frame draft, then the separate Fable session builds the frame;
his judgment on the three re-run case cards.
**Updated:** 2026-12-30.

## T-3 · One app: Pro and Training as thin layers on the chat

**Status:** the loop of coding, ballot, vote and meeting is built. FD-393 (pull request 168) was
merged to master on 2026-12-30. On production since its ninth release (2026-12-22): the ballot built by
one model call that pairs the coders' entries, the vote screen, Patrick's check of the ballot before
he opens the vote, and the ground truth diagram the meeting writes into. Merged and not released: three
changes to the meeting screen, the fixes of the pull request's review, and the single migration. The
first cut's vote is open and not finished. The meeting has never been run on production, and work on its
screen is parked until the vote is in [R-1070].
**Decided:** one Vite app, features by licence, role and view; coding is documenting a case,
Pro on desktop; training is auditor/admin features on top [R-0237]; the rule stays: an
existing surface can carry the addition [R-0243]; Pro adds cases, sessions with a recording
upload and a speaker-mapping sheet, notes, and a wider desktop layout with the drawer pinned;
coding protocol: no assignments, any coder any time, each Done joins the pool and recomputes
agreement, blind until your own Done [R-0242]; three stages — code blind, vote on a phone
without names, then a meeting with names and tallies that ratifies [R-0250, R-0254, R-0257];
the unit is a conversation up to a cut Patrick selects [R-0267]; the coder's screen is one card
for the one task [R-0258, R-0265]; the agenda screen is his administration [R-0259]; the review
front end is isolated so it can never break Personal or Pro [R-0245].
**Ruled 2026-10-28 to 12-28 on FD-393, and built:** one model call builds the ballot and a fixed check
requires every coder's entry in exactly one item [R-0961 to R-0964]; one item per screen, values in
fields, the accent only on what differs, a name never a difference [R-0965 to R-0970]; the conversation
behind a code opens from an (i), and coders see it as stored [R-0977, R-0978]; the scribe gives siblings
one unnamed other parent and deletes only what the coder named [R-0971]; Patrick checks, joins and
splits on the ballot itself, then opens the vote, and can close it again [R-0980, R-0963, R-0987]; a
numbered, searchable list, and How to vote behind a "?" [R-0981, R-0983]; boxes carry letters, and "left
out" is one of them [R-0996, R-0982]; on the open vote a short text says what the options share and how
they differ [R-0992 to R-0995, R-1003]; "change…" is off the ballot and stays at the meeting [R-1004 to
R-1006]; the meeting writes into one ground truth diagram per original diagram [R-0986]; it shows
voters' reasons [R-1019], never more versions than the ballot did [R-1020], and asks for no choice where
every voter picked the same option [R-1021]. **On the study:** it is exploratory, and the method
literature's rules for conclusions are a direction, not requirements on the first cuts [R-1071]; an
answer about a study feature gives its reason in the study's method first [R-1072].
**Ruled walking it, 2026-09-12/13, and built:** the word is "on the agenda", never "on the
table" [R-0308]; the meeting's choice is a "decision", never a "settle", and only resolved
events feed the guidelines [R-0309]; the screen says "coding guidelines", not codebook
[R-0310]; a professional licence holder is not a coder — only the auditor role sees the task
card, the ballot and the meeting [R-0311]; an unresolved event never returns to a later
meeting and the agenda box holds only flagged rules [R-0312]; the eleven-second wait on ratify
is accepted [R-0313]; a coder's version of an event is an "opinion", and the "left out by N
coders" line is a sentence hidden when nobody left it out [R-0315]; every event row names who
and what [R-0318]; the meeting list sorts by divergence or by time and agreed events are
readable [R-0316]; an agreed event opens on a tap of its row with a close button top right
[R-0317]; on a split the room selects which version to keep [R-0319]; every dot on the
agreement wire answers a tap [R-0320]; the meeting header is one title, a labelled figures
line, a colour legend, the wire, the sort control and the list, with the teal tally chip gone
[R-0321]; fixture data reads like real use [R-0307]; the dev flow is build, sandbox, verify
independently, fix, then one walk document with sign-in links [R-0306].
**People and family structure, ruled and built:** testing stopped so that people, pair-bonds
and who somebody is born to could be designed pixel by pixel before anything else was built
[R-0322], and they are ADDED to the decided flow, never a re-conception of it [R-0323]. The
order was a conventions sheet from the desktop app's drawing code (the code wins over the
written visual specification), then a renderer-drawn gallery of hostile cases, then goldens
[R-0324]. Twelve drawing rules came out of the gallery [R-0325]; two of them reach past
drawing — a missing or unnamed parent or partner is added as a generically named person
("Sarah's father") so the bond can exist, and a child whose parents are not on the record
stands alone. In the review [R-0326]: structure words go in the coding thread's own lines; the
people list stays as it is, with no chips and no second line, because chips imply a tap into
chat; the person editor gains "born to" and lists pair-bonds one per other person ever; the
ballot shows a family fragment per version; structure items stay off the meeting wire and are
counted in the legend. The costs he weighs are technical and architectural complexity,
inference cost and accuracy — never agent effort.
**Ruled walking it himself, 2026-09-14/15, and built:** sessions are never dropped fast, so he
is not signed out mid-walk [R-0337]; agents may edit the front end while he walks, because a page
reload is acceptable [R-0338]; on the ballot, no box round a selected family fragment, the
statement outlined in the transcript, "none" last in the relationship field, and a prev button
beside next [R-0337]; the walk document carries its link in every section, one action per step,
and the action verb in a different colour [R-0337]; on the meeting, a dot tap travels the list
with an animated scroll, the title and figures scroll away while the wire, its legend and the
sort control stay at the top [R-0338, R-0340], structure cards are laid out like event cards
[R-0338], a tap on a version keeps it and the kept version is stored on the item so it lights on
every later reading [R-0339], version rows carry initials only [R-0342], and a decided item keeps
its seat and collapses in place [R-0341]; the agenda's way in is a filled button reading "run the
meeting", and a ratified conversation offers its result, ratified rows told apart by date
[R-0341]; the result screen is reachable again from the task card's done list and the agenda, its
summary scrolls under a title and one labelled figures line, finished tasks look tappable, and a
coach pass that was never coded is said in words [R-0343, R-0344]; the list button opens the
events and people list full screen over the chat and the picture, and the person editor says
"born to" with a mother and father picked by name and "Partners" beneath, never "bond" [R-0345].
A walk document is now driven literally in a real browser by an independent agent before it is
handed to him [R-0343].
**Ruled from his own use of the app, 2026-09-22:** the wider layout, with the events and
people list standing beside the chat, is no longer held back for a professional licence — it
turns on for everybody once the window is wide enough, a phone sideways counts too, just to try it out
[R-0367]. The first of his three complaints about the inherited event shape is answered: a move
is no longer a kind of its own, ordinary notable events carry a "noted" kind, and the change
was made before the beta rather than after [R-0363, R-0364, R-0365].
**Open:** (1) [waiting] the first cut's vote being in, which Patrick says: then an agent that did not
build it rehearses keep and ratify on a fresh copy of production with the real votes, and Patrick gets
the steps for production; (2) [verify] in that rehearsal, how long ratify takes on the real model: the
request runs the coach model's write-ups before it answers, the meeting page waits 60 seconds, and on
the local model it took 103 to 190 seconds, so the page never showed the result although the server
finished; if it is slow there too, whether ratify moves to the background worker is Patrick's call; (3) [build] parked until the vote is in: with one item left the ratify button reads "1 item
still need a choice"; (4) [ruling] parked until the vote is in: a coder's one option that holds three
pair-bonds cannot be kept at the meeting ("Those two already had a pair-bond."), because the ground
truth diagram gives the people of one item one number; should people paired in one item stay one person
there, or get a number per entry; (5) [build] parked until the vote is in: an item every voter dropped
still needs a choice, and the room can only change it or mark it unresolved; (6) [build] parked until
the vote is in: a person's name of about 40 characters with no space runs past the screen on a decided
item's one-line row; (7) [build] parked until the vote is in: on 8 items the meeting words a date in
full where the ballot shows the year alone, 9 dates in all; (8) [ruling] when two coders' versions share
one ballot option, the ballot and the meeting show only the first coder's own words: should the others'
words be reachable; (9) [ruling] for a later cut: how a coder's second cut of the same case relates to
the ground truth diagram; today the second coding reuses the coder's diagram, the earlier cut's entries
land on the ballot and the vote cannot open; (10) [ruling] for a later cut: whether the ballot compares
the third person of a triangle; today two coders whose shifts differ only there count as agreeing;
(11) [ruling] for a later cut: what happens to a coder who finishes coding after the ballot is built;
today the vote cannot open and the sentence names them by initials; (12) [build] nothing in the app
starts the coach's own coding of a cut: the task is registered and no code queues it; (13) [verify] a 1
January 1970 date reads "no date yet" on the open ballot even with the person's words; no event on this
ballot has that date, and the page is left as it is while the vote is open; (14) [waiting] old revisions
of pull request 168's description are for Patrick to delete on GitHub's page, where he could not find the
control; (15) [verify] the scribe's question answers, its dating from the birth, its use of earlier
statements and what it writes since FD-393 hold on the next cuts coded on production; so far they are
proven by its live evals and Patrick's own coding; (16) [ruling] the event model: the first complaint is
answered by the noted kind, and the rest of the normalised shape and the remaining questions on that page
are still unanswered (doc/EVENT_MODEL.md, page
https://claude.ai/code/artifact/d4dbc090-fbde-464c-bcdc-0cc31e1a5c53); (17) [ruling] whether a
person's name is written above the shape or below it
(https://claude.ai/code/artifact/2c391e04-6283-4590-b9ba-9e46910b5fab); (18) [ruling] adoptive and
foster parents, possibly several on one person, are a known open design question [R-0345];
(19) [ruling] whether a professional signing in should land on their chat rather than anything from the
review; (20) [build] the catalogue for beta users still draws its built screens by hand rather than from
captures of a running fixture sandbox [R-0279]; (21) [build] Pro "notes" has no mockup; (22) [build] the
two-sided compare view folds into the ballot or the meeting screen; (23) [build] the old SARF coding
page becomes a legacy link, deleted after re-coding [R-0238]; (24) [waiting] migrating last year's IRR
material — 25 rules keyed to meeting number, six meetings' agreement tables of about 40–60 rows, six
deliberation records in prose, six raw transcripts never migrated — needs his yes on the plan [R-0262,
R-0273]; (25) [waiting] the interface calls still on the drawing page, none of which block the beta;
(26) [build] Safari ends any request at 60 seconds; a scribe answer that runs longer (the longest on
production so far 47 seconds) should come back over the turn stream; (27) [build] three faults the review
found in the diagram's writer, listed on FD-390, not built because nothing a person sees depends on them
yet: the event title rule, a retry when the diagram changed underneath, and the errors the scribe is told
about a refused write.
**Lives in:** for FD-393: pull request 168 (squash commit 160a45f6), btcopilot/review/,
web/src/ballot.ts, web/src/meeting.ts, web/src/agenda.ts, doc/KNOWN_DEFECTS.md, the release table in
doc/STATE.md, and in the private corpus workstreams/FD-393/ (PURPOSE.md first) and
research/goals-and-methodology/; the spec sheet for beta users, doc/SCREENS.md, rendered by
bin/screenspage.py to https://claude.ai/code/artifact/4d218257-5aac-4196-b8ca-c76b159a95ba; the
review screens https://claude.ai/code/artifact/78a2f31e-45b3-44c9-8c46-29ce877aaed9; the coding
page https://claude.ai/code/artifact/62abcc8b-0e87-4bfa-962f-cdaa03475d5a; Pro's surfaces
https://claude.ai/code/artifact/fdb8a5b5-d043-46f4-afea-700a886210a3; the fragment conventions
doc/FRAGMENT_CONVENTIONS.md and the gallery doc/mockups/fragment.html;
btcopilot/review/, web/src/, the walks in web/tests/walks/, the suite btcopilot/tests
run by bin/t; VERIFY_2026-09-14.md; TEST_2026-09-14.md; doc/EVENT_MODEL.md and its
page https://claude.ai/code/artifact/d4dbc090-fbde-464c-bcdc-0cc31e1a5c53; the names
comparison https://claude.ai/code/artifact/2c391e04-6283-4590-b9ba-9e46910b5fab; the walk page
https://claude.ai/code/artifact/ad9750a2-d38c-469c-b5af-5a143f7ab3ab.
**2026-10-24 to 27 (FD-389 PR 166 and FD-390 PR 167, both merged; session "First Coding Bugs"):** Patrick coded his first cut on production and reported what broke; every fix below is on production (last deploy fd41ff7c, 2026-10-28 01:33 UTC). The (i) on the coding task card and coding screen opens the concept pages inside the app, one row per page, back one page at a time, one title per page; concept links on the coding screen, the vote and the meeting open in place [R-0265, R-0541, R-0567]. Coders read confidential entries; the lines written for the pages' maintainers are cut [R-0939]. The task's help text gives example statements ("Steve had a symptom shift up in May 1997"). The coder's coding copy starts with the person's name and birth [R-0940]; the scribe hears the coder's earlier statements with what each produced [R-0941], answers a question in one or two sentences shown as its own row that survives a reload [R-0942], dates an age or a stage of life from a birth on the diagram and otherwise leaves the event undated [R-0943], adds "her parents" as a mother and a father joined as a pair, and offers the chat's bug report sheet [R-0946]. The task card opens by itself once per cut [R-0944]; the coding screen opens past the last coded line [R-0945]; words sent again after a failed turn are listed once [R-0946]; on a phone with the keyboard up the timeline shrinks to the strip and the box sits on the keyboard (frame K1) [R-0949]; a coding answer slower than a minute is no longer shown as not saved. An admin command, `flask admin review codings reset`, clears a coder's unsubmitted coding of a cut [R-0938]; it was run on production for one coder who had misread the instructions and for Patrick's own cut. Six live scribe evals pass on Gemini Flash. Rules Patrick set on the way are in CLAUDE.local.md: build only what he hit or a user would plainly notice; a review finding on Claude's own design is Claude's to fix before his PR review.
**Next action:** Patrick says when the first cut's vote is in; then the rehearsal of item 1. What is
merged and unreleased goes out when he calls the next release.
**Updated:** 2026-12-30.

## T-4 · Existing records and conversations in the new app; wipe and re-code

**Status:** the shape question is answered by test; the import itself is deferred past the beta.
**Decided:** previously released Personal app versions do not matter; existing diagrams and
discussions must work in the new app; colleagues' earlier sessions must be migrated in; "wipe
all coding and re-run the agent loop over the conversation" is a feature to build, like the
old training app's clear-and-re-extract. Added this session: the beta starts from empty records
and a per-diagram manual import comes later, on the evidence that the old diagram format maps
onto the new record field for field [R-0355].
**Proved this session:** a Pro-shaped record carrying relationship moves with their targets,
triangles, an emotion, a layer, intensity, colour, Qt dates and points is stored, read back by
the chat page with the sub-fields intact, returned to the Pro app equal, and keeps its
desktop-only fields after a hand edit. The comparison page "Old Record, New Record" is
https://claude.ai/artifact/VAUvng5FkgXs16eUQzxCLi. Writing it found that DATA_MODEL.md gave a
triangle's type as pairs; it is a list of person ids, and the document is fixed.
Added this session: the event kinds changed under the beta — "moved" left the kind list and
ordinary notable events became a "noted" kind, so a diagram imported from the desktop app has
to have its moves translated at the import boundary [R-0365]. The eight moves already stored on
the box were rewritten in place at the storage level, with no translation at read time.
**Open:** (1) [build] old training transcripts are now kept out of the session list, the fix
having landed, but they are not yet importable on purpose — that is the upload and
speaker-mapping path on the one-app topic; (2) [build] three carry-over defects: diagrams
carried over have no stored clusters until a turn writes an event, every diagram that ever had
a chat carries an "Assistant" person, and items extracted but never committed on old diagrams
are unreachable; (3) [build] after a wipe, chips in the old thread point at deleted events and
read as plain words, so the re-code should re-link matches on kind, date and people;
(4) [build] the by-hand re-code script is ephemeral and the feature needs the same thing as a
session-menu item; (5) [verify] the importer dry run against a restored July dump stays
Patrick's to run — restoring the dump here was refused as personal-data handling (review log
row 137). (6) [build] the import record mailed to the person keeps the file's report only as long as the mail does; how long it is kept on the server is not settled (listed on FD-390).
**Lives in:** btcopilot/tests/test_prorecord.py; doc/specs/DATA_MODEL.md;
MERGE_REVIEW.md §4; run_agent_f1.replay.
**2026-10-24 to 27 (FD-389 PR 166 and FD-390 PR 167, both merged; session "First Coding Bugs"):** The desktop .fd import (FD-377, PR 160, merged) now checks the file one person, pair-bond and event at a time, so as much of the diagram as possible comes in; each skipped object is listed with why in plain words, written into the new diagram's chat as a message from the coach and shown on the sheet before the person can post, and mailed in the import record; the "add codes" question is not asked when no imported event needs codes [R-0947]. Deployed to production 2026-10-27.
**Next action:** nothing until a beta user imports a file; the report shows what failed.
**Updated:** 2026-10-27.

## T-5 · Picture and interface rulings still open

**Status:** everything Patrick hit using the app on his phone through 2026-09-25 is ruled and
built on the branch; the drawer's third tab, now "From the coach", holds the coach's open
questions (on production) and its impressions (built, deploying). The SARF story has a
brainstorm with its one question answered. Four pages of earlier drawings still wait on him.
Deployed 2026-09-26: the play button under each coach reply and italic names in tool lines. The
play-by-play has confirmed drawing bugs, and the chalkboard design is blocked on the frame of
reference (T-2).
**Decided:** the picked-moment words on the timeline (option A) [R-0235]; the about page behind
an i, ✕ in the arrow's place; one icon-button size [R-0234]; the card slides the whole region;
who·what words [T-2]. Ruled and built from his own use, 20–22 September: the amber question mark
on the line is hidden for now, both where the line is empty and past the end for undated facts,
with the reasoning kept in comments and the drawing rule left standing [R-0359]; the amber
closing question in a coach reply stays, because it reads as bold and that is where the eye
should go [R-0358]; the back arrow inside an open cluster always closes the cluster rather than
only putting a picked event down [R-0362]; a noted event is a lead, so it raises the question of
order beside a shift the way a structural event does [R-0366]; the wide layout comes up for
anyone on a wide window, a phone turned on its side included [R-0367]; Return starts a new line
and only the send button sends [R-0368]; selecting an event and tapping "in chat" finds the words
even when the coach wrote them in the session on screen. Ruled on the drawings, 22 and 23
September: event dots sit on the line at one height always, or people get confused, and the soft
boxes round a cluster are good enough for the beta but do not feel right [R-0377]; the picture
spot always shows a picture, so a words-only view does not belong there, though a list could go
elsewhere later [R-0378]; the line gets a short sideways scroll built on what exists, rather than
another round of drawings [R-0381] — built and live, the recent years filling the width, the rest
one swipe away, never more than two screens, and an open cluster printing its real years; the
main view still needs one word for its name, and as the dots multiply the picture must keep
saying something at a glance rather than becoming a wall of dots nobody can tap [R-0402].
Added 2026-09-24 and 25, not yet numbered: new screens are allowed when thought through; the
coach's open questions are a third tab beside Events and People, showing only open questions it
asked, in "Food for thought" and "Facts to find", a tap putting the question in the message box
and a swipe left dismissing it; the tab is renamed "From the coach" with a third section,
"Impressions", where the coach's inferences can be pushed back on with "Doesn't fit" or
"Partly"; every label names all its people, the speaker included, superseding R-0457; the
picture band is 72 pixels tall instead of 66 so an event's title sits clear of its dot, with
touch targets sized to common conventions; the list button has no circle and sits at chip
height; more room between a reply's tool lines and its words; the close button lines up with
the ask button; a chip tap behaves like a dot tap, with a per-user switch back; SARF shifts as
people report them are remembered, isolated episodes, so no line or step graph of those shifts.
Ruled 2026-09-26/27, built and deployed: the timeline's views are one drawing rather than
separate redraws, selecting a cluster or event redraws the same view in place instead of
sliding a new one over it [R-0538, R-0540, R-0542]; the strip draws each cluster as one pill,
one screen wide, nothing merges [R-0543, R-0544]; the play-by-play is rebuilt on a code-drawn
family diagram, snapshot by snapshot, tap-through only [R-0545 to R-0570]. Ruled 2026-09-28: no
editor ever opens from tapping an event's words inside a cluster, since chat was always the real
way to edit an event, with the event list as the fallback [R-0572, supersedes R-0207]; the
timeline is not meant for selecting individual events, only clusters, because selecting a
cluster is how the play-by-play is reached [R-0573].

**The literature research (finished, written up, his verdicts in):** what was read — Family
Evaluation (Kerr and Bowen) and the SARF sources, the passages listed one per concept in
doc/PICTURE_IDEAS.md. What came out of it — fourteen concepts for the picture spot
drawn by three designers from those passages and from his own record, put through a critic and
an auditor; six survived, ranked: the line we have with a short sideways scroll; only words, one
line per cluster; the family drawn with the trouble lit and a strip of clusters beside it; a
stack of generations; the gap between a cluster's opening event and its symptom; a carved strip
of hills. The finding was that nothing beat the line, and each survivor says one thing the line
cannot, which argues for the picture changing with whatever the coach is talking about. What he
ruled — words-only is out, because the picture spot must hold a picture [R-0378]; the family
drawing needs the traditional diagram and automatic arrangement, so it is a goal for later
[R-0379]; the lanes of generations carry no message on a record where only one person has a
recorded change, and are kept in the corpus until there is data [R-0380]; the gap between what
opened a cluster and the symptom that followed is fundamental to a proper family evaluation and
is kept and tracked [R-0382]; build the scroll rather than draw more [R-0381]; and depth or
motion only where it communicates what flat cannot [R-0399]. What is unread or undecided — the
sources he approved for this reading were items 2, 3, 4, 5 and 7 of the list put to him, and the
rest of that list is unmined; his own idea that a cluster's height could mean how much clinical
signal sits under it is unruled; and no source has yet been read on what the picture should do
when a record holds several people's symptoms.

**The phone-app research (finished, written up, one round drawn from it):** what was read —
twenty-four small-screen data views from shipped apps, Garmin Connect's sleep views among them,
with Apple Health, Oura, Whoop, Bearable, Flighty and Carrot, each written up in
doc/MOBILE_VIEWS.md. What came out of it — each view mapped onto the eight things the
picture has to say, with three of the eight showable on his record today (where the history
gathers, the long quiet years, and nearness of a date to a symptom on two of his five clusters)
and five needing data the record does not hold (a named key shift per cluster, a symptom in a
second person, consequences in other people after the two deaths, functioning and relationship
shifts at the dates already on the line, and the older generations). Five hybrids came out of
that mapping and three were drawn as round 8 on the app's own line: one line of words above the
line survived, the gap drawn inside a cluster box was killed because the app spreads dots evenly
inside a box so the bracket contradicts its own words, and before-and-after on a tap was killed
as drawn because the app's cluster tap already opens the whole cluster — the idea belongs as a
mark inside that view. What is undecided — the three questions on the round 8 page below, and
whether the two unbuilt hybrids (a fixed row of words naming the newest cluster, and four
stacked sparklines one per variable) are worth drawing once the data exists. Standing rule
throughout: when a view cannot be drawn until the record holds more, say so plainly [R-0380].

A fault reported in the last drawing is explained and closed: a tap on a cluster there only
selected it and showed its title, because the brief gave the designer the tap language for dots
and left out the app's own behaviour, where a cluster slides in as a card [R-0224, R-0230,
R-0223, R-0213]; no ruling changed it and the app itself is unaffected.
**Open:** (1) [ruling] the coach writes the line of words above the picture, so every load spends
a model call on one sentence that can be wrong: may it put two things side by side when the
record holds only their dates, the way the drawn one pairs the 1994 move with the trouble
sleeping in 1996? On the round 8 page https://claude.ai/artifact/WrGWM6m2cXJfQ3FLHnNMu3 ; (2) [ruling] that sentence needs a row of its
own, so the picture grows from 132 to 154 pixels and the chat under it loses 22: is one line of
words worth that room? Same page; (3) [ruling] with the sentence there the line comes to rest
where the sentence points rather than at the present, so the first thing on screen is the middle
of the record instead of today: should the picture follow the words or always open on today?
Same page. He has tested the sideways scroll on the deployed app and says it works well.
The recommendation put to him, which is a recommendation and not his decision, is to build
nothing from round 8 now and to fold the line of words into the cluster work instead, where the
coach names each cluster's key shift; (4) [ruling] the earlier page on the crowded line https://claude.ai/artifact/Twf8XW5GHDVRiUWsxQcARj and the
brainstorm of concepts https://claude.ai/artifact/G5gYDqzhvar5KXPJAhtbzm carry their own decisions and are unanswered; the
withdrawn redraw is https://claude.ai/artifact/FzfjSGH6EQVt61vC5R2DFi ; (5) [ruling] whether a cluster's height should mean
how much clinical signal sits under it — which of the four variables moved, in how many people,
how close together — never the number of events; his own idea, unruled; (6) [build] two faults
of the line found while drawing round 8: at true scale the seven dots of the 2009 to 2011 cluster
merge into one solid bar, and the 1996 dot cannot be tapped because the 1997 dot's target covers
it; (7) [build] a third fault: the two-events-face-to-face drawing reads a row that does not
exist, so its second label and seam come out as nothing — nothing on his own path reaches it
yet; (8) [build] grouping is the coach's judgement with a one-line scope and the floor binds only
the automatic draft [R-0287]; the nodal ring stays and its flag follows the clinical definition
[R-0283]; no trend lines until real data [R-0284]; (9) [build] the event editor's relationship
fields; (10) [ruling] the pill strip's one-screen line (R-0543) contradicts the earlier
crowded-line ruling [R-0402]; not superseded until he says so. R-0381 no longer waits: he
confirmed the timeline's zoom, width, scroll and open position stay exactly what they were
before the pill strip, deployed 2026-09-28 [R-0577]; (11) [waiting] the gap between a cluster's
opening event and its symptom waits for a record with enough data [R-0382]; (12) [waiting] the
family drawing waits for the traditional diagram and automatic arrangement [R-0379], and the
lanes of generations wait for a record that carries shocks between households [R-0380];
(13) [build] a play button under each coach bubble that plays or replays that message, the way
the Claude app has one [R-0387]; (14) [ruling] which voice reads the replies: the phone's own
today, cloud neural voices at roughly a cent a reply, ElevenLabs at several times that, or
self-hosted models the box cannot run. Anything paid also waits on the measurement question on
the platform topic [R-0388]; (15) [ruling] three choices the impressions build made under his
general yes: "Partly" counts as push-back only once the reply is sent; "Doesn't fit" posts the
impression into the chat as a chip rather than plain words; the empty tab reads "Nothing from
the coach yet."; (16) [ruling] the SARF story: whether other kinds of shift may suggest a line;
the brainstorm recommends the coach naming each cluster's key shift in one sentence with its
caveat, and the coach noticing one person moving the same way three chapters running and asking
about it — neither is ruled or built, and it is a topic for Fable; (17) [waiting] what his own
record can show as it is, and a pass correcting events whose dates were guessed, both wait on a
read of his record that the permission checks refused; (18) [ruling] the two picture goldens
board-first-move and rest-dense60 wait on his approval; (19) [verify] a chip tap working like a
dot tap is built with a switch back and he has not tried it; four of the five play-by-play bugs
he confirmed [R-0526] were fixed and deployed 2026-09-26 [R-0532], as was events accepting a
move that targets its own mover [R-0527, R-0532]; (20) [waiting] the fifth, telling a separation
apart from an ongoing bond, and the caption words replacing "bonded"/"separated", both stay in
app words until the frame of reference lands [R-0532]; (21) [waiting] the chalkboard: how the coach
draws a story arc that fits every case, not only the one cluster tried, waits on the frame of
reference [R-0524, R-0525]; (22) [ruling] may an admin looking at another person's diagram ask the
coach to explain a cluster, which writes a message into that person's chat? The explain button is
hidden in the read-only view until Patrick rules; if the answer is no, that view could show a telling
that is already stored; (23) [ruling] where a cluster's actions live: on the cluster's (i) page, or in
the row under the timeline.
**2026-10-28 to 12-30 (FD-393 PR 168, merged):** on production: a tap on something in sight never scrolls
the timeline [R-0953]; the cluster's (i) page steps on the arrow keys and draws each event's mark on its
row [R-0954, R-0955]; the family button opens where a couple's married value was never set; another
person's diagram is read-only [R-0952]. Merged and not released: an arrow key with Cmd, Alt or Ctrl is
left to the browser.
**Lives in:** doc/PICTURE_IDEAS.md (the fourteen concepts, the passage behind each,
the critic's verdicts); doc/MOBILE_VIEWS.md (the twenty-four phone views, the mapping
onto the eight messages, the five hybrids); doc/archive/2026-09-UI_GAP.md; REVIEW_LOG.md round 5;
STATE.md; doc/FRAGMENT_CONVENTIONS.md; the drawings and their verdict files in
btcopilot-sources/fd-corpus/design/round6, round7 and round8; the published pages
https://claude.ai/artifact/Twf8XW5GHDVRiUWsxQcARj , https://claude.ai/artifact/FzfjSGH6EQVt61vC5R2DFi , https://claude.ai/artifact/G5gYDqzhvar5KXPJAhtbzm and https://claude.ai/artifact/WrGWM6m2cXJfQ3FLHnNMu3 ; the open-questions mockups
https://claude.ai/artifact/XSmWsbSEdyChP1SM6AHKMd and the impressions mockups
https://claude.ai/artifact/AfUU6Pzq2vaLPm3QvY7BH7 ; the SARF brainstorm and the two build
contracts in the private corpus's session-dc02180f/; the play-by-play step shots, the sheet and
the survey of 56 clusters in the private corpus's session-b147ab7f/; the play-by-play build
brief at btcopilot-sources/fd-corpus/design/playbyplay-snapshots/BUILD_BRIEF.md.
**Next action:** he tests the 8ad08dc batch on production, including the pill strip and the
restored timeline zoom, and rules on whether R-0402 is superseded by it (R-0381 is resolved,
standing); the chalkboard and the SARF story resume on Fable after the frame.
**Updated:** 2026-12-30.

## T-6 · Clusters by example

**Status:** the fault he found — clusters appearing and vanishing between messages — is fixed
and live: the model is handed the clusters that already exist and keeps them unless there is a
stated reason in the story to change one.
**Decided:** the rules make the candidates, the model names them and gives a reason
[R-0193, R-0194]; the floor is three events, enforced at the commit; user groupings under the
old floor are grandfathered. Ruled 2026-09-22 and 23, and built: which events belong together is
a judgement under Bowen theory rather than a rule about dates, so the coach's own guidelines do
it, keeping what exists so the picture does not thrash and reshaping only on a strong reason
[R-0371]; no fixed stretch of time bounds one, and the work is sculpting rather than rewriting
[R-0374]; a birth, marriage, divorce or death opens a chapter and the shifts recorded around it
are what the chapter is about [R-0375]; nothing on the picture draws what changed between one
reading and the next — when it changes the coach says so in ordinary conversation [R-0372]; and
the coach never says the word for these groupings, nor that an event was added to one, because
that is technical: it talks about the story [R-0373]. What one should show, taken from the
sources: which single shift matters most, who has been carrying the trouble and that it passed between people, the start
event and what followed, dates lining up with a symptom shown as nearness and never as proof,
and never a count [R-0376].
**Open:** (1) [build] the model does not yet name the one key shift of each grouping, nor who
carries the trouble in it, which is what the picture has to show [R-0376]; (2) [ruling]
he has marked no example clusters yet, and the examples are the input only he can give;
(3) [waiting] cluster quality on anyone else's record stays unmeasured until the coding loop
produces numbers. (4) [build] the FD-381 cluster catch-up stops on a person who has no name (listed on FD-390).
**Lives in:** btcopilot/clusters.py; the grouping prompt in the private prompt files;
doc/CLUSTERS.md "When a cluster looks wrong" (how a new session evaluates a cluster discrepancy against the F1 suite [R-0857]);
doc/PICTURE_IDEAS.md; the drawings in btcopilot-sources/fd-corpus/design/ and
their pages https://claude.ai/artifact/FzfjSGH6EQVt61vC5R2DFi , https://claude.ai/artifact/G5gYDqzhvar5KXPJAhtbzm and https://claude.ai/artifact/WrGWM6m2cXJfQ3FLHnNMu3 .
**2026-10-24 to 27 (FD-389 PR 166 and FD-390 PR 167, both merged; session "First Coding Bugs"):** The cluster catch-up regrouped, on every run, each diagram where nobody on it is the person it is about, because the store and the check built the grouping's cache key differently; one function now builds the key for both. A dry run on a fresh production copy found the same ten diagrams to group before and after the fix. Deployed 2026-10-27.
**Next action:** nothing on clusters from this session; the prompt stays frozen at version 20 on Gemini [R-0872].
**Updated:** 2026-10-27.

**2026-10-08 (FD-375):** the reading is settled: a cluster is a loose hypothesis of a broader family process, none spans more than ten years, none is named by its years, one reading per family so none overlap, and the coach asks about the wider family around its years [R-0841 to R-0846]; DETECTION_VERSION 9. Details in doc/CLUSTERS.md; clusters also show as hypothesis chips on the case report's guess card (T-19).

**2026-12-30 (FD-395, T-22):** the branch moves cluster detection from Gemini 3.1 Flash-Lite to Gemini 3.5 Flash-Lite with the other calls [R-1039, R-1043, R-1069]; the prompt is unchanged. One try on a fresh copy of production drew none of the five clusters the app had made on Patrick's own diagram. Not released. After the deploy the catch-up `flask admin diagrams regroup --every` regroups the stored clusters.

## T-7 · The drawn family and auto-arrange

**Status:** off the path, on the list [R-0240].
**Decided:** the agent loop's family-structure data is built before this; the family picture follows
later as one more picture level, auto-arranged first, hand layout after.
**Open:** (1) [waiting] whether auto-arrange works well enough on agent-loop data is untested,
and cannot be tested until the coding work produces structure data.
**Lives in:** btcopilot/arrange/, the training app's SVG renderer, familydiagram plan doc
2026-05-02--auto-arrange-layout.md.
**Next action:** none until T-3 produces structure data.
**Updated:** 2026-09-11.

## T-8 · Isolation of the Personal package (option A)

**Status:** largely overtaken by the platform reset and the separate database. The chat app no
longer shares a database, a migration chain, a user table or a prompt file with Pro; what is
left of the original ruling is the lint-held package boundary inside the repo.
**Decided:** isolate the Personal app with a package boundary inside btcopilot; a single adapter module is the sole
importer of Pro code and the shared schema, enforced by a lint rule; a second service can come later, but not a separate
repository [R-0233]. Since then: the chat app takes its own database and its own accounts, and
old Pro users are imported once rather than shared live [R-0327]; the review package is already
isolated and a test asserts it [R-0245].
**Open:** (1) [build] the lint rule holding the adapter as the only importer is still unwritten;
(2) [verify] the importer of the old Pro users and diagrams has been dry-run only, never run
against a real dump.
**Lives in:** doc/archive/2026-09-ISOLATION_OPTIONS.md; doc/PLATFORM_BUILD.md steps 6 and 7;
btcopilot/review/.
**Next action:** after Patrick's walk, with the platform work.
**Updated:** 2026-09-14.

## T-9 · How sessions run (process)

**Status:** binding; extended 2026-09-12/13/14, 2026-09-24/25, 2026-10-01 and 02.
**Decided:** everything in doc/HOW_THIS_PROJECT_WORKS.md plus: never coin a term;
build only on an explicit go; mockups are drawn with the app's own stylesheet; the flush at
session end is `/two-clocks` and is idempotent; sub-agents do the work, one status line only
[R-0248]; he is Patrick, never "Patrick" [R-0261]; artifacts are UI drawings, never text
documents [R-0255]; every turn on a design topic shows drawn options [R-0256, R-0260]. Added
this session: he wants replies cut to about a quarter length — just the answer and the one thing he
does next, nothing restated [R-0304]; the dev flow is build the batch, stand the sandbox up on
fixtures with history kept, verify independently in real browsers, fix, then hand him one
document of numbered walks in plain words with the sign-in links [R-0306]; fixture data is
realistic, because filler hides what a screen shows [R-0307]; the corpus's own vocabulary is
not his, so it is said in plain words; an Opus-level auditor watches wall-clock time, that no
suite is run too early or unfiltered, and that tests are derived from rulings [R-0331]; the
chat app's tests are their own suite, filtered to the changed component and run whole once at
the end [R-0332]. Added 2026-09-15: someone other than the builder walks the document step by step, in a real
browser, on the same fixture accounts, before it reaches him, and
every step that does not match the screen is corrected first [R-0343]; the document carries its
sign-in link in every section, puts one action in a step, and colours the action verb [R-0337];
agents may keep editing the front end while he walks, because a page reload is acceptable
[R-0338].
Added this session: the branch instructions now carry the correction that sub-agents do the
mechanical work while the coordinator holds one-line summaries, relays nothing while a run is
going, and posts one message at the end; and that no verification walk ever runs against the live
site, because nine scratch accounts made that way turned up on Patrick's own dashboard — walks
run against the development server on his Mac instead. Added 2026-09-21 to 23, from his own use and the drawing rounds: he reports bugs, comments and
brainstorms continuously while he uses the app, and every one is written down as it arrives and
fixed only when he says to fix it [R-0383]; a status line never leaves a thing open ended — it
says whether it is done and what happens next [R-0384]; nothing is called fixed on reasoning, only
on evidence from the real call with the real prompt [R-0385]; before research begins, the list of
sources to be read goes to him so he can confirm they are the right ones [R-0395]; what gets found is
folded into the conversation instead of left for him to dig out of documents later, and those
documents themselves stay in the project [R-0397]; the flush records where each research thread
stands, so he can pick it up where he left off [R-0401]; the admin path and the dashboards belong
to the other session, and the two keep to their own work, meeting only over code they both touch in the shared
worktree and on the box [R-0391]; exactly one test account exists and is reused [R-0393]; and
trying things stops happening on the live server; a dev server on his Mac comes next, reachable
from his phone over Tailscale as the next step, timing open, while testing continues on the box
with the first beta users meanwhile [R-0403]. From the drawing rounds: a drawing is published as a page, never left as a file on disk; a separate agent reviews
every frame before he sees it and only survivors are published; a page gives direction and a
recommendation rather than a menu, with the prose cut to what he must decide; motion or depth is
used only when it says something flat cannot; a drawing's tap behaves exactly as the app's tap
does, built on the app's own picture code; and a frame a stranger cannot read unaided has failed,
because users never see the prose beside it [R-0398]; clever technology earns its place only
where it communicates what flat space cannot, and rotation for its own sake communicates nothing
[R-0399]; and a gallery passes an aesthetic critique, an argument between agents if that is what
it takes, before he sees it [R-0396]. Added 2026-09-24 and 25, not yet numbered: brainstorm topics are taken one at a time, and
anything brought to him comes one related chunk at a time; development runs in an agent team so
the coordinator talks to him at product level; mockups are always published as artifacts, and
while he is on his phone everything reaches him through artifacts without permission dialogs;
the session tells him when to switch between Opus and Fable; a build for him to test is
deployed from the branch, never by merging, and the session's own testing against the 14-point
pre-deploy bar is what makes that safe; every real-model spend is asked for first and happens
only at the end of a batch when a prompt or tool changed, the sandbox running on a local model
by default; agents must be able to run what the work needs on the production box. Added
2026-09-26: replies to him are specific and carry only what changes his decision, never
echoing his words or raising questions that are not open [R-0523]; agent chatter is never
relayed and the final message stands alone [R-0025]; the rulings on a topic are read before
any coach behaviour is proposed; testing does not spend on every run, and a paid response is
saved and replayed [R-0531]; design starts from his clinical frame, not the model's training
[R-0524]. Added 2026-09-28: development stays in a single worktree per ticket rather than
spinning up many branches; parallel builds are fine, but the merge rules exist only to guard
master, not to justify multiplying branches [R-0575]. Added 2026-10-01 and 02: a release happens only on his message naming it [R-0670]; a PR description lists user-facing changes then developer-facing ones [R-0650] and says what changed, with status and updates in PR comments [R-0671]; the default test suite runs on SQLite with no Postgres server, and tests that need Postgres are a separate integration suite run with `--integration` [R-0627]; confirmed rulings are appended to the store by the session itself [R-0667]; every sandbox comes with one reusable link that signs him in as an admin [R-0678]; the clone under theapp is deprecated and kept only for the legacy app, and ticket worktrees for this project belong under the standalone clone [R-0677] (this session's worktree was made in the deprecated clone by mistake); the commit hook for builders takes a base branch and keeps one file list per builder [R-0575].
Added 2026-10-01, in CLAUDE.md, no ids
yet: new work is batched into the session's open ticket branch (FD-367 now), not a new ticket or
PR; an unattended run never prompts a human — no rm -rf, sudo, kill or interactive command in any
brief, scratch files left in a gitignored folder; the coordinator reads only briefs and reports,
and grounding reads go to a reader that returns a one-page summary; a mockup is the app's own
code running, pixel for pixel, never a drawn stand-in; a status line carries no placeholder
chatter. Learned the same day about the Workflow tool: never message an agent inside a Workflow
run, because that forks a copy of it; changing a shared prompt text in a Workflow script changes
the earlier stages' cache keys and restarts them.
Added 2026-10-02, in CLAUDE.md, no ids yet: nothing implies more than the record holds — a reading
carries what it rests on and the record's coverage, and a thin record gets "not enough in the
record to choose a reading", never a thesis; every mockup frame says proposal, view or
alternative; piled-up prose in a feature is the flag for a visual form, while a first iteration
may carry some reading; desktop frames in galleries at full size. The efficiency skill in
Patrick's new form (merged into the private corpus clone from master together with the
token-optimization skill, abccc30) ran its check this session and gained criteria 66 to 68 from
this session's own failures — no message to an agent that runs inside a Workflow, because it
forks a copy that edits the same files; a Workflow script's shared prompt text is frozen once a
stage has run, because editing it restarts the earlier stages; unattended runs never prompt —
with bindings written for the session. Its rule 60 says a session ends after its flush and the
next round starts in a new session from the notes on the branch; the FD-367 session ended that
way on 2026-10-02.
**Open:** (1) [build] the permission checks still refuse production reads, a test sign-in
link on the box and reads of personal data; the answer so far is that he restarts in bypass
mode, which his settings already default to; (2) [ruling] five rulings of this session were
decided by an agent under his general yes and wait on his word (listed in the private corpus's
RULINGS_TO_APPEND_2026-09-25.md).
**Lives in:** doc/HOW_THIS_PROJECT_WORKS.md; the private corpus's PREDEPLOY_TESTING_RULES.md; doc/TEST_STRATEGY.md;
btcopilot/CLAUDE.md; .claude/skills/two-clocks/SKILL.md; bin/flushcheck.py; bin/t; the efficiency
skill at ~/.claude/skills/efficiency/ (ACCEPTANCE_CRITERIA.md, references/corrections.md), mirrored
in the private corpus under claude-user/skills/efficiency/.
**Next action:** he restarts in bypass mode.
**Updated:** 2026-10-02.

**2026-12-30 (FD-395, T-22), added:** what he must notice is in the walk, and no walk goes out while an open choice would change it [R-1036, R-1037]; a model is chosen by a trial [R-1038]; nothing is shown to him that is about to be rebuilt [R-1045, R-1046]; questions are asked up front [R-1060]; GitGuardian's alert on the encrypted rulings is never raised with him [R-1067]; scope and the order of walks while a pull request is being finished [R-1073, R-1074].

## T-10 · Project memory: the two clocks, the flush, the trace

**Status:** the two clocks are the working system of record; the trace and dashboard pages are kept for
the record only, not as things Patrick reads. The work is in a standalone clone since 2026-09-28; the
private corpus is an optional clone inside it, and doc/SETUP.md is how a new machine gets going. On a
machine with the sops key a session writes the rulings store itself. The store's 90-day audit was done
on 2026-12-28: 410 rulings read, six marked superseded, the stamp moved. Each ticket has a folder in the
private corpus, workstreams/<ticket>/, whose PURPOSE.md a new session reads first.
**Decided:** one thought-and-decision trace in the order of Patrick's own statements, mined
from the transcripts; the flush is idempotent and topics are picked up by name; he never runs a
command — he reads pages or files; the register and dashboard pages are retired, his word
2026-09-11, too verbose to read. The oracle store is in this repo encrypted with sops, with his
own key as a recipient; agents may not decrypt it [R-0451]. Added 2026-09-25, not yet numbered:
the move to ~/btcopilot copies no sessions — the FD-362-onward sessions are reopened by id, from
a list with dates and topics kept in the private corpus — and carries over the memories that
apply; ~/theapp becomes the legacy home for master-legacy and the familydiagram release branches.
**Open:** (1) [build] the word lists still leave records the ledger cannot assign to a topic, and every
trace name no flush has rewritten is a machine guess; (2) [build] revision chains between rulings do not
draw; (3) [build] nine rulings a later one replaces are still marked live because tests cite them: point
those tests at the later ruling, then mark each (the list is section 2 of
private/oracle/AUDIT_2026-12-28.md); (4) [ruling] the store's README says an audit is put to Patrick item
by item, and the one of 2026-12-28 was decided by Claude under his later statement of 2026-10-18: should
the README say that from now on; (5) [verify] the secret scan on a pull request can fail on a chance match
in the store's encrypted text, as it did on PR 168 (incident 39186771, a false match; the scan is not
required for a merge); (6) [build] The three pages (the topics page, the dashboard and the screens page)
were not refreshed by the flush of 2026-12-30: the publishing tool now requires the whole generated file
to be read first, the dashboard is about 5 MB, and the screens page's generator writes one external link
(under "The play-by-play") without target="_blank" rel="noopener".
**Lives in:** .claude/skills/two-clocks/; doc/{TOPICS.md,HISTORY.md}; private/oracle/
(encrypted); the private corpus's HANDOVER_2026-09-25-FD363.md (with the session list),
RULINGS_TO_APPEND_2026-09-25.md and session-dc02180f/MIGRATION_PLAN.md.
**Next action:** repoint the tests of item 3 when one of those test files is next edited.
**Updated:** 2026-12-30.

## T-11 · Platform reset: repo, deployment, billing, identity, admin

**Status:** the app is live at https://familydiagram.com/app with its certificate, its database
and Patrick's account, at commit ec757d5 and migration 1b00000000ad since 2026-09-25, on its
own production key; he has chatted with the coach from his phone, and the invite mail has been
sent and received. Deploys roll without dropping a request. Datadog is gone; Grafana Cloud replaced
it and FD-374 then replaced Grafana Cloud with the box's own disk and Patrick's laptop. Every coach call now reads most of its words from the model's cache and writes
what it cost to a table. fdserver is out of this ticket and the Pro backend has its own
maintenance branch. A second session owns the dashboards, the command line the bot drives and the
per-call cost rows; it shares this branch and commits within minutes of each change. Since
2026-10-01 (commit 666486bb on FD-367, c14e053b after the 2026-10-02 rebase, not deployed) the
app's model calls go through Amazon
Bedrock on a machine signed in to Bedrock, and Gemini is out of the coach and the side-by-side
testing; on production Gemini still only groups events into clusters.
**Decided:** one public repo; every prompt is one encrypted file with shared fragments, one key
pair per machine, private keys never copied; files naming real people never enter a repo. The
chat app has its own 2 GB droplet with Caddy and backups; the old droplet stays for the Pro
desktop app. Stripe owns money only, with tokens metered in our own table and a hard cap. No
admin web app: an agent runs a command line. The coach stays on Claude Opus 4.6 with thinking;
launch US-only with Stripe Tax on. The chat app starts over with its own accounts on its own
database [R-0327]; the region is sfo3 [R-0330]; Claude creates the droplet and changes DNS only
on his explicit confirmation each time [R-0353]; pricing waits for the first bill [R-0354]; the
beta starts from empty records [R-0355]; the app is served at familydiagram.com/app while
everything else on familydiagram.com keeps redirecting to alaskafamilysystems.com/family-diagram
[R-0356]; he granted DNS and production access to get it running [R-0357]. Observability was
ruled Datadog [R-0328] and this session moved it to Grafana Cloud Free, which covers metrics,
logs, traces and browser sessions at no cost and is the stack Patrick already runs at work
[R-0370]; self-hosting the stores on the 2 GB box and running them on his laptop were both set
aside then. On 2026-10-06 (FD-374) the laptop was chosen after all, because Cloud keeps only
14 days: doc/MONITORING.md. No health information of any kind goes into a log, a metric, a trace or a session
recording.
Added 2026-09-25, not yet numbered: production and testing use separate Anthropic keys — the box
runs on the new production key and the old key is off it, every test path spends the testing
key and fails loudly without it; a deploy for him to test is a release run dispatched from the
ticket branch, never a merge; agents must be able to run what the work needs on the box.
Added 2026-10-01, no ids yet: on a Bedrock machine (CLAUDE_CODE_USE_BEDROCK set) every model
call the app makes in testing goes through Bedrock on the machine's AWS sign-in, with no key and
no key fallback — a missing sign-in stops the app at startup; a provider setting
(BTCOPILOT_MODEL_PROVIDER, anthropic or bedrock) picks the path, with Bedrock chosen by itself on
a Bedrock machine, the models mapped to us-west-2 inference profiles, the sonnet alias included;
Gemini is dropped from the coach and from side-by-side (shadow) testing because it matched
Sonnet in performance and cost, and Gemini-named helper calls (cluster grouping, the coach eval
judge, the synthetic suite) run on Sonnet 5.5 on a Bedrock machine; a stored shadow list naming
an alias the app no longer offers is cleaned at that person's next turn — the alias dropped with a
warning and the setting written back without it (the check sits in the shadow expiry function
since the rebase onto master's FD-368 work), never a failed turn; the sandbox's real mode needs no
key on a Bedrock machine. Proof: one real Opus 5.5 call through the coach path on Bedrock
answered; 949 unit tests passed at the build and 1086 after the rebase, with the web build green.
Updated 2026-12-29 (FD-395, R-1039): the `sonnet` alias is Sonnet 5.6, the coach's default is
Opus 5.6, and Haiku 5.5 answers the Gemini-named calls on a Bedrock machine, each mapped to its
us. inference profile.
**Live on the box:** droplet familydiagram-app at 209.38.135.250 in sfo3; five containers — the
web app, the worker, Postgres, Redis and Caddy; secrets in a root-owned file every compose
command passes; the migration chain rewritten in dependency order because Postgres refuses a
foreign key to a table that does not exist yet, and the database at its head revision; the root
and www records pointing at the box; Caddy holding the certificate; the app mounted at /app.
**Built this session:** seven faults that stopped the very first coach turn — the twelve shared
prompt fragments never re-encrypted for the box's key, three tool meanings missing from the
private prompt that the tools now require, the Anthropic client library pulled forward to a
version that drops an argument the app passes in six places, the public prompt directory missing
from the installed package, and the Gemini key having no home in the secrets template. A test
now fails when any setting the app reads without a fallback has no home on the box. Dependencies
are their own image layer, so a build is minutes rather than twelve. Every deploy keeps the old
container answering until the new one is healthy: 106 probes during a roll, none failed. The
coach turn now runs on the server independent of the request and streams, with its log going
through Redis at the address the box sets [R-0369]; the first deploy of that broke every message
because the app looked for Redis on the local machine, and was rolled back in two minutes.
**Built later the same day:** every coach call reads the fixed coaching text and the tool
definitions from the model's cache, and each step of a turn reuses the steps before it. Measured
live on one four-step turn: each step read between 10,200 and 10,800 words from cache and paid
full price for between 86 and 360 new ones; the fixed coaching text alone is 3,893. Every call
also writes a row saying who it was for, which model, four counts of words and what it cost. The
command line that runs the site now previews and stops before anything that changes data unless
it is told to go ahead, and Patrick's own assistant reaches it over one pinned key on the box.
**Ruled this session:** the Pro backend continues on its own branch with the same release flow,
so a merged bug fix rebuilds the image and deploys the old box [R-0386]; cost over time per user
has to reach the dashboards, and the brainstorm about leaving Datadog ran in a separate session
that reported back by message rather than filling this one [R-0389]; his own model in openclaw
administers the site from a markdown file linked in its instructions and kept current with the
deployed source, running read-only commands freely and confirming anything destructive [R-0390];
prompt caching is used on every coach call because the cost is already noticeable [R-0392]; the
old committed compose values were never exposed because that repository is private, so there is
no rotation, and its branches for this work are deleted [R-0394]; and the scratch accounts are
deleted with one test account kept and reused [R-0393].
**The Pro maintenance stream:** master on btcopilot is tagged `pre-chat-first`; a `master-legacy`
branch starts there, is protected like master, builds an image tagged `:legacy` on every merge
and deploys the old box. btcopilot PR #137 and fdserver PR #31 carry the last two pieces and
await his merge.
**Open:** (1) [ruling] no feature that costs money per use is switched on until each beta user
can see their own use and what it costs, and that measurement sits inside the learning this app
exists for — will people pay for it, and do they like it. The example on the table is a paid
voice reading the coach's replies at roughly one cent a reply: he tabled it rather than dropping
it, and money out of his own pocket is the lesser of his two concerns. What those measures are
has not been designed. (2) [build] freeze the old droplet for Pro. (3) [build] money
through Stripe: account, keys and the price, after the first bill [R-0354]. (4) [build] archive
the fdserver repo once nothing refers to it. (5) [verify] production still has no automated
database backup. (6) [verify] one invite driven from his
Discord assistant end to end has never been done. (7) [build] three loose ends on the
dashboards, all the other session's: the form for the browser session recordings, per-container
figures after the metrics agent was remounted, and revoking the administrator token used to set
the stack up. (8) [waiting] the dashboards are built but not on the box: deploying them
needs the Grafana token there, a refresh of the dependency lock at the workspace root that only
Patrick can run, and a release build. (9) [build] FD-391: the live stream holds one server thread per open page (one worker, eight threads), so a handful of open pages can starve the server. (10) [build] the model-calls ledger prices Gemini Flash calls at the Opus rate, so the eval spend it shows is too high. (11) [waiting] the deploy lock names FD-393, whose pull request is merged; it moves when Patrick names the session that takes it.
**Note for the next session:** the permission classifier refuses a sub-agent both `sops
updatekeys`, because it writes the secret store, and `docker compose pull` and `up` on the box,
because that is a production deploy. Production reads on the box are refused to sub-agents too.
Those run at the top level on Patrick's direct grant.
**Lives in:** deploy/ (compose, Caddyfile, secrets template, README, the release workflow
and the four appcast feeds); doc/PLATFORM_BUILD.md; doc/MONITORING.md (FD-374: monitoring
moves off Grafana Cloud to the box's disk and Patrick's laptop); doc/archive/2026-09-DATADOG.md;
private/prompts/ and private/oracle/, encrypted; the Bedrock path in btcopilot/provider.py,
btcopilot/llmutil.py, btcopilot/shadow.py (the expiry check that cleans a stale alias),
btcopilot/tests/test_provider.py, doc/SETUP.md section 6,
deploy/secrets.env.example, on branch FD-367 (draft PR #146).
**Deploys, 2026-09-26:** the release workflow's deploy job reads the host, user and key from a
GitHub environment named production that only branch FD-363 may use, runs only on a manual
dispatch and checks out the dispatched commit on the box [R-0530]. Until then every deploy ran
by hand on the box because the host setting was missing. A repository-wide host setting that
would have deployed master was created and removed the same hour. The first dispatch through
the environment ran 2026-09-26 (commit 2a797b0); four more followed through 2026-09-28
(f66d603, cf62be6, 07b9d8b, 8ad08dc).
**Deploy, 2026-09-28: commit 07b9d8b.** The first release attempt of the day failed: the box's
disk was full, about 48 GB of unpruned untagged docker images left by earlier deploys; pruned
by hand. Open: (9) [build] the release workflow should prune old docker images itself so a full
disk does not stop a deploy again; (10) [build] a later ticket branch needs the environment's
branch rule widened before it can deploy. Added 2026-10-01: (11) [verify] one coach turn through
the whole sandbox stack on a Bedrock machine is unproven — the kit starts a local redis-server
binary the Bedrock laptop lacks, and installing it needs sudo; (12) [verify] after FD-367 rolls
out, a shadow list on the box naming a Gemini alias is cleaned by the app at that person's next
turn (the command in doc/STATE.md's Bedrock section resets one by hand if wanted); (13) [waiting]
FD-367 was rebased onto master at cde55050 on 2026-10-02 (head 1dd16d2a), keeping master's newer
rules in CLAUDE.md; the force push of the rebased branch is Patrick's (the repo guard refuses it
to agents), and until it lands origin/FD-367 and PR #146 show the old history; (14) [waiting] the Bedrock tests cite R-0000 until a
keyed session assigns the id (T-10).
**Deploy, 2026-09-28: commit 8ad08dc, database 1b00000000b4, run 36443507214.** Carried the
restored timeline zoom, explain's per-cluster caching, and the observations table feeding the
tuning queue on the quality dashboard.
**2026-10-24 to 27 (FD-389 PR 166 and FD-390 PR 167, both merged; session "First Coding Bugs"):** A deploy lost one of Patrick's coach replies mid-turn on 2026-10-26: the worker was stopped after ten seconds. Now a deploy waits for the turn in flight up to 30 minutes per worker and stops only a runaway [R-0950], the release step allows 75 minutes, migrations run before the worker rolls and only add, Redis and Postgres are never restarted by a deploy unless their own settings changed, the worker renews its hold on the session every minute and keeps it through a Redis error, a turn whose worker died ends as failed and can be tried again, and the live stream closes instead of running on. Four deploys from FD-389 and FD-390 went out with a backup first; the last, fd41ff7c at 01:33 UTC 2026-10-28, rolled with zero errors. FD-391 (an event-driven server worker, Patrick's pick for the live stream holding one server thread per open page) is queued, not started.
**2026-12-01 to 22 (FD-393 PR 168, merged 2026-12-30):** nine releases from the ticket branch, each after a
backup; the table is in doc/STATE.md. The server no longer replaces its one worker after a count of
requests, which had stopped the site for about two and a half minutes each time while a page was open
[R-1002]. A release brief checks by name that every setting the changed code reads is on the box, after a
missing one stopped the ballot build. The next release from master or a branch cut from it migrates
nothing for FD-393: production is already at 1b00000000c8.
**Next action:** FD-391 when Patrick starts it; the deploy lock moves on his word.
**Updated:** 2026-12-30.

## T-12 · The learning loop: a scout that looks outward and a review of the scout

**Status:** built and wired into the flush; never run.
**Decided:** a scout runs in this repo, reads the process docs, the week's history and his own
typed statements out of the session transcripts, researches current agentic-development
practice, and writes at most ten ranked items, each with a source, why it matters here, the
exact file and line it would change, and one prediction against one of four measured numbers —
hours from brief to walk, his findings per walk, re-walks per screen, suite minutes; it opens
draft pull requests touching only process files and never applies its own proposals [R-0333].
Everything proposed at either level comes from a cited development outside this project, with a
link and a date [R-0335]. The scout and the loop review were later retired [R-0420]. The loop is local and event-driven, not scheduled: the flush invokes the scout after
any build that handed him a walk, and the review after every fourth scout run or two measured
outcomes; two cloud routines exist as a fallback for weeks with no build and stay disabled
[R-0336]. Kill rules: fewer than one proposal in six merged after eight runs retires the scout;
a merged change that does not move its number within two builds stops that kind of proposal.
**Open:** (1) [waiting] the first scout run has still not happened: it reads a fixed list of
accounts on X.com through the Chrome extension, the extension was not connected on 15 September
either, and the run waits rather than skipping the source; (2) [verify] none of the four baseline numbers
has been measured twice, so no prediction can yet be scored.
**Lives in:** doc/archive/2026-09-SCOUT.md (the ledger and the counts);
.claude/skills/scout/SKILL.md; .claude/skills/loop-review/SKILL.md; the two disabled cloud
routines.
**Next action:** connect the Chrome extension, then the next flush after a walk runs the scout.
**Updated:** 2026-09-15.

## T-13 · Tuning signals: refusals, retries and failures dashboarded and queued for his review

**Status:** built and deployed 2026-09-28 (commit 8ad08dc). Explain no longer spends a model call
retelling a cluster's play-by-play when nothing about it changed. Six new kinds of failure —
tool_refused, play_refused, play_failed, turn_failed, step_cap, turn_declined — are logged as
observations, grouped into a queue of at most ten, and shown on the quality dashboard's new
"Tuning queue" panel. Nothing has been rejected from the queue yet; he has not looked at it.
**Decided:** the app's standing architectural rule is that nothing it does goes to waste —
whatever the app or the coach does should be turned into data that makes that part of the app
better over time [R-0517]. He widened that on 2026-09-28: any hint that a piece of the coach or
the app needs work — his example was the warning logged when a tool call is refused and then
retried — should be caught on its own, put on a dashboard, and turned into a short list of fixes
for him to wave through or turn down; he wants the net cast wide, stopping only short of turning
it into a research project for him, with the list he actually reads held to around ten things at
a time [R-0578]. Sending a bad tool call back to the coach with a logged warning and one more try,
instead of letting the whole turn fail, is the approved shape behind that first example [R-0579].
Explain no longer pays for a fresh telling of a cluster when nothing about it moved: it hands
back the last telling it already wrote, keyed to a fingerprint of everything that telling reads,
and pays again only once that fingerprint changes [R-0576]. The fingerprint — the play's `digest`
column — takes in the cluster, its events, the people drawn and their parents, every bond
touching one of them including married state, and the wording of the play prompt itself, so
tuning the prompt also earns a fresh telling.
**Open:** (1) [verify] the Tuning queue panel and `flask admin observations queue` /
`observations reject <key>` are live but he has not opened them or rejected anything; (2) [build]
which further failure modes belong in the six observation kinds is an ongoing judgement call
each time a new one turns up, per R-0578's "be aggressive"; (3) [waiting] whether a queue of ten
groups is the right size in practice waits on him seeing a real queue; (4) [verify] whether a
saved play-by-play still replays correctly across a session boundary (the commit note says "a
play from another session is copied into this one") is proven only by the code, not by a walk.
**Lives in:** btcopilot/observer.py, btcopilot/tuning.py, btcopilot/playturn.py,
btcopilot/turns.py, btcopilot/models/observation.py, btcopilot/models/observationreject.py,
btcopilot/admin/observations.py, btcopilot/migrations/versions/1b00000000b4_plays_and_observations.py,
deploy/grafana/fd-quality.json (the "Tuning queue" panel), .claude/skills/fd-admin/SKILL.md.
**Next action:** he opens the quality dashboard's Tuning queue panel and runs `flask admin
observations queue` on the box, and rules on whether the six tracked kinds and the ten-group cap
are right.
**Updated:** 2026-09-28.

## T-14 · Feedback loops: every place the project collects something to drive an action

**Status:** the ledger and the `/product-owner` skill are in the repo; the skill has run once (2026-09-30). Since 2026-10-02 the ledger has a status Open for a loop that collects data with no automated way yet to improve the product from it, and two loops carry it: the notes people write with a vote in the chat, and the acceptable and best marks on those votes.
**Decided:** every signal a loop is needed is tracked, dashboarded and queued for his yes or no
[R-0578]; no automated digest (2026-09-28), so the skill runs only when he asks, with one Fable
call ranking at most five recommendations toward product-market fit. Added 2026-10-02: the learning loops run on what real beta users do, not on synthetic clients [R-0665]; a loop with data and no automated step to act on it is named Open in the ledger, parked, and others like it are watched for [R-0668].
**Open:** (1) [ruling] the first run's proposed ledger diff awaits his yes; (2) [build] nothing collects whether anyone felt a shift, the goal's own test; (3) [waiting] turning the notes on votes into a rubric is parked until he asks [R-0668]; (4) [waiting] nothing yet turns the acceptable and best marks into a product change; parked the same way.
**Lives in:** doc/FEEDBACK_LOOPS.md; btcopilot/tests/test_feedbackloops.py;
.claude/skills/product-owner/SKILL.md; doc/log/product-owner/.
**Next action:** he reads the first run's five lines and rules on its ledger diff.
**Updated:** 2026-10-02.

## T-15 · Notices and notifications

**Status:** deployed in 3.2026.9.30.1.
**Decided:** two tables, `notices` (the message and its audience, once) and `notifications` (one
row per delivery); an in-app notice is a card above the message box, never in the thread, then a
Notices page in the account view [queued R-0613]; every notification is first a coach message
when it comes from the coach [queued R-0608]; auditors get task notices and reminders [queued
R-0612]. Added 2026-10-02: every message the app sends a person, emails and notifications alike, gets a design pass and must not look dated [R-0619].
**Open:** (1) [build] someone who joins an audience after a notice was sent gets it in the app
only; (2) [waiting] the queued rulings wait for his key. (3) [build] the design pass for emails and notifications is owed and parked until he asks [R-0619].
**Lives in:** doc/API.md (Notifications); doc/SCREENS.md; `flask admin notice send` and `notice
list`; doc/FEEDBACK_LOOPS.md row 9.
**Next action:** he sends the first real notice.
**Updated:** 2026-10-02.

## T-16 · Bug reports and feedback

**Status:** deployed in 3.2026.9.30.1; the coach's report tool has not offered a report on
production yet.
**Decided:** a modal sheet from the bottom, only from the coach's offers, never touching the
thread; one row per answer in the `reports` table, sent or declined; errors in the code are
logs (the page's posted to `/app/browser-errors` since FD-374, the server's in its own log), never a report [queued R-0615].
**Open:** (1) [build] the beta's forced send, "Don't send" disabled on the bug sheet and a declined
bug refused by the server, is on branch FD-365, not deployed; (2) [build] the report route's limit
is held in server memory; (3) [verify] a real turn on production offering a report. (4) [verify] a report sent from a coding screen on production lands on the coder's copy of the diagram.
**Lives in:** doc/API.md (Reports); doc/SCREENS.md (Bug reports and feedback); doc/KNOWN_DEFECTS.md;
doc/FEEDBACK_LOOPS.md row 8.
**2026-10-24 to 27 (FD-389 PR 166 and FD-390 PR 167, both merged; session "First Coding Bugs"):** Patrick asked whether bug reports are stored in the database: they are, one row each in the reports table. The scribe now offers the same bug report sheet the chat does when a coder says something went wrong, and the report names the coding's diagram [R-0946].
**Next action:** nothing until a coder sends one.
**Updated:** 2026-10-27.

## T-17 · In-app addresses and the coach's navigate tool

**Status:** deployed in 3.2026.9.30.1.
**Decided:** every view and object is addressable so the coach can help with any feature; an
address opens its drawer and rings the item [queued R-0616].
**Open:** (1) [verify] his walk of the addresses and the back button on his phone.
**Lives in:** doc/SCREENS.md (Addresses).
**Next action:** his walk on the `walk` stack.
**Updated:** 2026-09-30.

## T-18 · Choosing the coach's model: votes on coach replies in the chat, and the cost of a turn

**Status:** voting on coach replies in the chat is on production since 2026-10-02 (branch FD-368,
PR #147). An admin or an auditor turns on the Conversation Feedback switch on the Coach page of the
account view, behind a confirm dialog; only admins see the cost lines. While it is on, a strip in
the chat says so, each coach reply is shown beside one other model's reply with neither named, and
the person marks which are acceptable and which is best, may add a short note, and taps Vote. The
message box is locked until the vote, and the coach's notes mark is hidden while voting. After the
vote the real reply is labelled Coach and the other is folded away. A reload keeps open and past
votes. The switch turns itself off 5 minutes after the latest of it going on, the coach's reply or
a vote. Replies made with it on are amber. Votes are rows in the picks table with the acceptable
marks, the source chat and which reply was shown first. The candidate models are an admin setting,
Sonnet by default. Every coach reply and every other-model reply records its prompt version.
Measured on the sandbox on 2026-10-01 and 02, his own votes with Opus as the coach: 17 votes,
Opus best in 11 and acceptable in 13; Sonnet in 9 comparisons, acceptable in 8 and best in 2;
Gemini Pro in 8 comparisons, acceptable in 8 and best in 2; chips on 11 shared turns: Opus 4,
Sonnet 1, Gemini Pro 1; about 11 cents a turn for Opus and 7 for Sonnet on short threads.
**Decided:** voting happens in the chat, unnamed, with the real reply always landing [R-0636]; the
switch is a preference for admins and auditors, costs shown to admins only [R-0637, R-0642,
R-0643]; the vote is a gate [R-0638]; acceptable marks and one best, an optional short note
[R-0639, R-0645]; model names never shown after a vote [R-0644]; the notes mark hidden while
voting [R-0646]; votes stored in the picks table [R-0640]; the switch's name, the strip and the
amber replies [R-0673]; it turns itself off after 5 minutes [R-0672]; a small sample is enough for
a directional choice [R-0641]; Gemini Pro and Haiku-class models are out as
candidates [R-0656, R-0659] and Gemini is back as a coach [R-0849]; no new model and no outside key until he asks [R-0660]; the
next step is his own Opus-against-Sonnet votes on production [R-0657], with no pass rule and
nothing tracked until he has data [R-0666]; no synthetic clients for the choice, the synthetic
client code and learnings kept for later [R-0655, R-0665]; the voting framework stays reusable for
new models and for A/B tests of reply features [R-0658]; the models page is a dashboard ranking
every candidate and the token-optimization skill keeps it current [R-0676].
**Open:** (1) [waiting] his own Opus-against-Sonnet votes on production; nothing is tracked or
judged until he has data [R-0666]; (2) [build] rows written on production before the fallback
column existed do not carry it; (3) [build] fourteen older replies have no other-model answer to
compare; (4) [verify] the prompt line telling the coach to ask one item this turn is to be watched
in real turns; (5) [verify] the share of a cold turn read from the cache is unmeasured since the
last prompt change; (6) [build] the persona generator and the realism scorer write no rows in the
model-calls ledger; left as is while synthetic work is parked [R-0665].
**Lives in:** PR #147 (https://github.com/patrickkidd/btcopilot/pull/147); web/src/vote.ts and
web/tests/visual/vote.spec.ts; btcopilot/tests/test_shadow.py, test_coachmodels.py and
test_settings.py; `flask admin coach-model shadows show` and `set`; doc/FEEDBACK_LOOPS.md rows 17,
25 and 26; the models page https://claude.ai/artifact/2dHnrTjSaD2cTyzdjue5GL (kept by the
token-optimization skill) and the cost page https://claude.ai/artifact/WMnou7A3UcZcUhAgZujQre
(with the cache-lifetime comparison).
**Next action:** he turns Conversation Feedback on in his own production thread and votes Opus
against Sonnet for a while.
**Updated:** 2026-10-02.

## T-19 · The case page: presenting a case to peers

**Status:** a page for presenting one case to peers, brainstormed 2026-10-01 beside FD-336 on
ticket FD-367. The first gallery (version 3) was judged the wrong shape: period cards with no top
level, prose-heavy, no formulation line, no nuclear and extended split, no play-by-play. Two
rounds of reading in the Bowen literature found the order a case is presented in and wrote it up
as ten levels in MENTAL_MODEL.md in the private corpus; Patrick ruled on 2026-10-01 that the page
follows that order. Mockup version 4 (2026-10-02) was built on the app's own picture, timeline
and drawer code, byte-identical to the app's output; Patrick judged the direction right and gave
notes (under Decided). Mockup version 5, the same day, tried what his notes asked for on his whole
record (36 people, 84 events, 16 tracked questions): twelve panes, phone and desktop, each
labelled proposal, view or alternative, in four groups — the ten levels as collapsed headlines (a
rail on the desktop); a summary box qualified by coverage, or the same lines under each level;
coverage drawn on the family picture, on a grid of the people, or as three numbers; the picture
as the dashboard, pinned on the desktop and one tap away on the phone, or the first card. Four
critique rounds, the last gate clean; attached to Jira FD-367 as attachment 10086. Three
decisions wait for his word. The form where a person presents their own record ships first, for
his seminar one week from 2026-10-02. The session ended at this flush; the next round starts in a
new session from these notes.
**Decided:** the page follows the ten-level order of MENTAL_MODEL.md — the people on a picture;
what brought them, dated; the couple since they met; each parent's own family; one calendar; the
formulation; the person's own part; where there was a choice; what to work on and expect; the
effort (Patrick, 2026-10-01; ruling candidate, no id yet). The missing books (Titelman 1998,
Papero 1990 and 2018, Kerr 2019, Frost, the Family Systems case conferences) stay thin rather
than holding the work. A mockup is the app's own diagram, timeline and play-by-play code, pixel
for pixel, never a drawn stand-in [T-9]. Case material for mockups stays in the private corpus,
never in this repo. Patrick's notes on version 4 (2026-10-02; his words in the private corpus):
the direction is right; the app must explain itself, with no wall of text carrying the meaning;
the ten levels are headlined and opened one at a time while the page still scrolls; one simple
coverage picture so a viewer feels the gaps first; the page leans on the app's own drawing of
family segments; whether the diagram is the page's centrepiece is to be tested (a dashboard on
the desktop; a slide-out on the phone); every frame says proposal, view or alternative; an
executive summary explains the thesis across the sections, qualified by coverage; nothing may
imply more than the record holds — now a binding project rule in CLAUDE.md (a reading carries
what it rests on and the record's coverage; a thin record gets "not enough in the record to
choose a reading", never a thesis); piled-up prose in a feature is the flag for a visual form,
though a first iteration may carry some reading; desktop frames in galleries at full size.
Not ruled: the timeline pinned at the top on the phone too, every chip lighting its event on it
when tapped — a brainstorm input he said of frame P3, tried in the next round. Version 4's
difference between presenting one's own record and a professional presenting a client's was
attribution only (whose account, whose guess, whom the questions address); it came from the
synthesis, not from a source or a ruling.
**Open:** (1) [ruling] the order ruling needs its id in the store; (2) [ruling] whether the
reading (the formulation) sits at the top of the page or at the end — tried both ways, not ruled
(theory OPEN_QUESTIONS item 41); (3) [ruling] version 5's summary: one box at the top qualified
by coverage, or the same lines under each level (the page's S1 against S2); (4) [ruling] version
5's coverage picture: which of its forms — on the family picture, on a grid of the people, or as
three numbers (the page's C4 against C1); (5) [ruling] version 5's picture as the dashboard:
pinned on the desktop and one tap away on the phone, or the first card (the page's D1 against
D2); (6) [ruling] whether the chat screen shares its picture, timeline and drawer code with the
case page — the extraction is saved as a patch in the worktree's ignored scratch folder and the
chat screen's own files (main.ts, menu.ts, pro.ts) were restored; (7) [build] the pinned-timeline
trial on the phone, with chips lighting their event; (8) [build] the case page as a real screen
for the seminar, after his word on the three version 5 decisions, released under the deploy lock
and the project's release rules; (9) [build] two small items left in version 5: the three-numbers frame is shown
alone, and two cards carry 40 to 80 words of prose; (10) [build] an app defect for its own
ticket: the picture's snapshot draws Sam at age minus four in the 1994 frame (chat-screen code,
untouched by this work); (11) [waiting] what the missing books add stays unknown until they are
on a machine the readers can reach; (12) [ruling] what, if anything, separates a professional's
presentation of a client's record from the self form, once a source or his word says.
**Lives in:** Jira FD-367 (hand-off, galleries, research attachments; version 5 is attachment
10086); doc/STATE.md "FD-367"; decisions/log.md 2026-10-01 and 02; CLAUDE.md (the rule that
nothing implies more than the record holds; frames labelled proposal, view or alternative; prose
as the flag for a visual form); the private corpus fd-corpus/design/fd336/ (gallery.html,
gallery-v4.html, gallery-v5.html with their shots, verdict.md; research/SYNTHESIS-v2.md,
MENTAL_MODEL.md, PLAY-BY-PLAY-DESKTOP.md, VERIFY-corpus-citations.md and the six reader notes;
cases/ with the three case files, the whole-record build script and PROVENANCE.md), and the
corpus branch worker-mailbox at mailbox/FD-367/gallery-v5.html; the theory corpus
btcopilot-sources/theory/ (the case-presentation notes, REFERENCE.md section 6b, OPEN_QUESTIONS
item 41, SOURCES.md and MANIFEST.tsv rows); on branch FD-367, commits a86038c1 (version 4: the
gallery build mode under web/mockup/, the case page modules web/src/case.ts, casepage.ts, lens.ts,
viewport.ts, the mockup sources under web/src/mockup/), d8ec66d4 (version 5: coverage.ts,
report.ts, gallery5.ts, main5.ts, the whole-record case data read at build time) and 1dd16d2a
(the three CLAUDE.md rules); the extraction patch tmp-fd367/lens-extraction.patch (ignored).
**Next action:** his word on the three version 5 decisions; then the pinned-timeline trial; then
the real screen for the seminar, in a new session started from these notes.
**Updated:** 2026-10-02.

**2026-10-08 (FD-375):** card six, the coach's guess, now shows clusters as hypothesis chips beside its one to three chosen guesses; clusters are settled in T-6 and doc/CLUSTERS.md.

## T-20 · FD-375 fast-follow: what is built, what Patrick must rule on

**Status:** deployed 2026-10-09 as fd-375-gf73d6d8 (branch FD-375, draft PR 155 awaiting his merge). The clusters reading was settled 2026-10-08 [R-0841 to R-0846, see T-6]. The branch carries FD-371-dates and FD-372 (merged at c1ff3af9). Production runs FD-372; the deploy lock is still on FD-372.
**Decided:** the Executive Summary card and what a good summary reads like [R-0820, R-0821]; one family-history opening in the case report; the out-of-date sheet, "Refresh the report" and "Show the last report" [R-0825, R-0826, R-0827]; attachments, 20 MB, a PDF read 25 pages a call, a part cut off at the output limit fails the read [R-0828, R-0829, R-0830]; a person's corrections are tuning signals and a submitted report is emailed [R-0822, R-0823, R-0824]; "Better replies" removed [R-0831]; the notifications card and Account row [R-0832]; CI runs unit tests only [R-0800].
**Open:** (1) [ruling] the limit on how far apart two events in one cluster may be, against R-0375: on his diagram one cluster spans decades and the model merged three groups into it. (2) [ruling] which couple the couple card shows when a person has several. (3) [ruling] card nine (what to work on): it stays empty when no guess cites the event where he said what he is working on; whether the catch-up fills it. (4) [ruling] the father's siblings: where they sit in the coverage order, and a check that the count said in the thread matches the people in the diagram. (5) [ruling] facts to find: a question closed as unknown when he says he will find out, and held questions not shown. (6) [ruling] local browser tests scoped to the change, and the target browsers (phone Safari, phone Chrome, desktop Chrome, Safari, Firefox, Edge) [R-0800 direction]. (7) [ruling] the blank space in the play-by-play drawer. (8) [ruling] the animation when someone's functioning goes down. (9) [ruling] reading a long PDF: it is read inside the send request, and a long one exceeds the 120 second web timeout; reading it on the worker is an architecture choice for him. (10) [build] a study of his hypothesis that hard stretches follow hits to the grandparents' generation, as a worker job, on his confirmation. (11) [verify] attachments on his own diagram and in WebKit; notifications on a real iPhone and Mac. (12) [build] after the deploy, `flask admin case-report rewrite` on diagrams 1 (subscription, $0), 11, 79, 2 and 13 (paid, about $0.50 to $0.80 together, needs his yes), backup first. (13) [verify] the verifier's pass on the branch before the deploy.
**Lives in:** branch FD-375, draft PR 155; doc/API.md (case report rewrites, attachments); doc/SCREENS.md; btcopilot/casereport.py, btcopilot/admin/casereport.py; web/src/attachment.ts, outdated.ts, casereport.ts; evals tests/live/test_executivesummary.py, test_casereportrewrite.py, test_casereportcards.py; box commands in the casereport handover under ~/.claude/jobs/6dcb6777/tmp/.
**Next action:** he tests the deployed build and answers the five open threads in STATE.md; the case-report rewrite catch-up waits on his spend yes.
**Updated:** 2026-10-07.

## T-21 · A baseline emotional configuration between two people

**Status:** deferred to FD-392 on 2026-10-27; nothing built. Patrick asked how to code a usual
pattern between two people that is not a shift (a person who has spent years seeking a
parent's approval). Worker job 047 searched the theory sources; he picked its option 2, then judged
the drawn options as inference the sources do not ground, and moved all further work to FD-392.
**Decided:** option 2 of the worker's search: a single entry for the two people, lasting through
one period of their lives between structural events, shown as a band beneath that pair's shifts,
its date certainty marked unknown; when the scribe writes one is to come from the books, with an eval and
signals to the observations table [R-0948]; his later words on the mockups put that drawing on hold, recorded
under the same ruling. A drawn option for a theory concept carries the passage it rests on or says
the sources are silent (CLAUDE.local.md).
**Open:** (1) [ruling] what he means by the concept, in his own words, is the start of the next
round; the passages the worker found do not settle whether it is a pattern of one pair or of the
whole family; (2) [build] the scribe's rule for when to code one, from the theory, with a live
eval (R-0948 is TEST OWED in exceptions.txt); (3) [waiting] the app seminar, date not set, gets
section 6 of the deck copy with what the sources say.
**Lives in:** Jira FD-392; the theory note theory/notes/baseline-pattern-vs-shift.md and open
questions 45 to 47 in theory/OPEN_QUESTIONS.md of the private corpus (worker job 047); the
mockups in fd-corpus/design/baseline-pattern/; the seminar deck copy
https://claude.ai/artifact/BjbxGxXajLLt2FohjUbXVK, section 6.
**Next action:** FD-392 starts from his own statement of the concept.
**Updated:** 2026-10-27.

## T-22 · A recording of a conversation in the chat

**Status:** built, pushed and checked by agents on branch FD-395 (draft PR 170); waiting on Patrick's walk on an iPhone; not merged, not released.
**Decided:** a recording is made in the app or picked as an audio file, by anyone who may write to the diagram, with or without a clinician in it [R-1007 to R-1010, R-1012, R-1015]; it is one message the coach reads once, like an attached document [R-1011, R-1016]; a tap opens it as a chat thread, and its turns are a session of their own [R-1017, R-1031]; a cut can start or end on its lines [R-1018]; the message box shows it as one chip [R-1023 to R-1025, R-1034, R-1062, R-1063]; the drawer Who is each speaker, and changing speakers after sending [R-1026 to R-1030, R-1033, R-1054]; every speaker arrives with a suggested name, on Gemini 3.8 Flash [R-1035, R-1047, R-1048, R-1051]; the server keeps the sound until Send and for at most 30 days [R-1055 to R-1059, R-1061]; Pause and the time left [R-1053, R-1061, R-1066]; Go on recording [R-1068]. The choices made without Patrick, each with what was rejected, are in decisions/log.md, 2026-12-29 and 30.
**Open:** (1) [verify] Patrick's walk on his iPhone, once, after the review and the remaining fixes are in [R-1074]. (2) [verify] on a real iPhone: a recording cut off without Stop, one in parts, and an hour with the phone locked. (3) [verify] how long the box takes to join long parts; over eight minutes the recording fails at Stop. (4) [build] before the deploy, a volume on the box for the recordings folder, so the disk backups leave it out [R-1061]. (5) [build] after the deploy, the cluster catch-up named in T-6. (6) [build] the faults listed in doc/KNOWN_DEFECTS.md, "Found 2026-12-30 by the checks of FD-395"; none is fixed in this unit. (7) [build] R-1051, R-1052 and R-1063 to R-1066 have no citing test yet; they are in exceptions.txt as TEST OWED.
**Lives in:** branch FD-395, PR 170. Screens: doc/SCREENS.md, "A recording in the chat"; exact looks: doc/UI_SPEC.md. Routes and expiry: doc/API.md. Tables: doc/specs/DATA_MODEL.md. The box's folder: doc/PLATFORM_BUILD.md, deploy/README.md. Prompt and trial: doc/PROMPT_ENGINEERING_LOG.md. Server: btcopilot/routes/recordings.py, btcopilot/unsent.py, btcopilot/speakers.py, btcopilot/models/unsentrecording.py. Page: web/src/recorder.ts, keptrecording.ts, recording.ts, attachment.ts, attachedrow.ts. Tests: btcopilot/tests/test_recordings.py, test_unsent.py, live/test_speakers.py, and the join and row-lock tests in the integration suite. The unit's folder, with its purpose, briefs, reports and walks: workstreams/FD-395/ in the private corpus. The mockup "Recording in the message box": https://claude.ai/artifact/Uxi1Mxe3jH4E99Ef8EZp2B.
**Next action:** the GitHub review of PR 170 and its fixes, then Patrick's one walk.
**Updated:** 2026-12-30.
