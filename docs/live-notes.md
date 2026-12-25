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
| Browser client library (`src/features/collaboration/`) | Built and tested. **The app does not use it** |
| Live editing in the note editor, presence in the app | Not built |

So in the app every note is edited as before: drafts stay on the device until
Save. Turning live editing on changes nothing in the app's editor yet. Only an
agent's `edit_note` starts a room then.

## The database

The rules are at the top of `supabase/schemas/live_notes.sql`, and
`supabase/tests/database/live_notes.test.sql` tests them. In short: a note's room
holds its text as a Yjs document beside the file. What people type becomes a file
version when the app asks for one, before anything replaces the text, before the
project is archived, and at the latest about two minutes later by a job
(`sweep-live-notes`, once a minute). A save made outside the room waits until the
room has taken it in.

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

Every function locks the project's row and then the room's. Checked on December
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

It calls the database with the person's own token. Only the functions that store
a checked document use the service role, and those check the person's current
access again. Each change carries an id: sent again after a lost answer, it is
answered with the first answer and added once. Each Yjs client id belongs to the
first person, or agent acting for a person, who writes with it.

A room holds up to 2 MiB of text. When its history is full, the next editor
starts a new document from the same text.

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

## The client library

Nothing in the app imports it. It is here with its tests for the editor that
comes next.

| File | What it does |
| --- | --- |
| `session.ts` | One tab's copy of a note: typing, incoming changes, undo, batches |
| `connection.ts` | When to send, read and make a version: after 10 seconds without typing, and at the latest after 60 |
| `journal.ts`, `recovery.ts` | Text that has not arrived, in IndexedDB, and how another tab or a later visit picks it up |
| `remote.ts` | The calls to the function and the database |
| `mode.ts` | Live, or a private draft until Save |

`session.test.ts` plays random games: several people and an agent type, lose
requests and answers, reload and save from outside, and everyone must end with
the same text and every word. `LIVE_GAMES_MS=120000 bun test ./src/features/collaboration`
plays each of
the three kinds for two minutes.

## Deploying

Functions first, then migrations, then the app, then `mcp-server`, as the deploy
workflow does. Every step in between is safe to stay in. Without the `live-notes`
function, `edit_note` changes the saved file. Where the first build of live
editing ran, its live view stops working once the migration is in, until the
new function and app are there.

## Testing it

The stand-in for Supabase in the browser tests (`tests/browser/fake-supabase.ts`) has live notes that run the function's own
code. They are off as on a server. `fakeSupabase(page, { live: true })` turns them
on for one test, and `ELABORATING_BROWSER_TEST_LIVE=1` for every test that does
not say. The function's Deno tests need
`--allow-env=PRODUCTION,NODE_ENV,FORCE_COLOR,NO_COLOR,COLORTERM,TERM`, because Yjs
reads those names when it loads; CI passes them.

`tests/browser/live-notes.spec.ts` checks that a note opens and saves without any
live request, and that a save beside someone who types live keeps both.

On December 25, 2026, 104 calls were made to a local database and to the fakes in
the same order: reading, starting, typing, agent edits, presence, saves, moves,
deletes, archiving, the switch, and people without access. The answers were the
same, field by field. The project sync of the app before this change, with its
own tests, also ran against the new server.

Not checked yet: the deployed function on a hosted project, real Realtime
delivery, and phones. The first build's staging results do not count for this one.

## What comes next

1. The ordinary note editor on live text, in Source and Rendered, with who is
   here, a private draft until Save as a choice, and recovery of unsent text.
2. Signing out and removing a device's data must then cover the library's own
   IndexedDB database, `elaborating-live-notes`.
3. Checks on a hosted project with two computers, a phone and an agent, then
   switching it on for some owners, then for everyone.
4. When `unread` is 0 everywhere, the parts for the first build can be removed.

References: [Yjs updates](https://docs.yjs.dev/api/document-updates),
[Supabase Broadcast](https://supabase.com/docs/guides/realtime/broadcast).
