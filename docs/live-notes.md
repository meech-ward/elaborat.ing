# Live notes

## The database

The rules are at the top of `supabase/schemas/live_notes.sql`, and
`supabase/tests/database/live_notes.test.sql` tests them. In short: a note's room
holds its text as a Yjs document beside the file. What people type becomes a file
version when the app asks for one, before anything replaces the text, before the
project is archived, and at the latest about two minutes later by a job
(`sweep-live-notes`, once a minute). A save made outside the room waits until the
room has taken it in. The sections after this one describe the first build of
live editing and change with the function, the agent tools and the app.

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

Hosted Markdown and MDX notes open in **Live** by default. The visible **Sync**
selector has three presets:

| Mode | Your edits | Incoming edits |
| --- | --- | --- |
| Live | Save automatically | Merge automatically |
| Manual save · live updates | Private until Save | Merge automatically |
| Manual save · manual updates | Private until Save | Review and pull explicitly |

The status distinguishes a private local draft, sending, server acknowledgement,
offline recovery and paused saving. Presence distinguishes viewing, active typing
and recent agent activity. **Review changes** compares the server with the last
reviewed text. **Review draft** compares the private draft with the server.
Marking changes reviewed does not pull them. **Pull updates** merges into the
working draft without publishing it. Switching a private draft to Live requires
**Publish draft and switch to Live**.

Sync uses one compact row in the existing editor chrome. Its mode menu, buttons,
presence popover and comparison dialog reuse the app's design-system primitives
and theme tokens. The mode menu explains each choice; the row keeps save state
and new changes visible without a permanent explanation panel. Comparisons open
over the document without changing its layout. Undo and Redo remain in the file
actions menu and on their existing keyboard shortcuts.

Existing ordinary-editor drafts are never silently published during migration.
Save the existing draft before enabling document sync, or export it for recovery.
Accountless notes and servers without the live protocol retain explicit saving.

## Document and durability

A live Markdown or MDX note has one Yjs `Y.Text`, named `source`. Markdown
remains authoritative. The live source editor binds directly to this text and
the rendered preview projects it. A file's stable ID identifies its room; a session ID distinguishes a new
room from an older, closed room with recoverable offline changes.

A clean hosted note joins or starts its persisted room automatically. Existing
private drafts are not silently shared. Other clients join the same room. A room
remains available when every browser closes. Accountless notes and older
servers retain ordinary revision-checked editing.

Supabase remains the only required backend. A user-authenticated Edge Function
validates Yjs updates, bounds decoded state and rechecks project access. Only
its service client can append validated updates. Database mutations independently
check the verified actor's current membership and archive state. A sequence
compare-and-swap closes races between validation and append. Small durable
updates are separate from file versions. Periodic CRDT compaction bounds replay;
immutable mutation receipts preserve retry identity after compaction.

Private Realtime broadcasts contain only file/session sequence signals. Clients
re-read under their current permissions, including on reconnect and foreground.
Broadcast delivery is not a durability acknowledgement. Locally persisted
operations survive reload; the UI reports cloud synchronization only after a
database acknowledgement. A lost reply retries the identical mutation.

A service-prepared checkpoint is committed through the existing user-scoped
`save_files` path. It checks the room sequence and saved file version under the
project lock. Ordinary whole-file writes cannot bypass a live room. Checkpoints
drive history, search, previews and public links; keystrokes do not. Explicit
Save and completed agent edits request a checkpoint. Automatic checkpoints never
authorize or include unpublished manual drafts. A recovery export captures
the current local source, including unsent edits, without requiring a connection. Closing a room
requires a current checkpoint; old offline clients retain an exportable recovery
copy and cannot write into a later session.

## Editor protocol

Live source editing uses the stable Yjs v13 CodeMirror binding, shared by
desktop and phone browsers. Transactions map selections through incoming edits;
Undo tracks this editor's transaction origins. React observes status transitions
and throttled derived views rather than relaying every source keystroke. The
editor and an opened preview stay mounted through ordinary remote updates.
CodeMirror is configured with an explicit LF separator so existing CR bytes
remain part of the source and Yjs offsets stay exact.

Rendered prose edits use guarded source patches and the same shared Undo history.
Custom MDX code retains the existing sandbox and approval gate; collaborative
updates never inherit permission merely because this editor has a private draft.
Comments, suggestions and full export/resource workflows remain in the saved
workbench, reachable by finishing the live session. An open live note blocks moves,
deletes and whole-file replacement; the database also refuses those operations
from older clients.

Each tab has its own durable recovery journal and holds a Web Lock for its writer
identity. Duplicated tabs receive different writers; reopening can reclaim an
inactive writer. Account, file and room epoch partition every journal. Automatic
sends consume only authorized records. Manual Save captures a fixed boundary and sends a garbage-collected current
state update, excluding deleted private typing; later edits stay private. An exact in-flight mutation survives
reload and retries with its original identity. A separate server document receives
updates even when incoming application is paused, without entering the draft’s
outgoing queue. The receiving preference, applied cursor and reviewed baseline
survive reload. Recovery copies from other tabs and older epochs remain exportable.

Presence leases contain no document content. The database derives people and agent
identities from the authenticated session, checks current project membership and
expires typing after eight seconds and viewing after 45 seconds. Browser activity
is throttled independently of text updates and produces no file versions.

Local input does not await the network. Transport batches are bounded, and
origin tracking prevents echoes. Each document has at most one running and one
latest waiting derived projection. Superseding presentation work never discards
source operations. Expensive diff/projection work cannot build an unbounded
queue. The preview updates at most four times a second. A small source update
is journaled locally, sent in a short batch, and checkpointed after two seconds
of quiet or ten seconds of continued editing. Shared source is limited to 2 MiB;
encoded Yjs state and individual transport updates also have explicit bounds.

Agent reads include live source and a version token. Targeted edits carry exact
expected text that uniquely identifies each passage. Changed targets are refused for reread
or review. An unchanged target may move through unrelated edits. Agent activity
and comparisons live outside source; presence never produces file versions.

## Verification and rollout

Local verification on December 9, 2026:

| Check | Result |
| --- | --- |
| Bun suite | 1,962 passed, 13 existing skips |
| Database suite | 1,463 assertions passed, including live Realtime access policies |
| MCP / live validator Deno suites | 221 / 4 tests passed |
| Desktop editor regression run | 96 passed in Chromium and Firefox |
| Final live collaboration run | 16 passed, including storage failure, CRLF/Unicode and a 1,200-paragraph reading fixture |
| Phone browser journeys | 4 passed across iPhone WebKit and Android Chromium |
| Supabase source collection | New validator and shared core included in the CLI deployment artifact, verified through a refusing local API |
| Generated schema | Regeneration reported no changes |

In the small-note, source-only typing fixture, 237 characters produced four
React commits in each desktop engine. Chromium sent one update batch and
Firefox sent twelve; neither created a file checkpoint during the burst.
Local recovery writes were 12 and 262 transactions respectively, including
transport receipts. These are incremental journal writes, not file revisions.
Input-event-to-next-animation-frame p95 was 17.5 ms in Chromium and 8 ms in
Firefox. This synthetic measurement is a paint-opportunity proxy, not a claim
about physical-device input latency, arbitrary documents or sustained load.

The following remain the acceptance criteria for broadening the live editor or
shipping a production release:

- Unit tests for convergence, stale ranges, actor-specific undo, duplicate
  delivery, retry identity, bounded scheduling and recovery.
- Database tests for project isolation, roles, archive/revocation, service-only
  mutation, sequence races and legacy-writer protection.
- Production browser journeys with two source editors and an agent, a read-only
  preview, lost replies, offline reopen and selective Undo. Existing source
  continuity and rendered typing tests remain regression checks.
- Measure input-to-paint latency, main-thread long tasks, bytes, storage and
  checkpoint writes, frame remounts and queue/memory growth on named fixtures.
  Initial targets are p95 below 50 ms desktop and 100 ms phone for representative
  notes; record baseline and stress results separately.
- Reconnect and crash recovery retain every durably acknowledged operation;
  cursor-only and idle activity produce no content writes.
- Real-device composition, dictation and background/foreground checks remain
  distinct from simulator and browser evidence.

References: [Yjs updates](https://docs.yjs.dev/api/document-updates),
[selective undo](https://docs.yjs.dev/api/undo-manager),
[CodeMirror binding](https://github.com/yjs/y-codemirror.next),
[Supabase Broadcast](https://supabase.com/docs/guides/realtime/broadcast).

Follow the repository deployment order: deploy `live-notes`, apply generated
database migrations, publish web assets, then deploy `mcp-server` with its
matching asset manifest. Old clients keep ordinary editing for notes
without a live room and receive an actionable refusal for active rooms. Test
authenticated browser and OAuth agent calls on a hosted staging project before
production rollout. A code build and a mocked transport test do not verify that
hosted authentication boundary. Physical iPhone/Android composition, dictation
and background recovery are separate release checks.

On December 9, 2026, a hosted staging check used an authenticated Chromium
browser and a real OAuth agent session against the deployed MCP and live-note
functions. Concurrent edits converged, selective Undo/Redo kept the agent edit,
the source editor stayed mounted, and incoming changes appeared in the diff.
Duplicate mutation delivery reused its receipt, a stale passage was refused,
unchanged checkpoints added no revision, and finishing retained the latest
source. The browser reported no uncaught errors. Six separate manual-test
fixtures remain ready for human acceptance, including offline recovery, long
scrolling and formatted source. This is staging evidence, not a production
release or physical-device acceptance.

The live function's Deno tests use
`deno test --allow-env=PRODUCTION,NODE_ENV,FORCE_COLOR,NO_COLOR,COLORTERM,TERM`:
Yjs/lib0 read those runtime and terminal flags during module initialization.
CI grants only these names for this function's tests.

### Default-live mode validation, December 10, 2026

The mode and presence extension passed 1,971 Bun tests (13 existing skips),
1,485 database assertions, 221 MCP tests and 26 collaboration journeys across
Chromium and Firefox. These cover private-draft isolation across tabs, explicit
Save boundaries, review without pulling, manual reload, inactive-writer recovery,
mode-switch publication, presence, rendered prose edits, offline retry, source
node retention, long-document scroll, Unicode and storage failure.

Eight collaboration journeys also passed across iPhone WebKit and Android
Chromium, including both manual-save presets. These are phone-browser checks,
not installed-device keyboard or storage-eviction acceptance.

The broader desktop run passed 147 checks. Two menu-count assertions were
updated for the new document-sync action and passed in both browsers. The
ordinary Firefox conflict-resolution check failed once, then passed three
isolated repeat runs and the final targeted run; it remains a recorded flaky
check rather than evidence of a consistently passing full run.

The extension is deployed to staging. An authenticated Chromium browser and
a real OAuth agent verified default Live, concurrent edits, agent presence,
private manual drafts, review without pulling, pull without publishing, explicit
publication when switching to Live, retained editor nodes and deduplicated
checkpoints. No uncaught application errors occurred. Seven separate manual
fixtures were checked against their original content and revisions after the
automated exercise. Human acceptance and production release remain pending.

The subsequent UI refinement reuses the existing menu, popover, dialog, button
and theme primitives. All 28 desktop collaboration journeys passed across the
initial and corrected-locator runs, and all ten phone journeys passed. The final
phone comparison-layout check passed again with bounds proving its actions stay
inside the panel. The checks cover menu keyboard navigation, axe accessibility,
comparison layout stability and horizontal overflow. Hosted browser and OAuth
checks passed again after deployment, with desktop light/dark screenshots and
iPhone/Android browser layout checks. Initial bundle budgets remain satisfied.
