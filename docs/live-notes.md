# Live notes

Several people and agents change one note at the same time, and every change
stays. This page says what is built, what is switched off, and what comes next.

A live note is an ordinary Markdown or MDX file. What people type in it becomes
file versions by itself. Nobody opens or closes anything, and being live refuses
nothing: saves, renames, moves, deletes, archiving and agent tools work, with the
version check they always had.

| Part | State |
| --- | --- |
| Database: rooms, the switch, the job, presence | Built. Live editing is off until one row turns it on |
| Version history: one stretch of typing is one version | Built. The version history names stretches, restores and accepted suggestions |
| Suggestions that follow a note people edit | Built in the database, the function, the client library and the note editor. Tested in the browser against the stand-in server |
| `live-notes` Edge Function | Built. Answers `off` while live editing is off |
| Agent tools: `edit_note`, and saves that keep what others type | Built. `edit_note` works on the saved file while live editing is off |
| Project sync: a save from this device that meets typed text | Built. Does nothing special while live editing is off |
| Browser client library (`src/features/collaboration/`, `src/features/suggestions/live*.ts`) | Built and tested. The note editor uses both |
| The note editor on live text, in Source, Split, Rendered and embedded notes | Built and tested in the browser against the stand-in server. Used only where live editing is on |
| What people see: how the note is saved and the choice of it, who is here, what changed since they last looked, what stops them | Built and tested in the browser against the stand-in server. Shown only where live editing is on. See [What people see](#what-people-see) |
| Images, Format, copies, exports, downloads, moves, the assistant, and text left on a device, on live text | Built and tested against the stand-in server |
| Restore in the version history, and Revert of an agent's change, while people type | Built and tested in the browser against the stand-in server. See [Bringing back older text](#bringing-back-older-text) |

While live editing is off, every note is edited as before: drafts stay on the
device until Save. The app asks once per project, and does nothing else. The first
note that opens asks, or the agents' changes, when they show a changed note before
one was opened.

## The database

The rules are at the top of `supabase/schemas/live_notes.sql`, and
`supabase/tests/database/live_notes.test.sql` tests them. In short: a note's room
holds its text as a Yjs document beside the file. What people type becomes a file
version when the app asks for one, before anything replaces the text, before the
project is archived, and at the latest about two minutes later by a job
(`sweep-live-notes`, once a minute). A save made outside the room waits until the
room has taken it in.

Several people can type before one version is made. Its `author_id` is whoever
typed last, and the others are in `file_version_coauthors`, so the version
history names everyone. It names people for the whole version, not for each
passage. `list_file_authors`, which an agent's `list_files` shows, still names
only whoever typed last.

### Versions of typing

One stretch of typing is one version. While it lasts, each save gives the note's
newest version the newer text and the newer number (`save_live_text`). A stretch
lasts up to ten minutes, without a pause of five, and never crosses midnight UTC,
because the version history compares whole UTC days. It ends early when:

- 100 or more characters were taken out. What was there before a large deletion
  is saved first, at most once in two seconds.
- a person presses Save (`save_live_note` with `chosen`).
- an agent of any member reads the note, or gets its text in a conflict.
- someone links to the version in a reply.
- any other version comes after it.

An agent's edit, a restore, an undone agent edit and an accepted suggestion each
have a version of their own with only that change in it.

`file_versions` says how a version came about in `origin`: `save`, `automatic`
(typing nobody saved by hand), `restore` and `revert` (with the version they were
about in `origin_version`) and `review`. `started_at` is when the typing began.
The coauthors are everyone who typed in the whole stretch.

A version that took newer text had every number from `first_version` to
`version`. Only the last one is stored, so asking for an earlier number finds
nothing, and never other text. `private.link_version` finds the version that has
it now and keeps it as it is; replies use it. Agents do not need it: what an agent
has read stays, so its `base_version` is always there. `read_file` and the comment
tools answer with the text of the very version that `save_live_note` kept, also when
someone typed on before they read it. A restore never names a version that has other text
by then: `append_live_note` looks for that
exact number in the same transaction. The version history looks a
version up by the number it listed, and if that is gone, by the numbers the
version had. It then says that the version took newer text, and does not restore
it before the person has looked again. Version numbers are the project's revisions,
so in a live note many are missing. The history says so, and marks the versions an
agent saved (`list_agent_versions`).

The change signal of a save that holds only typing has `quiet: true`. The app
fetches those versions at most every 30 seconds (`QuietPulls` in
`src/features/projects/quietPulls.ts`), because everyone who shows such a note has
its text already. What works with saved files fetches what is waiting first: a
move, a delete, a copy, an export, a download, and Save. A version that does not
directly follow the last one heard of is fetched at once: what is between can be a
picture the text shows. An older app ignores `quiet` and fetches after each. With three people typing in three notes for a
minute, each app fetched the project 2 times instead of 11 (14 requests instead
of about 100).

Stored suggestions have `quiet: "suggestions"`: the app then reads the suggestions
of the note it shows and no file. While someone types them they are stored at most
every 3 seconds, and what a closed note had left a second after it closed. When
live editing is switched off they are stored before the ordinary review takes over.

On December 26, 2026, a simulated hour of three people writing without a break
made 7 versions on a local database, and 6 with pauses. With agents, saves by
hand, accepted suggestions and large deletions in between it made 29. Each version
restored to its exact text and named exactly the people who typed in it.

### Counting

A version counts towards the 300 saves a minute of the person whose app or agent
asked for it. Every edit of an agent makes one, so each counts for the person it
acts for. Versions the job makes, and those made just before someone else's
change, count for nobody.

### Turning it on and off

One row in the database, no deployment. Without a row it is off.

```sql
-- on for the projects some people own; their members get it too
insert into private.live_settings (enabled, owners) values (true, array['<user id>']::uuid[])
on conflict (id) do update set enabled = true, owners = excluded.owners;
-- on for everyone
insert into private.live_settings (enabled) values (true)
on conflict (id) do update set enabled = true, owners = null;
-- off
update private.live_settings set enabled = false;
```

Before switching it on, wait until most people have an app that knows live
versions. An older one works, but its version history cannot open a version that
took newer text after the list was loaded, until the list is loaded again.

Switched off, no room starts and nothing is added to one. Text already typed is
still saved, and saving, moving, deleting and archiving work as before. Rooms
stay, so everyone goes on where they were when it is switched on again. A review
can then still have suggestions without a place (below). The app shows them, and
they can be rejected. An app from before does not show them, so with live editing
off finishing the review declines them. Their words stay in that decision.

### Watching it

`stuck` should be 0, and `unread` is 0 unless the earlier build ran there (below).

```sql
select count(*) as rooms,
  count(*) filter (where sequence > saved_sequence and unsaved_since < now() - interval '5 minutes') as stuck,
  count(*) filter (where prepared_source is null and sequence > 0) as unread,
  max(octet_length(snapshot)) as largest
from private.live_notes;
select status, count(*) from cron.job_run_details d join cron.job j using (jobid)
where j.jobname = 'sweep-live-notes' and d.start_time > now() - interval '1 hour' group by 1;
```

### Databases that ran the first build

The migration keeps their rooms, and nobody has to finish a live note first. The
job then folds each room whose text the database knows: text that is in no
version becomes one, also while live editing is off. A room whose text is only in
its Yjs document stays until live editing is on and an editor opens the note: the
`live-notes` function gets the document as `earlier` from `read_live_note` and
passes its text to `save_earlier_live_note`. Until then the note can be read,
saved and moved, but deleting it is a conflict. Text that a newer save has
overtaken goes into the history and does not replace that save.

A mutation id is now unique for a file, no longer for a session. Clients make a
new one for each change. If this finds a row, the migration stops without
changing anything, and the older of the two receipts has to be deleted first:

```sql
select file_id, mutation_id from private.live_note_updates group by 1, 2 having count(*) > 1;
```

### Two things at once

Every function locks in one order: the person's counters, the project's row, the
accounts of the people whose text is saved, then the room.
`supabase/tests/database/two_at_once.test.sql` checks with real second
connections that a person's save beside their own review decision, an agent's edit
beside a save, and deleting an account while its text is being saved all wait for
each other and do not deadlock. It also has typing, accepting, declining and
moving suggestions against each other, and a version that takes newer text while
someone links to it or an agent reads it. Checked on December
25, 2026 with two connections on a local database, each pair in the order given,
and then with everything at once for 60 seconds:

| First | Second | Answer to the second |
| --- | --- | --- |
| A save, delete or move with new text over typed text | An edit | Applied. The first is a conflict that holds the typed text |
| An outside save | An edit | `behind`: take the save in, then try again |
| An edit | A save, or an agent's delete | A conflict that holds the edit |
| Archive | An edit | `55000`, and what was typed before is a version |
| An edit | Archive | Archived, with the edit in the version |
| An edit | An edit from the same sequence | `retry` |
| A start | A start | `false`: join the room that is there |
| The job | A save, Save or an edit | Waits for the job, then as usual |
| A save or an edit | The job | The job passes that project by until the next minute |
| Deleting an account | The job | The job passes that person's projects by until the next minute |
| Delete, folding or starting again | An edit | `PT409`, `live_changed` |

There was no deadlock, every word that was answered as typed or saved was in the
files once, and the project's size was right.

## The function

`supabase/functions/live-notes/` reads and writes the Yjs documents. Its code is
`supabase/functions/_shared/liveNotes.ts`, which takes the database as an
argument, so tests run the same code against the rules in memory. What it does with
suggestions and versions is in `_shared/liveReviews.ts`. It has these actions:

| Action | Who | What it does |
| --- | --- | --- |
| `open` | Members | Returns the room. The first editor to ask starts it. A save made outside is taken in |
| `update` | Editors, not agents | Adds one tab's typing |
| `edit` | Editors and their agents | Changes exact passages where they stand now, and saves one version for an agent |
| `restore`, `revert` | Editors, not agents | Brings a version back, or undoes one that an agent saved, as one edit of the newest text |
| `accept` | Editors, not agents | Puts suggestions into the note, all of them or none |
| `rebase_review` | Anyone who can comment, not agents | Moves the note's open review to its newest version |

`accept` names the version of the review the person saw. If the review changed
since, nothing is accepted and the answer is the error `review`. If one of the
suggestions has no place in the newest text any more, it is `passage`. `revert`
keeps what others wrote since, and is `passage` too when the text it would undo
was changed again. `restore` is `changed` when people typed on in that version
since it was listed. Both answer `same` when the note has that text already, and
start a room when the note has none.

In an archived project `open` shows what was saved last and takes nothing in, and
`restore` and `revert` answer `archived`.
When others keep changing the note first, a request tries six times with a short
random wait between, and then answers `busy`.

It calls the database with the person's own token. Only the functions that store
a checked document use the service role, and those check the person's current
access again. Each change carries an id: sent again after a lost answer, it is
answered with the first answer and added once. Each Yjs client id belongs to the
first person, or agent acting for a person, who writes with it.

A room holds up to 2 MiB of text. When its history is full, the next editor
starts a new document from the same text.

### People who were removed

A removed member can read, save and send nothing from that moment. Someone who
had the note open still hears its Realtime signal until their token is refreshed,
at most an hour with the configured token life, because Realtime checks access
when a channel is joined and when it gets a new token. A signal holds a message
id, the room's id and a number, never text. It does show that someone is typing,
and when. The editor must leave the channel when the person's role changes.

## Suggestions

In an ordinary note a suggestion belongs to the version it was made for, so accepting
it over text that others typed since is a conflict, as it is after any save. The
refusal also undoes the version it had just made of that text, so the app then
asks for the version by itself, and a reload shows what changed.

The database has what the live editor needs instead. The rules are at the top of
`supabase/schemas/note_reviews.sql`, and `live_reviews.test.sql` tests them:

| Function | Who calls it | What it does |
| --- | --- | --- |
| `rebase_note_review` | The service, for anyone who can comment | Moves an open review to the note's newest version. Only places can change |
| `accept_live_suggestions` | The service, for an editor, never an agent | The text, its version, the review and the decision, in one transaction or not at all |
| `get_note_review` with `suggestion_ids` | Members | Also says what was decided about those |
| `save_note_review` | Commenters | In a live note a review can be added to while its text is older than the note |
| `decide_note_review` | Editors | In a live note a commenter can also decline a suggestion of their own, and an agent cannot accept |

`shared/suggestion-placement.ts` finds the places, in the function and in the app.

A suggestion whose own words changed is `displaced`: kept with its words and up to
32 characters from each side, never applied by guess, and decided like any other
before the review can be finished. A review holds at most 256 suggestions, with and
without a place together, so it can always follow its note. An accepted suggestion
is final: in a live note it cannot be sent again, also not in a later review. A
declined one cannot be sent again in the same review. In a later one it can, because
an exported review can be imported again. The person who accepts is the author of the
version, as for an ordinary note. While live editing is off, and for a note
without a room, every answer is what it was, plus an empty `displaced`.

## Agents

`edit_note` replaces exact passages of a `.md` or `.mdx` note. Each expected
passage must occur once in the current text. If any does not, nothing is saved.

| Tool | A note that is live |
| --- | --- |
| `read_file` | Saves what was typed first, so the answer has it |
| `write_file`, `save_files`, `move_file`, `update_and_show` | What people changed since `base_version` is kept beside the new content. The result names the note under `merged` |
| `append_to_note` | Adds to the end of the note as it is then |
| `delete_file` | A conflict when text was typed that the agent has not read |

A passage changed on both sides is a conflict, and nothing in that request is
saved. Every other file, and every note while live editing is off, has the
version check it always had. Agents cannot send document updates and cannot
announce themselves: they show as editing when they save.

## Saves from this device, and older apps

When a save is refused because a note's version moved on, the database adds
`live: true` to that conflict if live editing is on and the note has a room. The
project sync then puts both changes together (`shared/text-merge.ts`,
`src/features/project-storage/liveMerge.ts`) and saves again, up to six times in
one sync. A passage changed on both sides stays a conflict for the person. A note
deleted on this device comes back with what others typed.

An app or agent connection from before does not know `live` and sees the
ordinary conflict, with the typed text in it. Its saves, moves and deletes work
as before.

## In the app's editor

`useLiveNote.ts` puts an open note on live text. The editor loads it, without
Yjs. `openLive.ts` and everything that needs Yjs loads when a note goes live.

- **Whether it is on.** The first hosted note opened in a project asks
  (`read_live_note`), and the answer holds for 10 minutes. "On" is remembered on
  the device, so the project's notes open live at once the next time, also
  offline. A project that is only on this device never asks.
- **Going live.** The note shows and can be typed in at once, in the ordinary
  editor. When the live text is ready it takes the place of the draft under the
  same editors, in one step. What was typed while it opened goes in once, under a
  name made of its text, so a page that closes halfway does not add it twice. A
  start that fails is tried again after 5 seconds, then less and less often, and
  when the network or the window comes back.
- **A draft from an earlier visit** is private until the person saves, and the
  note says so. Then the note goes on in the person's own mode.
- **One connection for each account and note** (`openNotes.ts`), shared by its tab
  and every place that embeds it. The last one to leave sends what is left, and it
  closes 5 seconds later.
- **On the device** there is one copy of a live note's text: the library's journal.
  The ordinary draft store has none. Each tab writes one of its own. A private draft
  that a closed tab left goes on in a tab that has the note open, two seconds after
  the person opens it or comes back to it (`takeLeft`). It stays private there until
  they save, also when that tab was in Live.
- **Save** makes a version of everything that has arrived, also when nothing is
  unsaved. A version that comes back is only the new base: it never replaces the
  text, and there is no "changed on another device".
- **Closing** a tab or the page asks nothing unless the text is not on the device
  yet, or could not be sent. Closing the tab of a private draft says once that the
  draft is kept on this device.
- **A passage both changed** while one of them was offline or in a draft keeps the
  shared text. The other version is kept until the person chooses, below.
- **A viewer or commenter** follows live text that is there and never starts it.
  The note says "View only" from the start, also before the server has answered.
- **A role that is lost, a project that is archived, a note that is deleted**: the
  text stays on screen, read only, to copy or export. What was typed until then is in
  it, also what a rendered view had on its way or a table's cell had not handed over
  yet (`takesLate` in `WorkspaceSession.tsx`). What was not sent goes when the person
  may edit again.
- **A deleted note that is recovered**, or another file under its path, is a file
  with another id. The open note lets go of the deleted one, and the new one is live
  in its place. What was typed and had not arrived is a private draft in it, however
  the person saves. Suggestions that were not sent go along (`carryUnsent.ts`).
- **A renamed or moved note** keeps its connection, its text and what was typed.
- **Switched off while a note is open**: the note becomes the ordinary editor in
  place. What the server has not is placed in the saved file as an ordinary
  unsaved draft. Undo starts new there (`localTextStore.ts`). When someone else saves
  first, one message asks what to do: that the file changed, or, once a Save was
  refused, the one with the choice. Keep editing hides it until the next Save.
  A passage that waits for the person's choice stays in this browser until they have
  chosen, also after the page is loaded again (`passages.ts`). It counts as text that
  is only on this device.
- **Someone else's code** in a live note asks before it runs, as in a shared
  project, also when this person has been typing. The text stays editable.

What works with saved files asks for a version first
(`versionLiveNotes` in `operationSession.ts`): moves, deletes and folders. It
refuses only when typed text could not reach the server. A project's download
asks for them too (`openVersions.ts`).

One place knows the newest text of a project's notes, open or not
(`src/features/project-storage/openText.ts`): an open note says its own, and of a
closed one the device's journals know what was typed and not sent
(`leftText.ts`), placed in the saved file as it is now. The file store asks it.
Its `read` stays the saved file with the ordinary editor's draft, which the
editor itself, moves and the version checks need. Everything that shows or
copies a file uses these:

- `listEntries` marks a private draft as unsaved and text on its way as waiting,
  also when the note is closed.
- `readNewest` is what Duplicate, the exports and the assistant read.
- `snapshot`, for a download, counts a private draft as an unsaved change, so the
  person is asked. Text on its way is in the download.
- Leaving, deleting and downloading a deleted project count such text as changes
  that are only on this device. Leaving also names the notes with suggestions that
  were not sent (`unsentHere`): opening such a note sends them.

`listEntries` is quick and tells only of text that waits. The others read every
journal of the project (`wholeTexts`), because for them all text counts that has not
reached the server, whichever tab has the note: what another tab is still
sending, and a passage that lost its place and waits above the note. They also
know what others wrote since the last version. Text on its way gets two seconds to
arrive first (`letTextArrive`), so a note that was just closed is not in the
way. When the journals cannot be read, the action fails and nothing is left out in
silence. Deleting a file that another tab is typing in waits for that text.

A component that a note imports still comes from the saved file: a version is
made when typing rests, and half a word of someone else's code would break every
note that uses it.

A move rewrites links in the shared text, for everyone. Links to the moved files
in a private draft of an open note go along too (`privateLinks.ts`). In a closed
one they cannot, so the move says which note to open and save first. Others may
type while a plan is on screen or being saved: only what the preview says has to
stay the same, and the app plans again by itself when a live note was saved in
between.

A note that was closed with text on this device opens with that text at once
(`openAgain.ts`). What was typed in Live and did not arrive goes out when the app
starts, comes back or is online again, without opening the note: one tab does it
for an account (`sendLeftText`). A private draft is never sent. Where live
editing was switched off meanwhile, the text goes on as an unsaved draft of the
ordinary editor; where someone else changed the same words, both are in it.

A note that someone deleted elsewhere takes its file from the list. What was typed in
it here and is in no version goes on as a file of its own that is not saved yet, as
the ordinary editor's draft of a deleted file does: under the path the note had, or
as "(my copy)" beside another file there. `listEntries` makes it (`keepDeletedText`),
from the journals that no tab has open. Leaving, deleting and downloading a deleted
project count the open ones too.

Signing out keeps what was typed for that account, as it keeps ordinary drafts,
and the next account never sees it: every journal, mode and suggestion is under
its account. Deleting the account, leaving a project or deleting one takes them
from the device (`forgetLiveText`). A tab that has the note open then writes
nothing more here: a journal writes only while its record is there. What a tab
remembers of its own journals (`live-writers` in its session storage) is random
names, with no account, project or file. After an account is deleted its view
settings are cleared once more, when the other tabs are signed out as well.

Nothing goes out as anyone but the account it belongs to. The session of a browser
can become another account's at any moment, also from another tab, so what belongs
to an account uses a client of its own (`accountClient` in
`src/lib/supabase/client.ts`): it asks for the session at each request, and sends
the token it checked or nothing. For whoever else is signed in, or nobody, that
is as if there were no network, and the text waits for its own account. Ordinary
saves, uploads, comments, searches and the Realtime channels use it too.

Format is a change of only what it changes, one step to undo, beside whatever
came in while it worked. The phone app's own source editor says which text its
edit is of, and the edit is placed in the text as it is now
(`mobileSource.ts`); where someone changed the same words, the phone reads the
note again and shows both. Its messages are as before, so older versions of the
app work.

In Live, a picture is stored as soon as it is in the text
(`src/features/workbench/useLiveImages.ts`), so others have it as soon as it is
uploaded. In the other modes it goes with Save, as the words do. A picture
in a live note has part of its id at the end of its name, such as `Screenshot-1f0c9a7e.png`: two
people who add a picture of one name at once each have theirs. What the server
refuses is said above the file list, and the text goes on. A server that cannot
take a picture now (502, 503 or 504) is asked again after one and four seconds, and
then every minute or sooner, and the page says so until it worked. That is the
same for a note that is not live.

## What people see

`src/features/collaboration/ui/` has all of it, and loads when the first note goes
live. It is in the tab line on a desktop, before the view switch, and in the
header on a phone, where the file's name and its state are one button. A note that
is not live, a local project, a drawing and a diagram show none of it.

- **How the note is saved** is one button: "Live", "Saving…", "Saved", "Private
  draft", "Offline", "Not saved" or "View only", with a dot. Its menu says it in a
  sentence and has the three ways of saving, "Use for all notes", and only the
  actions that apply now. While someone types it says "Saving…" once, and "Live"
  again a second after everything has arrived. A choice is for this note on this
  device. "Use for all notes" is for every note of the account on this device
  that has no choice of its own (`mode.ts`), also the ones that are open, here or
  in another tab. Going live with a private draft asks first whether to share it,
  and a choice made elsewhere never does it: such a note stays as its menu says,
  also once the draft is saved. Only text that waits for a Save is a draft
  (`draft` in `LiveShown`). What was typed in Live, or saved while the network was
  gone, is on its way whatever is chosen next, and Discard draft leaves it. What
  was typed in private and taken out again never leaves the device.
  While someone suggests, the button says "Suggesting" instead of "Live" or
  "Saved", and for someone who can comment "Comment only" instead of "View only"
  (`headerWords`). What stops them or waits for them still comes first. Whoever only
  reads or suggests is told "Offline" too, and what that means for them.
- **Save** is not in the header of a note that is saved as it is typed. It is there
  with a private draft, or when a file embedded in the note is not saved, and goes
  once a draft is saved offline, which is sent by itself. ⌘S and the file's menu
  always work.
- **Who is here**: initials, with a ring around whoever is writing, and a list of
  what each is doing. An agent is named with the person it works for. Alone, or
  when it cannot be told, there is no button. A screen reader hears who came, left
  or began to write, at most once in 10 seconds, and nothing while that cannot be
  told.
- **What changed since the person last looked** (`changes.ts`, `sinceLooked.ts`):
  one entry for each passage that others changed, with who, when, and the words
  that went and came. Their own edits are not in it, from any device. "Looked"
  is when the note was on screen for 3 seconds or more and was then left, or was
  hidden for 30 seconds, or when they press Mark as seen. The first visit on a
  device starts with an empty list. It is kept in the library's own database on
  this device, for each account and note, and stored in the same transaction as the
  copy of the note (`accompany` in `journal.ts`). If the copy were ahead of the list
  after a reload, the server would not send that part again and nobody could say
  whose it was. Who changed something while the note was closed comes from three
  places (`whoChanged.ts`): the live text knows who wrote what stands in it, the
  changes that are still there one by one name their writer, and for the rest the
  app loads the versions in between with their authors. The live text does not say
  who took words out. When several people wrote in one version, or nothing was
  saved yet, and someone took out words with nothing in their place, the list says
  "You or Ana" and does not guess. A restored version, an undone one and a
  change of most of the note are one entry with the number of lines.
- **With changes taken in by hand** the same list has what waits, and Take in
  changes. That never sends the person's own draft. When they cannot be taken in, as
  offline, the list says why. The button in the header says whose they are, such as
  "2 waiting from Ana".
- **Text that arrives** has a soft colour for two seconds, in every view. Nothing
  scrolls.
- **A passage of the person's that is not in the note** is a word on the state's
  button, and in the same panel with both versions: Use mine, Copy, Leave it out.
  Leaving it out asks first, because the words are kept nowhere else.
  Where live editing was switched off there is no state, and "1 left out" opens the
  panel.
- **What stops the person** is a card over the top right of the note, so no line
  moves: they may only read now, the project was archived, the note was deleted,
  it or its project is full, this browser cannot keep text, or live editing was switched off.
  Someone taken out of the project hears it from the project. The note hears it first,
  so it asks the project, and has a card only where the project's message is not on screen.
- **The phone app** draws its own header, so the same menu opens from "Saving and
  updates" in the file's actions, and the card also says when the note is offline.
- **Embedded notes** have the state's word beside their name.

A narrow header leaves out the people first, then the changes. The state's menu
then says who is writing and opens the list of changes. Beside an open panel in a
small window Share file and Focus go too, which Cmd+K has as well (`live.css`), and
the state while there is Save.
`tests/browser/live-modes.spec.ts` checks all of this with a second person and an
agent.

## Bringing back older text

**Restore** in the version history and **Revert** of an agent's change are done by
the function (`restore`, `revert`) for every note of a project where live editing is
on, whether the note is open here or not (`bringBack.ts`). It works on the text as
it is by then, so nobody has to stop typing, and it does not matter how many
versions came since the list was loaded. Everything else is an ordinary save from
this device, as before: drawings, diagrams, pictures, notes that are not live, and
an agent's change that made, moved or deleted a file.

- **Once.** Pressed again while it runs, it is the same request. After a request
  that got no answer the list says that it is not certain. Pressed again there, it
  is still the same request, and happens once.
- **For everyone** it is one change in the text they have open, and a version of
  its own. The list shows that version without being opened again, and what was
  pressed stays where it is on the screen (`src/lib/onScreen.ts`). The sentence
  that says what happened comes onto the screen with it.
- **What the person typed.** In Live it is sent first, so it is in the version
  before the restored one. A private draft stays private, on top of the restored
  text, and the list says so. Whoever takes in changes by hand sees a restored
  version at once, because they asked for it. An undone change waits with what
  waits for them already. A draft from before the note was live goes into it when
  the note is opened. Until then Revert is off and says so.
- **Undo** in the note does not take a restore back. The version before it is in
  the list, and can be restored.
- **What is refused** is one sentence beside the button: offline, no right to
  change the note, an archived project, a full one, a note that changes too quickly,
  and text that is there already. When people typed on in a version since the list
  was loaded, nothing is restored: the list shows the version with its newer text,
  to look at first. Revert is refused only when someone changed the same text since.

`tests/browser/live-history.spec.ts` checks this with someone who types all the
while, on a desktop's and a phone's width.

## Suggesting in a live note

`useLiveReview.ts` opens the note's review once its text is live, with code of
its own (`openLiveReview.ts`), which nothing loads before. The ordinary review
(`docs/note-suggestions.md`) stands aside for that long. Both work on the same
review in the project, so it goes on where the other left it.

- **Two texts.** While someone suggests, their Source, Split, Rendered and phone
  editors show the note with everyone's suggestions in it (`proposalStore.ts`, a
  `LiveTextStore` over the review). What they type is a suggestion. The note
  itself goes on beside it, and what others write in it appears in place. Saves,
  exports, embeds and comments stay with the note's own text. Undo takes back
  only what this person suggested.
- **Who suggests.** An editor chooses **Suggest changes** in the note's menu, and
  goes back with **Back to writing**. Open suggestions stay for the others, and
  nobody has to finish a review. For a commenter it starts by itself, and **Back
  to reading** shows the note without them. A commenter in a note without live
  text has the ordinary review until someone writes in the note. Suggesting ends
  on screen with the right to suggest, as in an archived project, and goes on when
  it comes back.
  An editor who opens a note with others' suggestions writes from the first
  moment: the ordinary review does not come up while the note is about to go live.
- **The panel** (`LiveSuggestionsPanel.tsx`) is a line with their number for
  whoever writes, and a list for whoever suggests or opens it: who, when, the
  words, **Accept**, **Decline** or **Take back**, **Show in note**. More than five
  at once asks first. Without a connection a choice is kept and sent later. When
  someone else decided first, it says who, and whoever wrote a declined suggestion
  hears who declined it, because its words go from their screen. Suggestions whose
  own words were changed are listed apart, to copy or decline.
- **What waits** is only on this device until it can be stored, and says so: a
  suggestion on words, or right beside words, that are not saved yet (a private
  draft waits for **Save**), one for words that another suggestion changes, and
  one more than the 256 a note holds. Nobody can accept it before that. When the
  note cannot go live, as for a commenter who reloads offline, a sentence says
  that these are kept.
- **In someone else's suggestion** a commenter can write too. The panel lists
  theirs as it is, and the commenter's own words there apart, with **Take back**
  (`inOthers` in `liveReview.ts`). They stay on this device, and are a suggestion
  of the commenter's once the other one is accepted.
- **In the text** suggested words have a green wash and a line under them, with
  the person's name on hover. Removed words are struck through in the panel only.
  Whoever writes sees the words a suggestion would replace marked the same way,
  and nothing for one that only adds words.
- **Comments** stay with their words while others change them (`followPlaces` in
  `noteMarks.ts`), also when a sentence is written anew, for as long as the note is
  open. The same words somewhere else do not take a comment over: one whose words
  are gone is detached. Whoever opens the note later finds a comment by its stored
  quote, so one whose words changed that much is detached there, or at the same
  words elsewhere when they are short and stand between similar text. Comments
  made while suggesting are on the note's own words
  (`proposalPlaces.ts` finds them). On words that are only suggested the app says
  that a comment cannot stay with them yet. A comment quotes the words it is
  about, so on words of a private draft it says that others see them in it.
- **Import and export.** A review file, also one made from a Word document with
  tracked changes, is placed in the note as it is now, or not at all when one of
  its suggestions has no place or others are open. An export has the suggestions
  with a place.

An agent has no tool for suggestions, so it comments and edits. `accept` in the
`live-notes` function, which the app uses here, refuses an agent, and so does
`decide_note_review` for a live note.

## The client library

| File | What it does |
| --- | --- |
| `enabled.ts`, `useLiveNote.ts`, `openLive.ts`, `openNotes.ts`, `openAgain.ts` | The note editor's way to it, above |
| `localTextStore.ts` | The text of a note after live editing was switched off: on this device alone, and it still tells its changes |
| `session.ts` | One tab's copy of a note: typing, incoming changes, undo, batches |
| `liveStore.ts` | The document store the note editor works with, over one session (`LiveTextStore` in `binding.ts`) |
| `connection.ts` | When to send, read and make a version: after 10 seconds without typing, and at the latest after 60 |
| `journal.ts`, `recovery.ts`, `leftText.ts` | Text that has not arrived, in IndexedDB, and how another tab or a later visit picks it up |
| `remote.ts` | The calls to the function and the database |
| `mode.ts` | Live, or a private draft until Save, for one note or for all |
| `people.ts` | Who is in the note, from the database's presence and from what arrives |
| `changes.ts`, `sinceLooked.ts` | What others changed since the person last looked. The second has no I/O |
| `ui/` | [What people see](#what-people-see) |
| `liveView.ts` | What one rendered view shows, which can be behind the text, and where its edits go in the text as it is. Why it can be behind is in [Rendered editing](architecture.md#rendered-editing) |
| `kept.ts` | A passage that others changed too: where the person's own words belong now |
| `decisions.ts` | Restore a version, or undo one, once however often the request is sent |
| `bringBack.ts` | The same for the version history and the agents' changes: whether the notes are live, one request however often it is pressed, and what is said. Without Yjs until a button is pressed |

Suggestions are in `src/features/suggestions/`:

| File | What it does |
| --- | --- |
| `liveSession.ts` | One person's view of the note's review: it follows the text, stores what they suggest, accepts and declines |
| `liveReview.ts` | How two states of a review are put together. No I/O |
| `unsent.ts` | Suggestions, Accept and Decline that the server has not confirmed, in this browser |
| `useLiveReview.ts`, `openLiveReview.ts` | The note editor's way to it, above. The second loads with live text and has names, times and import |
| `proposalStore.ts`, `proposalPlaces.ts` | The note with its suggestions as a store the editors work with, and where a place in one text is in the other |
| `liveRemote.ts` | The calls, and `liveReviewSource`, which ties a review to a live session |

Accept and Decline survive a reload, a closed tab and being offline. Before one is
sent again the server is asked what was decided, so it happens once. If the
suggestion has other words by then, or someone decided it the other way, the
choice is dropped and the person is told. Restoring a version is not kept over a
reload: the list then shows whether it happened.

When someone changes words beside or inside a suggestion that is then accepted,
their suggestion becomes a change of the text with the accepted words in it. If it
does not fit there any more, it is set aside for them to look at. That takes their
own device. Two people can put one suggestion in their own words at the same moment,
and if both are accepted before the second one's device has seen the first accept,
the words they share are in the note twice. The version history has the text from
before. Someone who may no longer suggest still sees what others suggest, with
their own unsent words marked as waiting.

`session.test.ts` plays random games: several people and an agent type, lose
requests and answers, reload and save from outside, and everyone must end with
the same text and every word. `LIVE_GAMES_MS=120000 bun test ./src/features/collaboration`
plays each of
the three kinds for two minutes. `liveGames.test.ts` in the suggestions folder
does the same with suggestions, Accept and Decline, in a long note and a short one
by turns, and also checks that no suggestion disappears without a decision, that
an accepted one is in the text once, that accepting glues no words together, and that
each version names exactly the people who typed in it. The one exception is two people
who each reworded one suggestion, both stored when the first was accepted.
Two minutes are about 150 of those games. That is too few after a change to
`liveSession.ts`, `liveReview.ts` or `unsent.ts`: the faults it found last showed
in one game of a thousand or more. Play for ten minutes in several processes then.

### Live text in the source editors

An open note has one store object for as long as it is open
(`src/features/workbench/noteStore.ts`). It passes every call to the ordinary
store, or to a `LiveStore` once one is attached. Attaching replaces nothing in
the editors: `docId` stays, revisions go on, and text that differs comes in as
one change. `useLiveNote.ts` attaches it.

- Each change of the shared text, whoever made it, is one revision with exact
  changes. Every change but the editor's own goes to `applyOutside`, which
  changes only that text. Carets and selections stay with their words, the line
  being typed in stays where it is on screen, folds, Find and an open suggestion
  list stay, and the editor's own undo stack gets nothing. Text put exactly at
  the caret comes after it.
- Undo and Redo belong to the shared text (`historyOwner`). They change only this
  person's own edits, in the steps the editor makes: a word in the code editor, a
  second's pause on a phone. The caret goes back to where it was, held by the
  text beside it, so others' edits in between do not move it to other words.
  For each run that Undo or Redo brings back, the editor marks its new
  writer, clock and length on the source root. The Yjs right origin identifies
  the deleted run. Other tabs can then follow a place inside it. If two people
  undo overlapping deletions while apart, the room keeps the first restoration
  of each letter and takes only the remaining letters from the second. Two
  people typing the same words still add both copies. An older editor can read
  these notes but its own unmarked insertions are always kept.
  When the note was started again, Undo starts new. What was typed in the moment
  before a note went live is one step, and what was undone then cannot be redone.
- Others' changes wait while text is being composed or a suggestion is being
  chosen (`onComposing`), until that ends or for 5 seconds without a key.
- What someone else adds at the end writes itself in, as a newer saved version
  does, for whoever has pressed no key in the last three seconds.
- An edit is refused, whole, only when the note would grow past 2 MB or holds a
  character that cannot be stored. The store throws and keeps its text, and
  whoever passed the edit on puts the editor's text back.

`tests/browser/source-live.spec.ts` checks this in Monaco and in the phone's
editor on a page of its own (`tests/browser/harness/source.tsx`), with someone
else at the same note. Only Chromium lets a test compose text, so composing is
not checked in Firefox, in Safari or on a phone.

## Deploying

On a database that ran the first build, first count the notes whose live text
nobody has read. This works before and after the migration:

```sql
select count(*) from private.live_notes where prepared_source is null and sequence > 0;
```

While it is not 0, those notes cannot be deleted as long as live editing is off,
and the conflict does not say why. That is on purpose, because their text is in
no version. Plan to switch live editing on there and have an editor open them.

Functions first, then migrations, then the app, then `mcp-server`, as the deploy
workflow does. Every step in between is safe to stay in while live editing is
off. While it is on, typing waits on the device between the first two steps,
because the function tells the database how much a change took out and an older
database does not know that. Without the `live-notes`
function, `edit_note` changes the saved file. Where the first build of live
editing ran, its live view stops working once the migration is in, until the
new function and app are there.

## Testing it

The stand-in for Supabase in the browser tests (`tests/browser/fake-supabase.ts`) has live notes that run the function's own
code. They are off as on a server. `fakeSupabase(page, { live: true })` turns them
on for one test, and `ELABORATING_BROWSER_TEST_LIVE=1` for every test that does
not say. With `"manual"`, every note is live and what is typed stays private until
Save, which is how the tests of the ordinary editor run on live text. With 1, a test
tagged `@private-draft` runs that way too, because it is about unsaved text. One
tagged `@ordinary-editor` is about what only a note that is not live does, such as
the choice between two versions. `as` signs a page in as a second person. The function's Deno tests need
`--allow-env=PRODUCTION,NODE_ENV,FORCE_COLOR,NO_COLOR,COLORTERM,TERM`, because Yjs
reads those names when it loads; CI passes them.

`tests/browser/live-editor.spec.ts` is the note editor on live text in the whole
app: two people and an agent, drafts, offline, two tabs, closing in the middle, the
switch, roles, moves, deletes and embedded notes. `LIVE_SECONDS=60` makes two people
type for a minute. `tests/browser/live-notes.spec.ts` checks that a note asks once
and does nothing else while live editing is off, that a save beside someone who
types live keeps both, and what the version history shows of a live note.
`tests/browser/live-history.spec.ts` restores versions and undoes agents' changes
while someone types.

`tests/browser/live-rendered.spec.ts` plays the rendered view on its own, in
Chromium and Firefox, with someone else changing its text. `LIVE_LETTERS=299` and
`LIVE_SECONDS=120` make it type longer. "someone changes the text typed in" and
"undo while someone else writes" cover text that is formatted, moved or taken out
under the caret. The spec does not use the library's session or a
server, and it does not run on the phone profiles, which serve only the app.

On December 25, 2026, 104 calls were made to a local database and to the fakes in
the same order: reading, starting, typing, agent edits, presence, saves, moves,
deletes, archiving, the switch, and people without access. The answers were the
same, field by field. The project sync of the app before this change, with its
own tests, also ran against the new server. On December 26, 108 more calls were
compared the same way, with the same answers: versions of typing, reviews, accepting
and declining, restoring and undoing. The review and history code of the app before
this change also worked against that database. It cannot open a version that took
newer text after its list was loaded, until the list is loaded again.

`tests/live-stack/` runs the app's production build in Chromium and Firefox against
a real Supabase stack: Postgres with its jobs, Auth, Realtime and the Edge
Functions. `.github/workflows/live-stack.yml` starts one on GitHub's machines for
each pull request that changes live notes, and on request. It covers two people
who type at once, a reload right after typing, a long time offline, a network that
lets no signals through, a token that runs out, roles and strangers, an agent
over the MCP server, moves, deletes and restores by others, the switch, and five
minutes with three people and an agent. On December 27, 2026, everyone ended with
the same text and each word once. Words reached the other person in 50 to 240 ms
(the medians of the tests), and a version followed 11 to 13 seconds after the
last key, also with every page closed.

Not checked yet: the deployed function on a hosted project, and real phones. The
first build's staging results do not count for this one.

## What comes next

1. Checks on a hosted project with two computers, a phone and an agent, then
   switching it on for some owners, then for everyone.
2. When `unread` is 0 everywhere, the parts for the first build can be removed.

References: [Yjs updates](https://docs.yjs.dev/api/document-updates),
[Supabase Broadcast](https://supabase.com/docs/guides/realtime/broadcast).
