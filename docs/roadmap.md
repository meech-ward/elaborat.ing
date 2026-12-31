# Roadmap

Tasks ready for contributors and coding agents are in the [task queue](tasks.md).

The [Swift iPhone and iPad app](apple-delivery.md) is in validation.
Its UIKit navigation and shared editor must pass upgrade, recovery,
account and device checks before it replaces the existing iOS build.
Android continues to use the Expo host. The [parity plan](mobile-parity.md)
tracks workbench behaviour shared with desktop and mobile web.

The phases below are in order. Each phase ends with something that works end to end.
Tasks marked **(open for contributors)** need only this repository, plus your
own free Supabase project for anything that touches the database. They need no
access to the hosted project. Everything else needs the hosted project or the
original prototype.

## Cross-app requirement: progressive loading

**Status:** implemented and locally verified on 2026-11-04.
T55 through T59 cover the public reader, first project open, visible assets,
safe MDX preparation and useful-content checks.

Every app surface should prioritize the requested content, display each safe
ready part immediately, and continue unrelated loading and offline preparation
in the background. This includes the authenticated workbench, unlisted links,
embedded documents and chat cards. Lazy engine imports and first-paint bundle
budgets remain independent from time until a document is readable. Requested
files open before offline preparation, visible assets publish individually,
and checked prose can display while MDX components prepare.

See [progressive loading](progressive-loading.md) for the verified current
behavior, continuing requirements and compatibility boundaries, and
[T55 through T59](tasks.md#t55-show-unlisted-content-before-independent-assets)
for implementation contracts, tests and measurement limits.

## Phase 1: agents can work on your projects

Claude and ChatGPT connect to an account over OAuth and read and edit that
user's files through MCP, on the hosted Supabase project.

1. **Core database (done).** Declarative schema for projects, folders, files,
   file versions and members. Functions to read, list, save a batch of files
   with base versions and an idempotency key, create projects and folders,
   archive and unarchive, permanently delete (people only, never OAuth
   clients), invite, accept (people only) and leave. RLS, explicit grants and
   70 pgTAP tests, passing on the hosted project.
2. **Deploys from GitHub.** Done: `.github/workflows/deploy.yml` runs
   `supabase functions deploy --use-api`, `supabase db push`, then
   `supabase config diff` and `supabase config push` with Supabase CLI 3.6.0,
   two scoped tokens and no `supabase link`, on merge to `main` (see Deploys
   in `architecture.md`). (The pull request check that fails when committed
   migrations are out of date with `supabase/schemas/` is done: the
   `migrations` job in `ci.yml`.)
3. **Sign-in and consent (done).** Email sign-in (link or code, sent through
   custom SMTP), the OAuth 2.1 server with dynamic client registration enabled
   in `config.toml`, asymmetric signing keys, and the app's sign-in and consent
   pages. The app deploys to https://elaborat.ing.
4. **MCP server (deployed).** The `mcp-server` Edge Function from Supabase's
   MCP Server block, with tools that wrap the core database functions, served
   at https://elaborat.ing/mcp through the site's Worker. A `show_file` tool
   shows a file in the chat as an MCP Apps view.
5. **Prove it with real clients (done).** ChatGPT registered itself, the person
   consented, its Auth session carries its OAuth client id, and it created and
   edited a project's notes and a drawing. Claude did the same work on a computer
   and a phone ([hosted checks](platform-notes.md#hosted-checks-on-2026-12-02)).
6. **Hybrid search (built).** Passages per heading, the documented
   `hybrid_search` function, automatic embeddings with the built-in `gte-small`
   model, a `search` function for query embeddings, and an MCP search tool.
   pgTAP tests prove results come only from the caller's projects. Running on
   the hosted project (see "Search" in architecture.md).

## Phase 2: the editor moves in

The full editor from the original prototype, working on per-file storage.
About half of the prototype's code moves over unchanged, a fifth is adapted to
per-file storage, and its server and single-folder storage mode are not
ported. Steps, in order; **(open for contributors)** marks steps that need only
this repository once the steps before them have landed.

1. **The pure editor, drawing and diagram code lands in the repo (done)**, not yet
   mounted: source editor, rendered view and frame, document model, component
   catalog, Excalidraw drawings, D2 diagrams, workbench pieces, appearance and
   UI primitives, with their unit tests.
2. **Drawing tests use a synthetic Obsidian-format drawing (done).** The
   fidelity browser suite opens the compressed fixture, edits it and checks its export.
3. **The build ships Excalidraw's fonts and font worker, proven in a real
   browser (done)** with a Playwright and axe harness: fonts, the font
   worker, SVG export, and drawing fidelity (a no-op open is byte-exact,
   delete and undo, editing a text by its id, image pixels, PNG and SVG
   export) on the synthetic demo scene and on step 2's compressed Obsidian
   drawing.
4. **Notes render and edit in the sandboxed frame, built by the normal Vite
   build (done)**, so the license notices cover the frame's code too. Browser
   journeys on a test page cover typing, selections, split and join, lists,
   protected MDX, edits in flight and arriving diagram previews.
5. **Projects are stored per file on the device, behind one storage
   interface (done)**: IndexedDB keeps each file's draft, saved copy and
   server copy, plus the one batch in flight. Code in
   `src/features/project-storage/`.
6. **Saves sync through `save_files` with per-file conflict recovery (done)**:
   keep mine, keep theirs, or keep both. Tested against an in-memory server
   that follows the database's rules; the first run against the hosted
   project comes with sign-in (step 8).
7. **Open projects hear about remote changes over Realtime Broadcast (done).**
   The database side is live on the hosted project; the app joins the channel
   once it opens projects (step 9).
8. **People sign in with Supabase Auth, and signing out never loses drafts
   (done).** Sign-out runs every registered guard first (the workbench
   registers one that keeps unsaved edits, step 10), and projects stay on the
   device under their account.
9. **The app opens a user's projects at real URLs, online or offline (done).**
   `/projects/<id>/<file path>`; first open prioritizes the requested file,
   with a separate durable partial state while offline data prepares. Cached projects
   open locally, sync in the background and on Realtime change signals, and
   wait on the device while offline. Guarding navigation away from unsaved
   edits comes with the editor
   (step 10). On the projects home, owners and editors archive and unarchive
   a project, and archived projects are listed in their own section and refuse
   changes. The owner can delete a project permanently after typing its title,
   which removes it from the server and from the device. A viewer or
   commenter, and everyone in an archived project, sees it read-only: the page
   says why (with Unarchive for owners and editors), every editor shows its
   files without changing them or keeping drafts, and nothing offers to
   create, import, rename, move or delete files. Complete revisions and ZIP
   exports still require the full offline copy. See [project loading](project-loading.md).
10. **Notes open in tabs, edit in source and rendered views, and save (done)**
    with drafts and conflict recovery (keep mine, keep theirs, keep both, after
    comparing the two versions: a diff for text and D2 code, pictures and
    element counts for drawings; the version not chosen stays in the project
    as a copy), and leaving a project or signing out keeps
    unsaved edits first. Drawings and
    diagrams got their views in steps 13 and 14, and renaming and moving came
    with step 12. The rendered view keeps its place and focus across a Source
    round trip, and switching between Source and Rendered carries the caret
    or selection to the other view, in view and with the keyboard (with
    neither, the text at the top). A touch scroll never focuses the rendered
    view while a tap does, one undo history serves both views, and undoing
    back to the saved text clears "Unsaved changes". File actions also opens
    Version history, grouping the existing saves into complete UTC days with
    a combined before/after comparison and expandable original saves, authors
    and timestamps. Restore saves historical content at the current path with
    normal revision checks, preserving all original records. D2 restores
    regenerate and save all three diagram files together. History loads only
    on request and requires a connection.
11. **Custom MDX components load from project files (done).** A note imports
    named components from other MDX files with `workspace:` specifiers.
    Modules load from their saved copies and run only in the frame, and a
    module saved in another tab or brought in by sync updates the open notes
    that use it. Browser journeys in `tests/browser/components.spec.ts`.
12. **Files and folders can be renamed, moved and deleted, and folders
    created (done).** A rename or move rewrites references in the same save.
    A D2 diagram's generated files go with it, and a folder goes with
    everything in it, its empty folders included, as one save. A delete first
    confirms what goes and lists the files that still refer to it; their
    references are left as they are. Open tabs follow moved files and close
    for deleted ones, and unsaved edits or a sync conflict stop a move or a
    delete until they are settled. Files of kinds the app does not edit (for
    example, ones an agent wrote) are listed and open as text, and can be
    deleted, but are not renamed or moved, and a folder holding one does not
    move. New notes, drawings, diagrams and folders ask for their name first,
    in the explorer where they will appear (a dialog on a phone), and are
    saved at once; a new note that was never saved can be renamed. Files can
    be dragged onto a folder or Project root, using the same checked move
    and reference updates as the move menu. New files and folders use the
    selected folder, or the selected file's parent; selecting a root file
    uses the project root. Choosing a file or tab updates that destination.
13. **Drawings edit, save and export on per-file storage (done).** Excalidraw
    and Obsidian `.excalidraw.md` drawings open on the canvas without being
    rewritten, save on the device, keep unsaved edits across reloads, take a
    newer saved copy when untouched, and export SVG, PNG and Excalidraw files.
    A file that does not parse opens as text with the error. New drawings come
    from the workbench menu. Drawings embedded in notes arrive with step 14.
14. **D2 diagrams compile in the browser, save as one three-file batch, and
    embed in notes (done).** The diagram view has code and a generated canvas;
    Regenerate keeps freehand additions and moved shapes, a syntax error keeps
    the last valid canvas, and renaming a node on the canvas updates the code.
    Notes show pictures of the drawings and diagrams they embed, with a zoomable
    viewer. New diagrams come from the workbench menu.
15. **The app restarts offline (done)**, using vite-plugin-pwa. Once the build
    is cached and a project's offline preparation completes, the app, that
    project and unsaved edits come back with no network. Partial first opens
    retain available files and drafts and resume preparation on reconnect.
    A new version waits until the person chooses "Update ready".
16. **Projects exported from the prototype import into elaborat.ing (done).**
    "A prototype export" in the projects home's import menu reads the
    prototype's one-file JSON export, creates the project on this device in saves of at most 500
    files and 8 MiB, and lists any path this app cannot store with the reason.

Also done in this phase: the comment anchoring library (see the task below).

Editable embedded documents add an MDX `Document` built-in for separate
same-project Markdown and MDX files. The workbench shares one session between
inline views and tabs, retains collapsed drafts, saves loaded descendants,
and refuses cycles. Nested previews preserve the sandbox and offline support.
See [embedded documents](embedded-documents.md) for release status and limits.

## Phase 3: public v1

Browser-generated Notion exports package a note as semantic HTML with local
image assets, expanded child notes and static component output. The note's
file menu keeps source export and offers Export to Notion with a conversion
review before download. This needs no account connection. See
[Notion export](notion-export.md). PDF and direct Notion publishing are not
included in this release.

Google Docs export uses a browser-generated DOCX with editable text and
embedded images, sharing the Notion conversion and isolation contracts.
Project note menus and unlisted readers offer the format without connecting
a Google account. Import into Drive remains explicit; direct publishing is
not included. See [Google Docs export](google-docs-export.md).

Both export formats preserve bounded visual custom components as images with empty input boxes. Supported document content stays editable.
Notion and Google Docs exports offer opt-in links to individual source-backed
components in private and unlisted documents. Recipients can reveal nested
instances using their existing document access. The visual export work and
component target contract are described in
[custom component exports and links](component-exports.md).

Unlisted Markdown and MDX readers also offer the Notion ZIP from their compact
floating controls. Export uses only the already authorized shared bundle,
requires no sign-in, and cancels on a changed bundle or known revocation.

- **All sign-in methods** that exist today: email and password, magic link and
  one-time code (custom SMTP), passkeys, GitHub, Google, and phone codes with
  Turnstile. (Done in the app: the one-time code; passkeys, added in
  Settings and used from "Sign in with a passkey", which show once
  passkeys are turned on in the dashboard, since `config push` does not
  send that setting; and GitHub and Google
  buttons that show once their OAuth apps are set up and turned on in
  `config.toml`.)
- **Generous abuse limits** per user (done: new projects a day and in total,
  saves, searches and agent tool calls a minute, counted in the database so
  every path gets them; see "Limits" in `architecture.md`).
- **Download and import projects** (done: "Download project" in the project
  menu and on each project's card on the projects home saves a .zip of the
  project's files in their folders, exactly as saved, built on the device so
  it works offline; unsaved changes are left out unless the person includes
  them. The local project downloads too. "Import a folder or .zip" on the
  projects home makes a new project from a .zip or a chosen folder, with the
  prototype import's limits and report: saves of at most 500 files and 8 MiB,
  and each path it cannot store listed with the reason, such as unsupported
  binary files or invalid images. A downloaded .zip imports back byte for byte.)
- **Component isolation on a sandbox domain**, with a custom-code notice on
  shared projects (done: a note in a shared project that runs custom code asks
  before it runs it, in the app and in the chat card, and so does a shared
  component file previewed in the card; notes render in a frame served from
  `elaboratingusercontent.com`, or as a `srcdoc` when that page cannot load.
  See "Component isolation" in `architecture.md`).
- **MCP Apps views:** a read-only document with its drawings, a single drawing,
  and draft component previews inside Claude and ChatGPT (done: `show_file`
  shows notes, drawings and diagrams and previews an MDX note's built-in and
  project components, and `preview_component` shows a component file, or an
  agent's unsaved draft, with sample props. Both run the components in a
  sandboxed frame inside the card; charts show as a placeholder there. See
  "Agents (MCP)" in `architecture.md`).
- **Agent visual previews (deployed):**
  private, current-only drawing/D2 PNGs prepare after saved snapshots commit.
  `get_file_preview` reads ready pixels or returns preparing; snapshot-bound
  crops use stored resolution without browser work.
  Coalescing, cancellation, atomic publication and shared attempt budgets keep
  preparation bounded. See [T67](tasks.md#t67-prepare-and-store-current-agent-drawing-previews)
  and the [scope](agent-visual-previews.md) for local and hosted evidence and the
  remaining host-specific image delivery checks. Full note/MDX previews remain
  separate.
- **Connected agents page** to see and revoke agent access (done: `/agents`,
  linked from the account header and menu; it lists grants once the OAuth
  server is on).
- **Self-host guide:** from a new free Supabase project to a running copy
  (done: [self-host.md](self-host.md); its database, functions, app, sign-in
  and agent steps were checked on a local Supabase stack).
- **Hosted launch** at https://elaborat.ing (live; the hosted project stays on
  Supabase's Free plan for now).
- **Personal project categories** (done: home groups projects into
  categories, which can be inside each other, with All projects and Uncategorized filters, multiple category
  assignments, archive/restore and matching MCP tools. Categories belong to
  the person organizing them; only projects are shared. Organization changes
  require a connection, with cached browsing offline. See
  [project categories](project-categories.md)).

## Phase 4: sharing and comments

- Owner review of link discussions and private agent handoffs (T63, T64,
  implemented and verified locally): owners read active and retired link
  threads beside project comments, and their agents receive labelled threads
  through `list_comments`. Any commenter can hand an open project thread to
  their own agent with a private instruction; the owner can do the same for
  link feedback. Link answers stay in the owner's workbench and agent reads,
  with no public link writes by agents. Members get no additional link access.
  Database permissions, ownership changes, MCP tools and Chromium/Firefox
  workbench flows are covered. Hosted deployment is separate.

- Unlisted links for individual files (done): rendered anonymous reading, validated
  rendering dependencies, automatic isolated component rendering without a
  custom-code prompt, owner enable/copy/replace/disable controls and a
  separate discussion that requires sign-in only to post. A link opens with
  the reading settings its owner chose, and each reader can change them for
  themselves. See
  [unlisted file sharing](file-sharing.md) for release scope and checks.
  Root-first streaming and active-link revision checks allow progressive
  reading and cheap unchanged refresh. Independent failures stay local while
  revocation or revision changes invalidate the partial view. See
  [T55](tasks.md#t55-show-unlisted-content-before-independent-assets).

- Share by email, including people without an account yet (done: the owner
  invites any email from the members dialog, through the `share` Edge
  Function; an email without an account gets an invitation email to join, and
  the invitation waits for them once they sign in).
- Accepting invitations and leaving a shared project in the app (done:
  invitations are listed on the projects home, and a shared project's menu
  there has "Leave project"; leaving is refused while this device holds
  changes to it that have not synced).
- Member list (done: a project's menu on the projects home has "Members",
  listing its owner and members with their name, email and role; the owner changes
  a role or removes a member or an invitation there, and agents can read the
  list with the `list_members` tool), and a warning before sharing as editor
  (done: inviting as an editor, or making someone one, asks first).
- Transferring ownership (done: the owner picks "Make owner" next to a member
  who has accepted, in the Members dialog, and confirms; they become the
  owner and the old owner an editor. Delete account offers "Transfer first"
  next to each owned shared project. People only, never agents.)
- The commenter role, and comments on documents, sections, text selections and
  drawing elements. (Database and agent side done: threads, replies, edits,
  resolving and deletes with the access rules for each role, pgTAP tests for
  every role and for agents, the MCP comment tools, and the app's comments
  adapter and store. See "Comments" in `architecture.md`. The comments panel
  is done too: beside the file on a desktop and a sheet on a phone, toggled
  from the editor's top line or ⌘⌥M / Ctrl+Alt+M, live through the project's
  change signals, with whole-file comments, replies, edits, deletes, resolve
  and reopen by role; deleting asks first. Drawings and diagrams have
  comments on elements: pins on the canvas that follow their elements,
  Comment on the selected element from More tools, its menu or the comment
  key (someone who comments but cannot edit selects an element with a click
  and uses the Comment button over it), and a deleted element's thread shown
  detached; a D2 diagram's are on its generated canvas, so they stay through
  Regenerate. Notes mark commented text in Source and Rendered, with a marker
  beside each commented line, and offer Comment on a selection or a heading;
  a thread whose text is gone shows detached, with its quote. Authors show by
  name (set in Settings > Account, else their sign-in provider's, else their
  email), with "via agent" on what their agent wrote; an element's pin sits
  outside its top-right corner; on a phone the text or element being
  commented on moves above the sheet.)

- Several people and agents in one note at the same time. The database, the
  function, the agent tools, the project sync and the ordinary note editor on
  live text are built and tested locally, and switched off, and so is what people
  see: who is here, what changed, and the choice of how to save. Next:
  suggestions and exports on live text, then checks on a hosted project. See
  [Live notes](live-notes.md).

## Phase 5: images in notes and drawings

[Image support](images.md) is implemented and tested through T43 to T50 in the
[task queue](tasks.md#t43-prove-the-image-asset-contract-and-validation).
Hosted private asset upload/download/save and recovery checks passed on
2026-10-20. Image descriptions are manual or requested from an MCP agent,
using the client's own model with no separate OpenAI approval requirement.

This work adds upload, paste, drop, project reuse and explicit URL import,
with private immutable assets, offline recovery, portable references,
Excalidraw copies and chat/agent previews. It also includes crop and resize
copies, rich captions, validated SVG, bounded animation and reviewable
on-demand descriptions through MCP. The document keeps its network isolation.

## Task: comment anchoring library

Done: `src/features/comments/anchoring.ts`, tested in
`src/features/comments/anchoring.test.ts`.

**Goal.** A pure module at `src/features/comments/anchoring.ts` (no React, no
Supabase) that describes a range of text with selectors and finds that range
again after the text changes. It uses the selectors of the
[W3C Web Annotation data model](https://www.w3.org/TR/annotation-model/#selectors)
and the matching approach of Hypothesis's
[match-quote.ts](https://github.com/hypothesis/client/blob/main/src/annotator/anchoring/match-quote.ts).

**API.** Export exactly these:

```ts
export type TextQuoteSelector = {
  type: "TextQuoteSelector"
  exact: string
  prefix: string
  suffix: string
}

export type TextPositionSelector = {
  type: "TextPositionSelector"
  start: number
  end: number
}

export type TextRange = { start: number; end: number }

/** Selectors for text.slice(start, end). Throws RangeError if start >= end or out of bounds. */
export function describeRange(
  text: string,
  start: number,
  end: number,
): [TextQuoteSelector, TextPositionSelector]

/** The best match for the selectors in (possibly changed) text, or null. */
export function anchorRange(
  text: string,
  quote: TextQuoteSelector,
  position: TextPositionSelector,
): TextRange | null
```

**Offsets.** All offsets are UTF-16 code units (JavaScript string indices),
matching editor offsets. This is a deliberate departure from the W3C model,
which counts code points.

**describeRange.** `exact` is `text.slice(start, end)`. `prefix` is up to 32
code units immediately before `start`, and `suffix` up to 32 immediately after
`end`, both clipped at the document edges. If a context boundary would split a
surrogate pair, shorten that context by one unit so it never does.

**anchorRange.** Port Hypothesis's `matchQuote` logic:

1. Find candidates: every exact occurrence of `quote.exact` in `text`
   (`indexOf`). Only if there are none, use `approx-string-match`'s `search`
   with `maxErrors = Math.min(256, Math.floor(quote.exact.length / 2))`. Each
   candidate gives a start and end.
2. Score each candidate from 0 to 1 as a weighted average: quote similarity
   (weight 50, `1 - errors / quote.exact.length`), prefix similarity (20),
   suffix similarity (20), and closeness to `position.start` (2,
   `1 - |candidate.start - position.start| / text.length`). Prefix and suffix
   similarity compare the stored context with the text immediately before and
   after the candidate, the same way Hypothesis's `textMatchScore` does; an
   empty stored context scores 1.
3. Return the highest-scoring candidate. Break exact ties by the smaller
   distance to `position.start`, then the smaller start, then the larger end.
   (Approximate matches that share a start tie at the end of the document,
   where there is no suffix to compare; the longest is the edited quote.)
   Return `null` when there are no candidates.

**Tests** in `src/features/comments/anchoring.test.ts` (Bun; import the
functions by name, and note `describeRange` avoids clashing with `bun:test`'s
`describe`). Each case gives the expected range exactly:

- unchanged text returns the original range;
- text inserted before the range shifts it;
- text inserted inside the range returns the range around the edited quote;
- a quote longer than 32 characters with a few characters changed still anchors;
- a quote that appears twice picks the occurrence whose context matches;
- a quote whose text was deleted entirely (a sentence of 20 or more
  characters) returns `null`;
- ranges at the very start and very end of the document;
- text containing emoji (surrogate pairs) before, inside and after the range;
- `describeRange` throws for an empty or out-of-bounds range;
- the same inputs always return the same result.

**Dependencies.** Add `approx-string-match` at an exact version. Nothing else.

**Done when** `bun run build`, `bun run typecheck`, `bun run lint` and
`bun run test` pass, and the module imports nothing except
`approx-string-match`.
