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
| `live-notes` Edge Function | Built. Answers `off` while live editing is off |
| Agent tools: `edit_note`, and saves that keep what others type | Built. `edit_note` works on the saved file while live editing is off |
| Project sync: a save from this device that meets typed text | Built. Does nothing special while live editing is off |
| Browser client library (`src/features/collaboration/`) | Built and tested |
| The note editor on live text, in Source, Split, Rendered and embedded notes | Built and tested in the browser against the stand-in server. Used only where live editing is on |
| Who is here, the choice of saving by hand, suggestions on live text, images, exports and project downloads of what is typed | Not built. See [What comes next](#what-comes-next) |

While live editing is off, every note is edited as before: drafts stay on the
device until Save. The app asks once per project, and does nothing else.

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

Switched off, no room starts and nothing is added to one. Text already typed is
still saved, and saving, moving, deleting and archiving work as before. Rooms
stay, so everyone goes on where they were when it is switched on again.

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
each other and do not deadlock. Checked on December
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
argument, so tests run the same code against the rules in memory. It has three
actions:

| Action | Who | What it does |
| --- | --- | --- |
| `open` | Members | Returns the room. The first editor to ask starts it. A save made outside is taken in |
| `update` | Editors, not agents | Adds one tab's typing |
| `edit` | Editors and their agents | Changes exact passages where they stand now, and saves one version for an agent |

In an archived project `open` shows what was saved last and takes nothing in.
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

A suggestion belongs to the version it was made for, so accepting it over text
that others typed since is a conflict, as it is after any save. The refusal also
undoes the version it had just made of that text, so the app then asks for the
version by itself, and a reload shows what changed. Whether a suggestion should
survive typing elsewhere in the note has to be settled before live editing is
switched on for people who use suggestions.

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
  The ordinary draft store has none.
- **Save** makes a version of everything that has arrived, also when nothing is
  unsaved. A version that comes back is only the new base: it never replaces the
  text, and there is no "changed on another device".
- **What a person sees**: nothing while text arrives within 4 seconds. Then, or
  offline, or when the server refuses, the tab has its dot, the header a word, and
  the note a sentence above it. Closing a tab or the page asks nothing unless the
  text is not on the device yet, or could not be sent.
- **A passage both changed** while one of them was offline or in a draft keeps the
  shared text. The other version is offered above the note to copy.
- **A viewer or commenter** follows live text that is there and never starts it.
- **A role that is lost, a project that is archived, a note that is deleted**: the
  text stays on screen, read only, to copy or export. What was not sent goes when
  the person may edit again.
- **A renamed or moved note** keeps its connection, its text and what was typed.
- **Switched off while a note is open**: the note becomes the ordinary editor in
  place. What the server has not is placed in the saved file as an ordinary
  unsaved draft. Undo starts new there (`localTextStore.ts`).
- **Someone else's code** in a live note asks before it runs, as in a shared
  project, also when this person has been typing. The text stays editable.

What works with saved files asks for a version first
(`versionLiveNotes` in `operationSession.ts`): moves, deletes and folders. It
refuses only when typed text could not reach the server. A project's download
asks for them too (`openVersions.ts`), and says how many open notes still have
text that is in no version, such as a private draft.

An image put in a live note is on this device until Save, as in any note: until
then others see its place without a picture.

## The client library

| File | What it does |
| --- | --- |
| `enabled.ts`, `useLiveNote.ts`, `openLive.ts`, `openNotes.ts` | The note editor's way to it, above |
| `localTextStore.ts` | The text of a note after live editing was switched off: on this device alone, and it still tells its changes |
| `session.ts` | One tab's copy of a note: typing, incoming changes, undo, batches |
| `liveStore.ts` | The document store the note editor works with, over one session (`LiveTextStore` in `binding.ts`) |
| `connection.ts` | When to send, read and make a version: after 10 seconds without typing, and at the latest after 60 |
| `journal.ts`, `recovery.ts` | Text that has not arrived, in IndexedDB, and how another tab or a later visit picks it up |
| `remote.ts` | The calls to the function and the database |
| `mode.ts` | Live, or a private draft until Save |
| `liveView.ts` | What one rendered view shows, which can be behind the text, and where its edits go in the text as it is. Why it can be behind is in [Rendered editing](architecture.md#rendered-editing) |

`session.test.ts` plays random games: several people and an agent type, lose
requests and answers, reload and save from outside, and everyone must end with
the same text and every word. `LIVE_GAMES_MS=120000 bun test ./src/features/collaboration`
plays each of
the three kinds for two minutes.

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
workflow does. Every step in between is safe to stay in. Without the `live-notes`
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
and does nothing else while live editing is off, and that a save beside someone who
types live keeps both.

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
own tests, also ran against the new server.

Not checked yet: the deployed function on a hosted project, real Realtime
delivery, and phones. The first build's staging results do not count for this one.

## What comes next

1. In the editor: who is here, a private draft until Save as a choice, and
   passages that both changed side by side. Then everything that reads a note's
   saved version or its draft: suggestions, images, Format, exports, downloads,
   the assistant, and text left on the device by a note that was not opened again.
2. Signing out and removing a device's data must then cover the library's own
   IndexedDB database, `elaborating-live-notes`.
3. Checks on a hosted project with two computers, a phone and an agent, then
   switching it on for some owners, then for everyone.
4. When `unread` is 0 everywhere, the parts for the first build can be removed.

References: [Yjs updates](https://docs.yjs.dev/api/document-updates),
[Supabase Broadcast](https://supabase.com/docs/guides/realtime/broadcast).
