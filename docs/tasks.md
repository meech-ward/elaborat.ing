# Task queue

The open work on elaborat.ing, each task written so a contributor or a coding
agent with only this repository can pick it up. The maintainer keeps it
stocked. When you finish a task, mark it **Done** in the same change, and add
anything you noticed but didn't fix, as a new task or a line under "Small
things".

**How to work the queue**

1. Fetch the latest `main`.
2. Take the first task marked **Ready** that no open pull request names.
3. Do it following [AGENTS.md](../AGENTS.md): the smallest complete change,
   with a test that fails without it.
4. Contributors: work on a branch from `main` and open a pull request titled
   `T<number>: <task title>`, listing what you checked and any decision the
   maintainer should confirm. Don't merge. The maintainer's own agents open
   pull requests too, following [Branches](../AGENTS.md#branches), and merge
   once the checks pass and the maintainer agrees; CI runs again on `main` and
   the deploy follows.

Every task is done only when `bun run build`, `bun run typecheck`,
`bun run lint` and `bun run test` pass, plus the task's own checks.

Status values: **Ready** (take it), **Waiting** (depends on something named in
the task), **Taken** (someone is doing it; skip it), **Done**.

People using the app report bugs as
[GitHub issues](https://github.com/meech-ward/elaborat.ing/issues); the
maintainer turns the ones to fix into tasks here.

## Open

## T34: check live drawing and writing in Claude and ChatGPT, and answer three host questions

**Status:** Both desktop and iPhone hosts completed drawing and note writes.
The measured Claude desktop card received one partial input. The measured
ChatGPT desktop cards and both hosts' iPhone cards received zero partials.
Both desktop hosts and the Claude iPhone app displayed all five drawings.
The signed-in ChatGPT panel and its second pass remain open. See the
[hosted checks](platform-notes.md#hosted-checks-on-2026-12-02).

Run these in a new signed-in Claude chat and in ChatGPT after refreshing the
connector, on a computer and on a phone. Record what appears in each host:

1. "In my elaborat.ing project, make a drawing `art/signup-flow.excalidraw` of
   a signup flow and let me watch you draw it." Shapes draw in while the agent
   writes, then the saved card takes over.
2. "Write a new note `notes/launch-plan.mdx` about the launch and let me watch
   you write it." The text comes in as it is written.
3. "Change `art/signup-flow.excalidraw`: rename one box and colour another
   blue, and let me watch it change here in the chat." The saved drawing
   shows, then the changes draw in.
4. ChatGPT only, with the elaborat.ing panel: open the drawing in the panel,
   then ask for a step added with `draw`, a few elements at a time; and have a
   note written with `append_to_note`, one section per call, while it is open
   in the panel. Each step fades in, each section writes in.
5. Show a note with more drawings than fit in one result (five large
   hachure-filled drawings). All of them show, the last ones a moment later.
6. Claude only: "Make a D2 diagram `art/blog-schema.d2` of a blog's database
   tables and show it to me." Does the diagram draw, or does the card say to
   open it, and does the model then offer a drawing?

What it answers:

- **Does ChatGPT stream a tool's input to the card while the model writes
  it?** The measured ChatGPT cards on desktop and iPhone received the
  completed input with no partial updates. The temporary measurement tool
  has been retired.
- **Does Claude's card run D2's engine?** If not, see T35.
- **Do ChatGPT's results of the card's own tool calls keep `_meta`?** The card
  no longer depends on it (deferred drawings come through `card_embed`, and a
  reload never falls back to older text), but `panel_pass` still does (T38).

The remaining acceptance check is the second page of the signed-in panel
(T38). Record the result in [platform notes](platform-notes.md).

## T38: panel_pass works where a host drops _meta from the view's own calls

**Status:** Waiting (T34's answer on `_meta`)

The panel's view gets a one-time pass for each page it opens from
`panel_pass` (`supabase/functions/mcp-server/tools/panel.ts`), in the
result's `_meta` only. If ChatGPT drops `_meta` from the results of the view's
own calls, the panel can't open a second page. If T34 finds it does, send the
pass where the view can read it; the tool is the view's alone.

## T41: one D2 engine at a time across chat cards

**Status:** Waiting (host coordination for a global cap across isolated cards)

Cards that share a storage bucket use an exclusive Web Lock around each
layout. Each card creates its worker only for an actual compile, terminates
it on completion or failure and stops a stalled compile after 30 seconds.
Live source needs no engine. These changes remove idle worker overlap when
diagrams arrive back to back. Cached results need no worker.

Opaque cards cannot acquire a shared Web Lock, and distinct host-provided
origins or storage partitions have different lock managers. Active compiles
in those cards can still overlap. A hard cap across them requires a
cooperating host or a service that coordinates layout. The existing host
policy declares no new frame or connection origins.
[Diagram worker and isolation](architecture.md#agents-mcp)

## T68: settle the 18 React findings that only Oxlint reports

**Status:** Ready

Lint moved from ESLint to Oxlint with the same rules. Oxlint's own React
Compiler checks report 18 findings in three components where ESLint's plugin
reported none, so `.oxlintrc.json` turns those rules off for those three files
and they are checked as they were before. Nothing about the components changed.

- `src/features/workbench/WorkspaceSession.tsx`: `react/refs` at lines 2228
  (three), 2231 (two), 2326 and 2351; `react/set-state-in-effect` at 390, 536,
  1279, 2004 and 2023; `react/immutability` at 876 and 1827;
  `react/preserve-manual-memoization` at 832 and 866.
- `src/features/file-history/FileHistoryView.tsx`: `react/immutability` at 101.
- `src/features/host-probe/EmbedProbePage.tsx`: `react/purity` at 228, a
  `new Date()` while rendering, which ESLint's rule did not count.

The line numbers are from the change that added this task. To see the findings
today, remove the three entries under `overrides` in `.oxlintrc.json` and run
`bun run lint`. Fix each one, or disable that line with the reason it is safe.
Done when the three entries are gone and lint passes.

## Done

The [app-wide progressive loading requirement](progressive-loading.md) applies
to every surface, including existing features. Its completed implementation
tasks are [T55](#t55-show-unlisted-content-before-independent-assets),
[T56](#t56-open-the-requested-project-file-before-offline-preparation),
[T57](#t57-prepare-only-visible-assets-and-publish-each-ready-result),
[T58](#t58-show-safe-document-content-while-mdx-components-prepare), and
[T59](#t59-check-time-until-useful-content-across-the-app).
Implementation was authorized on 2026-11-04. Each task below records the
corresponding implementation and verification status.

## T35: show D2 diagrams in chats whose policy doesn't let the card run D2's engine

**Status:** Done for the verified Claude desktop and iPhone hosts. The new D2 drawing
rendered in its chat card on 2026-12-02. Keep the existing fallback for
other hosts and revisit a hosted layout service when a supported host needs
it. See [platform notes](platform-notes.md#hosted-checks-on-2026-12-02).

The chat card lays out a new or changed D2 diagram with D2's WebAssembly
engine in a `blob:` worker (`src/chat-card/diagram/`). Its operation depends
on the host's worker and WebAssembly policy. When a host blocks the engine, the card shows a link, and the model hears it can offer
an Excalidraw drawing instead.

To show the diagram anyway, it has to be laid out on a server and sent as an
SVG, as drawings are. Edge Functions can't run the engine (the WebAssembly
build takes about 350 MB of memory to start). The native `d2` binary (v0.7.1)
lays out a six-table diagram in about 0.25 s with dagre (about 42 MB) or 1.6
to 1.8 s with ELK (about 150 MB), so a small container service would do, at
some cost. Done when this is decided, and, if built, `show_file` sends a
server-drawn SVG for a diagram the app hasn't drawn yet.

## T39: the diagram view shows D2's errors as plain lines

**Status:** Done

The workbench previously displayed D2's JSON diagnostic list, including its
virtual entry path. Workbench and card now use the same formatter. The
workbench shows a separate line for each compiler diagnostic with the actual
file path and D2's line and column. Opening invalid code and regenerating
an existing diagram use the same display and keep the last valid canvas.

## T40: arrows meet rounded rectangles at their outline

**Status:** Done

Drawing completion now measures the same quadratic corner curve Excalidraw
draws, including adaptive, proportional and explicit corner radii. The saved
and live versions share the calculation and retain the normal 8 px binding
gap. The drawing tests cover straight sides, square corners, rotated shapes
and asymmetric approaches to rounded corners.

## T43: prove the image asset contract and validation

**Status:** Done

Start [image support](images.md) by settling the contracts its implementation
depends on. Files, history, sync and archive import are text-only today;
preview CSP permits only `data:` images. The scope proposes binary project
files backed by immutable private Storage objects and normal relative
Markdown references in both `.md` and `.mdx`.

Prove a bounded image validator and thumbnail decoder in the intended
browser/server runtimes, including corrupt input, format spoofing, dimensions,
orientation, transparency and bounded animation. Confirm the proposed 5 MiB
original and 8 million pixel limits against runtime memory. Choose and
record the per-account quota for retained/staged bytes and preview budgets.
Define owner charging and atomic quota checks on ownership transfer, and
historical path/version lookup so old notes keep their original images.
Specify file payloads, upload reservation and commit contracts, source path
resolution, and compatibility for older clients before binary writes exist.

Done when a focused executable proof and its tests pass, these open choices
are recorded in the architecture and image scope, and T44 can implement
the contracts without another data-model decision. Use official Storage
APIs; do not introduce a public bucket or relax document isolation.

## T44: private image storage and revision checked asset saves

**Status:** Done

Implement T43's asset contracts from [the image scope](images.md#asset-storage-and-saves).
Extend current project files and file history to distinguish text from
immutable image references. Add upload reservations, authoritative validation,
quota accounting for staging and retained bytes, and asset-reference changes
to the existing atomic `save_files` batch with idempotent retries.

Declare the private bucket in `supabase/config.toml`, add its explicit
provisioning step to deployment and self-host setup, and declare policies,
tables and functions in `supabase/schemas/`. Generate migrations with the
pinned declarative sync command, never by editing generated migrations.
Storage reads follow accepted project membership; writes require edit access
and an active project. Refuse client overwrite and physical deletion,
including from OAuth sessions.

Keep committed historical bytes. Add safe expired-staging cleanup and durable
Storage API cleanup after person-authorized permanent project/account
deletion, capturing object keys before database cascades remove metadata.
Cleanup retries must not race an active upload or a committed save. Charge
the project owner, reassign that charge atomically on ownership transfer,
and preserve other people's project assets when an uploader deletes their
account. Resolve historical references against their saved versions.

Done when pgTAP proves role isolation, pending/revoked membership, archive and
OAuth physical object delete/overwrite refusal; function tests prove
validation, foreign or missing asset refusal, quota races, retries and
cleanup; and a private hosted
upload/download/save is verified with a disposable test project.

Hosted verification passed on 2026-10-20: PNG URL import and SVG upload,
private asset saving, reload with rich captions and visible SVG text, and
downloaded originals with matching SHA-256. The SVG check also verified
explicit Sync now recovery from a refused upload.

## T45: durable image drafts and offline asset sync

**Status:** Done

Add image bytes to the partitioned device model in
`src/features/project-storage/`, following [the image save flow](images.md#asset-storage-and-saves).
Migrate IndexedDB without losing existing text projects. Persist image bytes,
their draft references and dependencies together; prepare hashes and decoding
before the transaction. Reuse the existing Save/Discard, batching, conflict
recovery, pending mutation and sign-out/departure guards.

Upload first, then commit references and text in one server save. Retry lost
answers with the same identities. Cache current project images before showing
the project ready offline; show progress and storage failures. Include the
signed-out local project, sign-in migration and cross-tab updates.

Done when tests cover offline insertion and reload, incomplete downloads,
upload-success/save-failure, save conflicts, lost replies, discard and shared
asset retention, account isolation and access loss. Text-only databases must
upgrade without changing their saved content or drafts.

## T46: portable image files and safe reference changes

**Status:** Done

Extend ZIP/folder import and export in `src/features/projects/projectArchive.ts`
and its callers to carry image bytes alongside unchanged UTF-8 text. Export
real files at their logical paths with no storage URLs or backend ids. Include
bytes required by drafts when the person includes unsaved changes. Validate
binary imports with the same limits as uploads and report skipped entries.

Add parser-backed image references and document-relative path resolution to
the workbench. Test Markdown reference images, static literal image tags,
encoded legal filenames, component-module paths and path traversal refusal.
Extend move/delete planning so moving an image, folder or referring note
rewrites supported references atomically and deletion lists its dependants.
Computed or ambiguous affected references must still stop a move.

Done when ZIP and folder round trips preserve image bytes and note/drawing
text, saved/draft downloads are complete, names cannot escape the project,
and move/delete tests prove source precision and conflict handling.

## T47: insert and view images in notes and drawings

**Status:** Done

Implement [image authoring](images.md#authoring):
Image in both rendered insertion controls, upload, clipboard image paste,
file drop and choosing an existing image. Write standard Markdown image
syntax in `.md` and `.mdx`, with alt text or Decorative, responsive layout,
original colours, enlarged view, reference replacement/removal and shared
source/rendered Undo. T50 adds rich captions and persistent resize/crop copies.

Revalidate the target after asynchronous work and keep pending image bytes
with the draft. The trusted app resolves references and supplies validated,
bounded image payloads for the current session/revision; keep both CSPs
data-only and reject invented paths. Viewers, commenters and archived
projects cannot mutate images through controls, paste, drop or messages.

Verify native Excalidraw upload/paste/drop and add choosing a project image
as a native scene copy. Check the final 2 MiB drawing limit including base64
overhead; offer an explicit smaller copy or leave the drawing unchanged.
Preserve existing scenes and image export fidelity.

Done when Chromium/Firefox journeys cover every ingestion path, placement,
cancel/failure, tab switches, alt editing, Undo/Redo, Save/Discard, reload and
offline use. Include phone, keyboard, axe, transparent/portrait images,
unchanged surrounding source and no remote requests from malicious MDX.
Recheck shell and rendered bundle loading rules.

## T48: image previews and existing image use in chats and agents

**Status:** Done

Make `show_file` and the card display image files and local image references
in plain Markdown and nested MDX, without weakening the preview sandbox.
Replace the server drawing renderer's image placeholders with bounded,
validated native image previews, preserving transforms, crop and opacity.
Add thumbnails and bounded deferred loading within the card's existing size
limits, with alt text and an Open in elaborat.ing fallback.

Add image metadata listing and insertion of existing project-image paths to
MCP and the in-app assistant. Return metadata instead of original bytes for
standalone image file reads. Preserve existing native drawing text reads,
which can contain embedded image payloads. Preserve project permissions,
version checks, change attribution and the assistant's Save/Discard flow. Deploy
readers before enabling binary writes, using T43's old-client compatibility
contract. Update file-format guidance and bump the plugin version if its
skills change. Rebuild the card and bump its view URI when its output changes.

Done when function/card tests cover Markdown, MDX, standalone files, native
drawing images, size caps, deferred failures and hosts without app tool calls.
Test malicious scene entries with remote URLs, spoofed formats, SVG,
animation and oversized/corrupt bytes. Unsupported legacy entries keep
their saved bytes with a display fallback. Browser tests cover the assistant
and panel; logs/results/source contain no credentials or signed asset URLs.
Historical note previews must not pick up a replacement image at the same
path. T43 through T48 complete release one.

## T49: import an image from a URL without remote document requests

**Status:** Done

Add explicit Import from URL to the shared image picker, following
[the URL import contract](images.md#network-isolation-and-url-import). Fetch an image once,
validate and save a private project copy, and insert its local reference.
An external Markdown image can offer Import this image; opening a note or
executing document code never starts an import. Require edit access and an
online connection, and preserve the original source on cancellation/failure.

Prove HTTPS/public-destination enforcement at connection time in the chosen
runtime, reusing the outbound callback checks where applicable. Bound three
redirects, total time, streamed bytes and decoded pixels. Recheck every hop,
block private/metadata/loopback/reserved IPv4 and IPv6, prevent DNS rebinding,
and forward no cookies, authorization or referrer. Add rate/reservation limits
and duplicate-safe retries. Authenticated sources and page scraping are out
of scope. Any agent import tool has `openWorldHint: true` and requires
authorization for the external fetch; document text is not authorization.

Done when adversarial network tests cover redirects to private hosts, mixed
DNS answers, rebinding, alternative IP forms, slow/chunked/oversized or
mislabelled responses, cancellation and retries. Browser tests prove the
saved image works after its source URL disappears and while offline, with
no third-party request when viewing it.

## T50: image transforms, rich captions, SVG, animation and description suggestions

**Status:** Done

The expanded [image feature set](images.md) includes explicit crop and resize
controls that produce new copies and retain originals; portable figure captions
with inline Markdown; validated, bounded SVG and animated GIF/APNG/WebP; and
description suggestions requested through MCP, using the client's own model.
Exercise these in notes and drawing insertion, with exact source Undo/Redo,
offline recovery, malicious SVG and animation budgets, and no document network
access. Description generation starts only when the person asks their MCP
agent. Supply only a bounded preview through `get_image_preview`; save alt
text only when asked, through the existing revision-checked note edits.
The image picker keeps manual descriptions without a direct model connection.

## T51: editable, collapsible document embeds

**Status:** Done

The MDX `Document` built-in embeds a separate same-project Markdown or MDX
file with lazy expansion, retained collapse, an Open separately action and
inline editing. Tabs and all embeds share one canonical draft, source buffer
and undo history. Parent Save includes changed loaded descendants through
ordinary per-file revision checks and names failures without dropping drafts.

References are parser-backed, participate in move/delete planning and refuse
URLs, computed paths, cycles and excessive nesting. Nested opaque previews
keep the existing network restrictions. Open, Save and Run require trusted
user gestures, and custom-code consent stays bound to the document identity.
Chat cards offer a safe same-project link. See
[embedded documents](embedded-documents.md) for the design, checks and limits.

## T52: personal project categories

**Status:** Done

Build the [project category scope](project-categories.md): a flat category
overview and project filters, multiple personal category assignments,
create/rename/archive/restore, cached offline browsing and matching MCP tools.
Keep project sharing and content revisions separate. Declare two tables with
RLS, explicit grants and checked RPCs, generate the migration and prove account
and project-access isolation with pgTAP. Preserve legacy project storage,
invitations, existing role actions and the no-category home. Browser, bundle,
function and database checks pass; hosted verification follows the automatic
release gate. See the scope for behavior and verification details.

## T53: unlisted file links and signed-in public discussion

**Status:** Done

Build [unlisted file sharing](file-sharing.md), separate from project
invitations: anonymous rendered reading of one saved file and its statically
authorized embeds, revocable owner links, and isolated public discussion.
Preserve drafts through sign-in, omit public email addresses and retain the
existing renderer isolation. Verify database access boundaries, browser
journeys, bundle budgets and the hosted flow, including the supplied script.

## T54: rendered typing keeps up in long notes

**Status:** Done in the workbench.

Long rendered notes (32,768 UTF-16 units and above) parse and compile their
complete source in a dedicated worker. The page rebuilds the source mapping
against its own editor nodes and verifies every transaction before committing.
Short notes and browsers without worker support use the same local compiler.

A 61,798-byte Markdown fixture with 114 formatted paragraphs was edited one
character at a time in the production harness. Over ten warm edits on this Mac,
the median longest main-page timer gap fell from 48 to 18 ms in Chromium and
from 555 to 59 ms in Firefox. Median time to commit was 71 to 101 ms in
Chromium and 579 to 488 ms in Firefox. These measurements include concurrent
build activity. The Chromium and Firefox regression verifies the worker starts
and the final source is exact. The mapping round-trip test covers marks,
nested lists, component islands and entities.

## T55: show unlisted content before independent assets

**Status:** Done (2026-11-04)

Implemented root-first, no-store NDJSON reading. Complete validated requested
source appears before child files and image bytes. Four dependency workers and
three image workers share the bounded, server-parsed graph. The 128-identity
limit includes missing and optional paths before requests are queued. Every
published result rechecks capability and revision; malformed streams and
access/revision changes invalidate the partial view. Individual descendant
failures remain local.

The viewer loads alongside data. Cheap unchanged checks leave incomplete
streams and healthy content intact. The client validates declaration order,
UTF-8 framing, completion and aggregate bounds. Export preparation completes
and verifies the frozen graph and original bytes before offering a package.
There are no client-authorized paths, Storage URLs, account credentials or
public offline response caches.

Evidence: file-share Deno authorization, queue, cancellation and limit tests;
sharing boundary/export unit tests; `progressive-public.spec.ts` and
`file-sharing-public.spec.ts` in Chromium and Firefox. The repeated hosted
reference is a baseline of the old deployment, recorded with measurement
limits in [progressive loading](progressive-loading.md).

## T56: open the requested project file before offline preparation

**Status:** Done (2026-11-04)

Implemented targeted authenticated file reads before full metadata and image
preparation, including another requested path during an incomplete pull. A
selected image can join a healthy immutable transfer or start ahead of queued
background images. Catalog lookup does not wait for other projects' pulls.
Ready assets publish after their durable transactions commit.

IndexedDB v3 stores a partial-readiness marker separately from the complete
revision. Upgrades preserve committed drafts; older tabs must reload before
writing. Interrupted pulls, quota errors and lost access keep the previous
checkpoint. Recovery preserves drafts, versions and pending mutation identity.
Metadata/Storage reads are cancellable; an already-sent authoritative save can
settle before optional pull cancellation. ZIP snapshots refuse incomplete data.
See [project loading](project-loading.md) for the full contract.

Evidence: `progressiveLoading.test.ts`, existing storage/sync/image suites,
SDK cancellation tests, and `progressive-project.spec.ts` in both browsers.
Journeys cover blocked bulk metadata, same-project navigation, partial offline
restart/reconnect, queued image priority, the chat panel and optional precache.

## T57: prepare only visible assets and publish each ready result

**Status:** Done (2026-11-04)

Implemented separate bounded image/drawing queues with per-result publication.
Source-only, hidden and initially collapsed previews do no unseen pixel or
drawing-engine work. Opened child sessions retain their drafts, undo and component
state while hidden/collapsed work is suspended. Explicit export and image
inspection request the resources they need.

Exact asset/source/companion identities retain ready pixels as siblings arrive,
invalidate replacements independently and refuse late results. Known image
dimensions reserve layout through bounded data-only messages. Chat cards share
two deferred host calls; portals preserve prose DOM/selection, and their first
component-frame transition waits for an active text selection to finish.

Evidence: asset concurrency, image-dimension, activity/protocol and shared
resource-cache unit tests; `progressive-preview.spec.ts`, `chat-card.spec.ts`,
embedded-document and image regressions in Chromium and Firefox. Existing
resolution, payload, isolation and offline guarantees remain.

## T58: show safe document content while MDX components prepare

**Status:** Done (2026-11-04)

Implemented a complete-source, display-only MDX projection with exact source
mapping, no executable document ESM/expressions and static protected islands.
Independent prose remains readable while modules or consent wait and after a
component fails. Source stays editable; rendered writes and export snapshots
wait for matching approved authority. Invalid MDX remains a parser error.

Source completion retains valid metadata while a later incomplete edit is
being checked; that catalog grants no execution authority. Runtime errors are
scoped to the current document, source, environment and render epoch. Newer
source/modules can recover without stale errors replacing the current view.
Frames, prose selection and healthy component state survive resource arrivals.
See [component preparation](progressive-components.md).

Evidence: projection/protocol tests plus delayed/failed module, runtime recovery,
consent, inline Source, navigation, nested-document and selection browser checks.

## T59: check time until useful content across the app

**Status:** Done (2026-11-04)

Implemented production-browser readiness ordering with independently blocked
metadata, images, drawing/decoding and component work. Tests measure project
home, first/cached Source/Rendered, expanded documents, public readers, cards,
chat panels and offline completion separately. Sanitized JSON attachments
contain timings and counts, never document contents, tokens or credentials.
Navigation-relative milestones include prior actions; aggregate request totals
are not isolated render/expansion durations.

The requested-Source test has a 20-second CI guard, while controlled gates
prove unrelated work cannot block ready content without relying on wall-clock
sleeps. Existing first-paint byte budgets remain unchanged. Optional precache
can be held while text is usable and then completed without changing inventory.

[Progressive loading](progressive-loading.md) records the anonymous hosted
baseline, local check evidence and limits. These observations are not a
production SLA; real-device/network targets and new hosted timings require
post-deployment samples of this branch. Existing editing, accessibility,
consent, revision, cancellation and offline regressions accompany the new checks.

## T60: prove custom component capture inside the existing sandbox

**Status:** Done. The [capture findings](component-exports.md#verified-capture-behavior) cover Chromium, Firefox, WebKit and installed Safari.

Follow [custom component exports and links](component-exports.md). Compare
the exact published browser capture candidates against the production opaque
preview and current CSP. Start with html-to-image 1.11.13 as a candidate,
without treating its upstream browser claims as proof. Do not add network,
same-origin permission, a proxy, or capture code to initial preview bundles.

Prove a scrubbed detached clone, empty visual form controls, current-state
capture, fonts, data-only assets, modern CSS and origin-clean canvas output.
Define raster transport, byte/pixel/DOM/deadline bounds, failure diagnostics
and cancellation before increasing any protocol limit. Measure Chromium,
Firefox and real Safari, including phone widths, tall components, autofill,
passwords and offline repeats. Record supported behavior and choose a pinned
implementation only when the checks pass. This task changes no share access.

## T61: preserve visual custom components in Notion and Google Docs exports

**Status:** Done. Private imports in Notion and Google Docs preserved the form graphic and editable surrounding text. Chromium and Firefox verify the ZIP and DOCX, matched live and offscreen views, output pixels, value omission and cached offline repeat. See the [import checks](component-exports.md#verified-capture-behavior).

Implement the proved path from [the proposal](component-exports.md) in common
export preparation. Keep supported content editable and drawing/image exports
native. Unknown visual components get bounded PNGs with an authored label or
caption; unrepresentable components retain explicit fallback and diagnostics.
Preserve source, asset and module authority, input-value omission, code consent,
live focus/scroll/state, revision invalidation, isolation and complete-package
checks. Add no automatic model calls, account connection or sharing changes.

Done when Chromium and Firefox journeys verify both formats, image bounds and
detail, original assets, cached offline use, cancellation and stale replies.
Inspect every page of the reference DOCX and perform actual Notion/Google Docs
imports before claiming their fidelity. Record real Safari capture results and
any supported-browser limitation explicitly. Keep all first-paint budgets.

## T62: link exported components to their place in the original document

**Status:** Done

Define the bounded, versioned target and safe fallback in
[the proposal](component-exports.md). Reuse the current unlisted link or the
private document's authenticated URL. Resolve only against files and instances
already authorized for that reader; never enable a share or add generic file
reads. Published targets cannot rely on raw render IDs or assume prose-only
reveal handles component islands.

Add checked object reveal and collapsed-ancestor expansion, layout readiness,
correct nested scrolling, accessible announcement and navigation cancellation.
Activate Rendered for private targets while preserving drafts and code consent.
Handle path-based root renames and hidden tabs without triggering arbitrary
component actions. Make interactive links an explicit export option because an
unlisted URL grants access to the latest whole shared document, not just its
captured component.
Test exact and changed revisions, duplicate instances, moved/deleted targets,
draft-only components, invalid fragments, revoked shares, private access,
back/forward and mobile use. If matching is absent or ambiguous, show the
document with a clear notice and do not select a different component.
Standalone public component routes and persistent source IDs are separate
decisions; source and sharing remain unchanged by exporting.

The versioned fragment and checked renderer are documented in
[the component link contract](component-exports.md#links-to-the-interactive-component).
Browser regressions exercise links from actual ZIP and DOCX downloads,
private access and rename, shared nested scrolling, keyboard focus, hidden
tabs, history and revocation. Unit cases cover changed and ambiguous source,
draft fallback, invalid targets and bounded instance chains.

## T63: show link discussions to the owner and the owner's agents

**Status:** Done

Read link threads beside project threads in the owner's workbench and through
`list_comments`, including per-file counts and source labels. Members, other
accounts and anonymous callers get no new access. Retain public author privacy,
normal anchor placement and human-only public link writes. Project reply and
resolve operations refuse link threads with an explanation.

Retired links stay readable to the current owner and their agents, with a
Retired link label. Replacement and re-enabling create a fresh link record;
old discussions do not become public through a new token. See the decision in
[architecture](architecture.md#data). Verify the access matrix in pgTAP and
the owner workbench in Chromium and Firefox.

Verified locally with the owner-link pgTAP access suite, MCP tests and
Chromium/Firefox comment regressions. Generated migrations match the schemas;
hosted deployment is separate.

## T64: let a person hand any comment thread to an agent, with a note

**Status:** Done

A person with comment access can ask their own agents about any open project
thread, whoever started it, with an optional note. Requests belong to the
asker, can be withdrawn, and `list_comments` with `ask_agent` and `since`
returns that person's active requests with the note and asker. Agents cannot
make or withdraw requests; the reviewer's words stay unchanged.

The owner can also request review of a link thread, including a retired link.
Project answers remain version-linked replies. `answer_link_comment` stores
link answers separately and shows them only in the current owner's workbench
and agent reads. Public link discussion receives nothing. Verify request
permissions, account isolation, cursors, ownership changes and public-answer
separation in database and browser tests, and update the plugin skill/version.

Verified locally with 1,217 database assertions across 22 suites, MCP and event
sender tests, workbench handoff tests in Chromium/Firefox, and the full app
checks. The legacy-request data migration preserves existing asks and cursors.
The combined checkout includes the comment-loop skill in plugin version
`0.2.20`. Hosted deployment is separate.

## T65: prove native visual previews for agents

**Status:** Done

The standalone native SVG-to-bounded-PNG renderer is verified in Chromium and
Firefox, including native fonts and the emitted subset worker, frame clipping,
normalized crops, embedded images, compressed Obsidian files, live D2 and
explicit invalid/corrupt input failures. The scoped bounded lz-string decoder
and native SVG namespace correction have dedicated regressions. See the
[verification record](agent-visual-previews.md) for hosted and client scope.
These renderer checks do not prove the stored background pipeline in T67.

## T66: add explicit agent file previews

**Status:** Done

The original `get_file_preview` implementation read a single RLS-scoped saved
input snapshot, returned one model-visible PNG and metadata, and bound detail
crops to all input identities and versions. Request-time Excalidraw/D2
rendering used the private Worker browser adapter with isolated contexts,
service authentication, exact asset rules, resource limits, cancellation and
fail-closed service limiting. It did not save generated files or forward user
credentials to the browser.

The build/deploy flow pairs immutable renderer assets with the MCP manifest,
retains prior builds and configures a separate service credential. Skills and
plugin version are updated. Deployment and supported client observations are
recorded in [the scope](agent-visual-previews.md).

The adopted replacement is T67: stored background preparation with no browser
work on preview reads. T66's earlier checks do not establish that replacement.

## T67: prepare and store current agent drawing previews

**Status:** Done

Authorized and deployed on 2026-11-15. Implementation, CI and hosted
save-to-preview replacement are verified. Host-specific MCP image delivery
and hosted disconnect timing remain follow-ups below.

Replace request-time rendering with a database-owned background pipeline for
saved `.excalidraw`, `.excalidraw.md` and `.d2` snapshots. Every relevant commit,
including D2 companion-only changes and offline synchronization, atomically
invalidates the old artifact and advances one latest generation. Preparation
must work for MCP-only files without an app session. Normal saves do not wait
for a browser, and MCP reads neither render nor enqueue work.

Declare `public.drawing_previews` with RLS, explicit grants and tests. Keep one
current PNG per file, capped at 96 KiB in `bytea`, plus bounded metadata; retain
no historical preview artifacts. Atomic database replacement avoids a new
Storage upload/orphan protocol. Private job and publication operations must be
unavailable to ordinary clients. Pin all input identities, paths, versions,
content hashes, missing D2 companions, renderer build and profile.

Use a five-second quiet period, at least ten seconds between starts for a
file and one per-file lease. Enforce at most two active leased background jobs
globally, 500 attempts per day globally and 100 per day per project at claim
time. Preserve start timing through a same-ID rename to an unsupported type
and back. Missing/invalid renderer configuration requests a 300-second dispatch
cooldown without claiming or spending a render attempt. Allow five attempts
with backoff. Poll active jobs about once a second
to cancel superseded work; compare the lease and generation before atomic
publication. Relevant input commits must advance that generation. Database
dispatch reuses Vault's
`embed_secret_key` as `apikey`; only the background function uses the separate
Cloudflare transport secret.

Return exact ready pixels, preparing or an explicit failure under caller RLS;
never substitute a previous snapshot. Crops require the overview digest and
use Photon on the stored PNG, reporting stored resolution without native
rerendering. Add no app UI, initial imports or precache work. Update deployment
and disclosure documents for current PNG retention and background Cloudflare
processing. Keep core app/source access usable when preparation is unavailable.

Prove atomic invalidation, D2 dependency changes, burst coalescing, stale/lost
lease publication rejection, revocation and cross-user isolation, budgets,
retry/crash recovery, cancellation, artifact bounds and stored crop alignment.
Distinguish the two-job lease cap from actual provider browser concurrency:
cancelled requests can finish before remote browser cleanup.
Test reads with the renderer unavailable to prove they cannot invoke or
enqueue it. Run the native/browser regressions, database and Edge Function
checks, generated-migration consistency and normal app/bundle checks. Record
actual hosted and supported client observations in the
[scope and verification record](agent-visual-previews.md).

Local evidence: generated migrations `20261116005912`, `20261116010733` and `20261116011558`
applied to the throwaway database; 22 pgTAP files / 1,196 assertions passed and
local database security advisors reported no issues. Frozen MCP: 205 passed,
including 16 stored-preview tests. Bun: 1,749 passed / 13 skipped / two TODOs.
Native-preview/legal browser suites: 12 passed in Chromium and Firefox;
typecheck, lint, bundle budgets and the real CLI source-collector check passed.
The real SQL/processor integration passed 43 assertions with controlled
renderers, including supersession,
deletion leases, quota refusal, private reads and RGBA crop alignment. An
earlier overlapping 38-assertion run also completed one real staged native
render and read its stored PNG back. All processor fixtures rolled back. A separate five-connection verifier
passed 26 contention assertions and restored its temporary fixtures and ledger.
A final declarative sync found no changes. Release `87f8eb1` passed CI and
production deployment. Two authenticated MCP saves produced stored PNGs for
versions/generations 1 and 2 through hosted scheduling, with changed snapshots
and pixels; the first retry succeeded after initial backfill. PNG inspection
used an owner SQL read of the synthetic fixture, not MCP image-tool dispatch.
See the scope for exact evidence and remaining host-specific checks.

## Small things

- A very long note (over about 500 kB of MDX or 1 MB of Markdown) never becomes
  searchable: splitting it into passages (`extractPassages`) uses up a worker's 2 s
  of CPU before anything is kept, and it is tried again every 5 minutes without an
  end, which also keeps the search timer on. Split it in parts over several requests,
  or set it aside after some tries.
- During a large import a small edit is found after one to six minutes, since its
  job waits behind the import's (`docs/architecture.md`, Automatic embeddings).
  Edits could have a lane of their own: a mark in the queued message, which
  `process_file_passages` reads first (`pgmq.read` takes a condition).
- File history and image downloads still use the browser's shared client
  (`loadedClient`), not the one bound to an account (`accountClient`). They only
  read, so no text goes out with them. Use the bound one there too.
- The code of a component that a note imports comes from that file's last saved
  version, up to about a minute and a half behind what someone types in it live.
  Show it sooner only where the text is one that renders.
- With the comments open in a window of 900 px, the tab line of a file that is not
  live has no room left: "+1" for the open files lies over the view switch, and the
  last button is cut off. A live note leaves out Share file and Focus there
  (`live.css`), which the commands have too.
- "What changed" in a live note cannot always say who took words out while the
  note was closed. After 16 changes the server puts them into one document
  (`append_live_note` clears `update_data`), and a Yjs document does not name who
  deleted. The app then asks the versions, but people who wrote within the same ten
  minutes share one. The list says "You or Ana", so a deletion of the person's own,
  made on another device a moment before someone else typed, is still an entry. To
  know it for certain, keep in `private.live_note_updates` which text each change
  took out, as `[client id, clock, length]` (`changed()` in `_shared/liveNotes.ts`
  has it as the transaction's delete set), and return it for each person with
  `writers`. The app then has to keep the ids of the text it last showed. That
  needs a migration.
- Two saves made outside a live note, one after the other, are taken in as one
  change of whoever saved last (`take_in_version`). "What changed" and the live
  text name only that person for both.
- Suggestions in a live note: words a suggestion takes out are struck through in
  the panel only, not in the text, and Rendered has no marker beside a line with a
  suggestion. An agent has no tool to suggest, and `suggestion_authors` cannot
  name an agent, so a person's agent would show as that person.
  In the ordinary review `decide_note_review` still lets an agent of an editor
  accept, on purpose since that review was built; in a live note it refuses.
  The person's name is on a mark's hover only, and in the panel for the keyboard
  and screen readers.
- The bar of a note's suggestions stands above the text, so the first suggestion
  moves the text down by 88 px, and by 50 px for whoever only reads. The ordinary
  review does the same. Room for it could be kept, or the page scrolled by as much.
- A commenter in a note that nobody has written in lately gets the ordinary review
  instead of the live one, and has to choose **Suggest changes** there.
- A comment on a short word (a TODO, a table's "open") whose word was changed can
  be on the same word in another line for whoever opens the note later: they have
  only its stored quote. While the note is open it stays where it was. Have the app
  store the comment's new place once someone's screen has followed it, or ask more
  of the text around a short quote (`anchoring.ts` and its copy for the functions).
- `select * from note_review_decisions` by suggestion id has no index: the app asks
  it once for each suggestion it has no time for, at most 30 at a time, and after
  each Accept and Decline. Measure it on a project with a long history.
- The version history says that an agent made an edit only in a note that was
  edited live, and not which agent: readers cannot select `agent_client_id`, and
  `list_file_authors` names the agent of the current version only.
- "Accepted suggestions" in the version history names who accepted them, not who
  wrote the words. `note_review_decisions` has the suggestions, and the review
  their authors, so a version could name both.
- The version history shows the versions there were when it was opened, and the
  newest ones after a Restore. While people type, versions they make meanwhile are
  not in it until it is opened again. It could say that there are newer ones.
- When the version history is closed while a version is still being restored in a
  live note, and that is then refused, nothing says so.
- "Agent changes" does not know that a change in a live note was undone already:
  opened again, it offers Revert, which answers that the note does not have the
  change any more.
- On a phone the full UTC time in the version history puts what made a version on
  a second line. A shorter time in the list, with the full one inside, would fit.
- "Wide drawings and diagrams" does not widen a project image on a line of its
  own. It needs a mark on those paragraphs from the renderer, not CSS alone.
- A reader inside an embedded document loses their place when a reading
  setting changes: its frame is as tall as its content, so it cannot tell what
  is in the window. The outer note would have to scroll by what the embedded
  frame says its text moved (`holdReadingPlace`, `src/preview/readingPosition.ts`).
- In a chat's panel, Try again after a part of the app failed to download asks
  again only in Firefox. Chromium and WebKit remember the failure until the
  page reloads; the app's own page then does (`src/lib/moduleLoader.ts`), and a
  panel, which is a frame of the chat, does not.
- The phone apps' own Display sheet does not offer full-height drawings or wide
  code blocks, and calls the wide setting "Wide images and diagrams".

- Check double-tapping a word near the bottom of installed Source on iPhone.
  In the WebKit phone test, tapping paragraph 35 near the bottom brought up
  the history toolbar and moved the word before the second tap. The result
  was an empty selection before any remote save, including on `2c60f9fb`.
  Reproduce on hardware and check that a second tap cannot activate a tool.
  The remote-save continuity test selects a word clear of the toolbar.

- Apple delivery follow-up. After system eviction, verify two windows
  with a nested note, a saved draft, a changed account and an incoming
  link. Repeat the Stage Manager resize with a physical keyboard.
  The [browser and restoration checks](apple-delivery.md#persistent-ipad-browsing)
  include a controlled background termination on the simulator.
  Verify real share extensions on a device. The loopback cancellation
  and interrupted-export checks live in `apple/QA/test-exports.sh`.
  Keep build 4's storage origin until a tested in-place upgrade preserves
  unsynced work. See the [remaining release checks](apple-delivery.md#remaining-release-checks).

- Restore upstream React, ReactNativeDependencies and Hermes dSYMs for iOS
  distribution. The December 11 TestFlight upload of 0.2.0 (3) succeeded with
  missing-symbol warnings; verify matching UUIDs and symbol upload so crashes
  inside these dependencies can be symbolicated. See the
  [delivery record](c5-implementation.md#internal-testflight-delivery-december-11).
- Measure hosted supersession/disconnect-to-browser-cleanup timing with
  `enable_request_signal`. Keep the distinction between two database leases
  and actual provider browser overlap explicit.
- Preserve the renderer's `Retry-After` in background failure scheduling and
  review dispatcher pacing against the 10/minute/location and one/isolate
  renderer limits. FIFO backfill and retries progress, but transient 429s can
  consume attempts before the fixed SQL backoff elapses.
- Add an explicit bounded bulk refresh for stored drawing previews after a
  renderer/profile upgrade, if needed. Current artifacts retain their actual
  build tag and remain valid until relevant saved inputs change; deployment
  must not imply they were regenerated with the newest renderer.

- Extend staging to MCP, chat cards and event delivery. Generalize the
  remaining production origin constants, build chat-card assets against the
  staging origin and configure a separate preview sandbox before enabling the
  staging MCP upstream. Browser staging currently uses its separate database
  and the supported inline component frame; see [staging](staging.md).
Found while doing other tasks; each is small or rare. Make one a task when it
matters.

- Show in the files panel which files changed in two places. The project says
  so, and the choice shows once the file is open.
- A file only renamed on one device and only changed on another still asks whose
  version to keep. Both changes could be kept without asking: the text changed
  here, under the name it has there.
- A copy of this device's version that found no room in a full project waits on
  the device. The project says so once each time it is opened, and the files
  panel does not mark the file.
- A key pressed in Rendered in the few milliseconds between the end of a
  conflict choice and the frame showing the version taken is refused, with a
  notice. The frame would have to hold its input until the new version is in.
- In Rendered, Keep theirs and Keep both close a code block, table cell, callout
  text or component field that is being typed in, and say so: the text goes into
  the copy, and the keyboard is not given back. Opening the same place in the
  version taken would let typing go on.
- Text typed in a component, and its title and other fields, goes in the note
  when it is saved or left. Until then the note says it is unsaved, and only
  the browser's own question stands between closing the page and losing it.
  Prose, table cells and code are stored as they are typed. Sending that text
  at a pause too needs an answer for line breaks, which can make it several
  paragraphs under the caret.
- Under Playwright's Android profile, Enter in Source followed at once by Ctrl+S
  can lose the new line (19 of 40 runs): the key seems to reach the text after
  Save has begun. Check it on a phone with a keyboard, and take keys still on
  their way before a save.
- Keep theirs and Keep both now do the same: both keep the other version in
  the file and leave a copy of this device's. Remove one when no supported
  app's tests use it.
- On a computer, a day's combined comparison in a file's version history still
  moves the saves below it as it loads. On a phone it comes after them.
- Investigate multiline composition insertion in Firefox's Source editor.
  Playwright's `keyboard.insertText` can insert the same text twice after
  returning from Rendered: one caret, a composition end followed by an
  `insertCompositionText` input event, and two copies in the durable draft.
  The loading journey uses ordinary key typing and checks the exact source.
  Reproduce with native IME input before assigning the cause to Monaco, the
  application or automation.

- Attribute global preview errors from asynchronous custom code to their
  originating render. Preparation and render failures carry their exact epoch,
  but a timer from a superseded component can throw after a newer tree is
  shown; the global error event currently reports that shown tree's epoch.
  Keep late background errors from revoking a newer healthy projection.

- Investigate intermittent browser checks: the animated image's
  reduced-motion Play/Pause check passed on retry during the sharing release,
  and `typing-errors.spec.ts`'s press of Canvas right after typing JSON that
  is not a drawing failed once under parallel load (it passed 16 runs alone).
  Keep the assertions and use their traces to distinguish readiness races from
  application regressions.
- The chat-card build audit retains its original direct `eval`, `new Function`
  and request checks, now ignoring JavaScript literals and comments. A broader
  audit should first handle the bundled UMD global-detection fallbacks: bare
  `Function('return this')` in `decimal.js-light` and indirect `eval` in
  `format`. Keep host CSP as the runtime boundary and avoid third-party source
  rewrites in an unrelated feature change.
- If sync has reassigned a project's ID and is slow to finish, the still-open
  workbench can briefly report “This project is not on this device.” With a
  file tab open, leaving can show the same error until the new URL opens.
  The delayed recovery tests in `tests/browser/projects.spec.ts` exercise
  this interval. Keep draft protection when updating that view.
- During mixed-version use, an old tab can clear and repeat an identical
  stopped state before a new tab observes it, leaving the optional prior
  explanation until the next new-version retry. A future storage revision
  can add a stop generation; diagnostics must stay separate from sync control.
- Finish making browser-test caret navigation portable on macOS. The fixtures
  now keep native user agents, save shortcuts use `ControlOrMeta`, and the
  shared rendered helper maps line-boundary motion to the native keys.
  Remaining direct Home/End presses outside those journeys can still scroll
  instead of moving the caret. Replace them with explicit caret positions and
  arrow keys, as `tests/browser/rendered-lists-keys.spec.ts` does.
- In `update_and_show`, an old label written before its short-form shape
  (against the taught order) shows in the live view until the saved card
  replaces it.
- Once a person drags a shape, Excalidraw re-wraps an arrow's label to its own
  width (at least 220 px), wider than `draw` wrapped it.
- The label width table in `drawingCompletion.ts` is Excalifont's; text in
  other fonts uses it too, and a few wide characters (Æ, %, @) are wider than
  their class.
- In the ChatGPT panel, a `mailto:` link in a note still goes through the
  frame; the view opens only http and https links.
- A D2 source that crashes the engine outright would be reported to the model
  as "this chat does not let it run D2's engine".
- A host that allows `blob:` workers but not WebAssembly takes the same path
  in the card as one that allows neither, with no test of its own.
- A delete or a format change in a note's Rendered view that leaves italics
  or bold ending in a quote or other punctuation right before a letter writes
  that letter as a numeric reference (`*"*&#116;hese`, `**(two)**&#116;hree`):
  exact, but hard to read in Source, and there is no space to move out of the
  formatting there.
- A delete in a note's Rendered view from plain text into italics that leaves
  them starting with a space writes it as a reference (`*&#32;italic*`), which
  holds it exactly; ` *italic*` would read better.
- In a note's Rendered view, Enter right before a space inside italics or
  bold writes the space as a reference (`*&#32;two*`), which holds it exactly;
  `*two*` would read better, but the editor would then take a document
  without the space.
- In a note's Rendered view, a word typed with a space first over the first
  word of a line leaves spaces at the start of that line in Source, and more
  each time (`  Plan beta`). Markdown drops them, so only Source shows them.
  Take them out with the edit.
- In a note's Rendered view, letters typed where undo left a line without its
  first word run into the word after it (`Planbeta`): the frame remembers the
  space between them (`Dropped`) only until the note comes whole again.
- In a note's Rendered view, a request to view or edit a drawing or diagram
  that the app refuses (made as the note changes, or for a path the note does
  not hold) still reaches the error banner in the check's own words, such as
  "Rejected stale view request; source has changed." (`onError` in
  `src/features/rendered/RenderedEditor.tsx`); the plain "Edit not applied:"
  notice is for edits.
- An edit that would move a multi-line island (a code block, a component) in
  a quoted list, or in a list item indented with a tab, is refused:
  `islandCopy` (`src/features/rendered/fluidProjection.ts`) has no exact copy
  where the container's prefix is not plain spaces. Make it strip quote
  markers exactly, and test that the island's bytes and id are unchanged
  after the move.
- In a quote, Tab on an item after one that opens with a list
  (`> - - b\n> - c`) is refused: the parser ends the inner list after the next
  line's quote mark, so the island it is has another name afterwards.
- After a held line break (Shift+Enter at the end of a line), Home, PageUp
  and the arrow keys with Alt, Ctrl or Meta take the break out, then move from
  the end of the line above.
- A join that puts a block island other than a code fence, a heading or a
  quote (HTML, a table, JSX, math) beside a paragraph in a list item writes a
  blank line between them, which makes the list loose (`followsTightly` in
  `fluidProjection.ts`).
- An island edit (a code block, a table cell, a component's prop) renders
  every island again, though none starts again. Charts get new data arrays,
  so with Recharts' default animation each runs a 400 to 1500 ms animation
  that changes nothing on screen, and a `LabelList` hides its labels
  meanwhile. Reuse an island's element across compiles when its compiled
  props are equal (which needs `__slot` numbers that do not shift when a
  component is inserted before it), or keep a chart's data the same object
  while it is deep-equal (`src/preview/lazyCharts.tsx`).
- Leaves in islands after the caret rewrite `data-source-text`,
  `data-authoring-from` and `data-authoring-to` at every keystroke, and
  controlled inputs in component islands after the caret render again, since
  their source offsets move. The source-draft store reads its regions from
  those attributes (`regionOfElement` in `src/preview/sourceDrafts.ts`): keep
  the regions in a registry in the frame, and give the controls of Counter,
  Callout and custom components a slot selector that ignores offsets, which
  they need only to commit.
- In a note's Rendered view a table cannot be dragged by the words in its cells,
  which take the press for their own text, selected or not. Select it from the text
  beside it with an arrow key, and drag it by the space in a cell, or cut and paste it.
- In a note's Rendered view, a click on the name before a component's field, such
  as `initial`, selects the component in Chromium, and what is typed next goes on a
  line after it. In Firefox the field gets the keyboard, as it should in both.
- In Firefox, a click right above or left of a component in a list item or a quote
  puts the caret in the component, where no text can go, and what is typed next is
  lost. Beside one that is a block of the note it opens a line or selects it
  (`blankClick.ts`).
- In Firefox, a click on the words of a cell or a component that is selected, as the
  first block of a note is when the note opens, puts the caret at the start of those
  words. The browser places none inside something that can be dragged, which a
  selected object can (`draggable`).
- A callout's list of tones that is opened right after typing in the callout's
  title closes again at once in Chromium, as the callout is made anew with the
  title. A second click opens it. A page in a frame may not open the list itself.
- Code, and text in a component, that is changed in the Rendered view of a note
  with Windows line ends gets plain ones, so the note has both kinds. The frame
  compares that text with the source letter by letter (`sourceDrafts.ts`).
- In a note's Rendered view, all the words of a paragraph beside another one in a
  quote, or under a list item's first line, cannot be dragged away: the empty line
  they would leave has no Markdown there. A picture alone in such a paragraph can
  (`drop` in `src/preview/fluidEditor.ts`).
- Something to pull in a component that a note makes, such as a knob, works until
  the component is selected, and a click on it selects it. Then the whole component
  is dragged.
- In a note's Rendered view, the press that sends a number just typed in a
  component's field does not drag the component too, as it is made anew under the
  pointer. Nor does one on an object right under a line break that waits for text
  (Shift+Enter), in Chromium: the line goes, and the object moves up. The next
  press drags it.
- Tab on an item of a quoted list rewrites the marker of quote lines it does not
  change when they are not written as `> `: `> ` alone becomes `>`, and `>- one`
  becomes `> - one`. In a note's Rendered view (`fluidProjection.ts`).
- Enter over the selected first line of a wrapped paragraph in a quote, and Enter,
  Shift+Enter, Enter at the start of a line there, are refused in a note's
  Rendered view.
- A line cut together with the start of the next block (Shift+Down) and pasted at
  the start of a heading or a list item in a note's Rendered view becomes a
  heading or an item.
- An address pasted over part of some formatting in a note's Rendered view links
  the right words but writes more than it must: `_the plan_` becomes
  `*[the plan](…)*`, and over a part of an address there are three links side by
  side. After undoing a pasted link the words are not selected again.
- A paragraph in a quote whose text starts with an encoded line break (`&#10;`)
  gets two spaces after the `#` when it is made a heading.
- What a diagram says of its code stays when the change of the code is undone, and
  in Split it can go at the next pause in typing. It names shapes by their keys in
  the code and not by the words they show. A diagram opened with a mistake in its
  code says that the last valid canvas is kept, also when there was none.
- A save that waits in one project is sent only at the regular refresh, within a
  minute, once another project is open.
- Text pasted into a note's Rendered view that is code, but does not say so, such
  as a YAML list from a Copy button, comes in as text or a list. Offer it as a
  code block. A link's address given on a line of its own (`[name]: https://…`)
  is dropped when no link in the paste names it.
- An agent's `move_file` (`supabase/functions/mcp-server/tools/projects.ts`), and
  a `move` in `save_files`, leave links in other notes, and in the moved note, as
  they are, and do not say which. A move in the app writes them again
  (`src/features/workspace/moveRefs.ts`).
- A link by its path from the project's root (`[x](docs/plan.md)` in
  `notes/a.md`), copied from one note and pasted into a note in another folder,
  is written as a path from the first note's folder, where there is no such file.
  `relinked` in `src/features/rendered/paste.ts` does not know the project's
  files, so it cannot tell such a link as a click does (`openedFile` in
  `src/features/workspace/noteLinks.ts`).
- A note that starts with a byte order mark and has a picture cannot move: the
  move planner reads the picture's place one letter off and refuses. Links,
  which had the same fault, take the mark into account (`offsetNode` in
  `src/features/workspace/moveRefs.ts`).
- The Source editor can log "Token length and text length do not match!" when a
  line is emptied, typed in and joined to the one above before it is coloured
  again. It is Monaco's: `ContiguousTokensEditing.insert` leaves such a line
  marked as empty. The text and its colours are right. Report it there.
- In a note's Rendered view, a link with inline code or a line break in its
  words cannot be edited there, only opened: the editor holds it in parts. Two
  links side by side that go to the same place are edited as one.
- A link in a table or a component opens on a click and cannot be edited there.
  Offer Open link and Edit link on it too, with a source edit of its own.
- Open link in a note's Rendered view needs a click or a tap: Command+K opens
  Edit link for the link at the caret, but no key opens the link. Give it one, and
  have a screen reader say that the actions appeared. Until then a press by
  assistive technology opens the link at once.
- In a table's cell and a component's text, an address pasted over words takes
  their place, and Command+K opens the app's commands. In the rest of a note
  they link the words.
- In a note's Rendered view, a link that names its address elsewhere in the note
  (`[words][name]`) opens on a click, and neither it nor its words can be edited
  there: the editor holds it as an object.
- On an iPhone, Open link on a heading of an embedded document does not move the
  page: Safari does not scroll a page from inside a frame. Tell the outer page
  where the heading is.
- In a note's Rendered view, bold beside italics that end in punctuation, with
  no space between (`**a?***b*`), refuses some edits at the place they touch.
- An inserted image's box gets its size a frame after the note first shows it,
  so what is below moves twice. Hand the size over with the edit
  (`chooseImages` in `WorkspaceSession.tsx`).
- An embedded document's header gets its Open separately and Save document
  buttons only at the first expansion, which reflows the header row
  (`src/preview/DocumentEmbed.tsx`).
- In an embedded document's editor, "Edit not applied" and "Loading
  components" still show in the flow, since its root is `display: contents`,
  so they move the layout. Pass them to the embed host (`DocumentEmbedState`
  in `src/features/rendered/documentEmbeds.ts`), so the parent frame's
  `DocumentEmbed` shows them over its own box.
- The sandbox domain's frame is hidden until it says ready, and meanwhile its
  box shows the page's background, then the panel colour: a small change of
  shade the first time a note opens there. Give the frame's box the panel
  colour while it loads, without changing the comment rail's background
  (`RenderedEditor.tsx`).
- Each `render-ack` still carries the note's authoring boundaries and block
  boundaries, about 23 KB a keystroke in a 60 KB note. Send them as changes
  if acks ever become a measurable cost.
- Make `scopeKey` required in `fluidRenderSchema`
  (`src/features/rendered/protocol.ts`): `RenderedEditor` always sends it, and
  the chat card's `cardEditor.ts`, which hands `FluidEditor` a render
  directly, would pass the projection's too.
- Build the preview frame with the React Compiler preset the app and the
  harness use (`buildFrame` in `vite-plugins/preview-frame.ts` uses only
  `react()`), so the frame's own components are memoized too. Check the
  bundle size, and components that read refs during render.
- Decide whether `compileForPreview`'s authoring markers are still needed:
  nothing in the app calls it, and only tests (`blocks.test.ts`,
  `instrumentation.test.ts`, `documentBlocks.integration.test.tsx`) compile
  with authoring on. Check whether the frame's `SourceBlock` handling
  (`src/preview/authoring.tsx`, `preview-entry.tsx`) can still be reached,
  and remove the path and its tests if not.
- The React Compiler skips `WorkspaceSession`, `WorkspaceWorkbench` and
  `RenderedEditor` silently ("Handle Import expressions", "Support
  ThrowStatement inside of try/catch", "Handle TryStatement with a
  finalizer"). Move their dynamic imports and try/finally bodies into
  module-level helpers, then check what they read during render from mutable
  state outside React (`documentEmbeds`, `store.snapshot()`, refs), which the
  compiler would memoize and leave stale. Done when the compiler compiles each
  and the workbench browser specs pass.
- Typing in Source or Split in an MDX note whose text has a brace or an
  import line still compiles its component environment at every change, and
  inspects and compiles each imported module again; typing in Rendered waits
  for a 500 ms pause. Have the projection return its code inspection (ESM,
  expressions that are not literals, imports), classified exactly as
  `inspectComponentModule` does, so `useComponentEnvironment` can skip a
  compile that would give the same environment, and cache module inspection
  and compiles by path and text (`componentModules.ts`). Keep the custom-code
  check exact.
- `WorkspaceSession` still parses a note with image syntax at every keystroke
  for its own image loading, while `RenderedEditor` keeps the note's image
  keys by runtimeKey. Share one parse, such as the rendered view reporting the
  key set, keeping the parser's allow-list and the modules' ESM scan.
- Every open tab's `WorkspaceSession` renders again on every workbench render
  (saves, sync, list refreshes, panel toggles). Wrap it in `memo` with stable
  per-tab props: the server copy by id and version, `onDuplicate` and
  `onResolveConflict` per path, `embeddedViews` grouped by path, and
  navigation.
- In the app, `RenderedEditor` makes a second React commit of its own at each
  keystroke (the harness makes one). Find the state it sets in a separate
  task, such as the frame's height, and fold it into the edit's commit.
- Typing in a note with comment threads costs about four React commits a
  keystroke: `useNoteComments`' deferred placement renders the session, and
  `RenderedEditor` with it, once more after each one. Place the threads in a
  child that the deferral renders alone, or keep the comments prop the same
  while the marks are.
- Keys typed in Rendered while an edit is being checked wait in the frame, as
  one edit, until the app answers, so a forced reload or a crash loses them
  (leaving a note with unsaved changes asks first). Flush them on `pagehide`,
  or find another way to get them into the draft sooner.
- In Split, typing in Source while rendered keys still wait in the frame
  refuses those keys ("Edit not applied"), and a rendered patch that lands
  after the click moves Monaco's selection, so the Source keys can land in the
  other paragraph. Rebase waiting rendered edits over a Source change, and
  leave a focused Source editor's selection alone (`applyExternalPatches` in
  `src/features/source/MonacoSourceEditor.tsx`).
- A Split-view click 2 px inside the source pane's right edge once raised an
  uncaught "Matching panels not found" (`SplitPanes`, next to the resize
  handle), and it did not happen again. Check the handle's hit area.
- `ShareFileDialog` and `AgentChangesView` list the project again on every
  store change, so edits still on their way when one opens make one list
  each. They could ignore `drafts` changes.
- A note whose component files pass the app's 2 MiB in all is sent only the
  ones read before the limit (`componentSources` in
  `supabase/functions/mcp-server/tools/componentSources.ts`); where those fit
  in the chat card, its preview says the next file is missing, not that the
  files pass 2 MiB.
- On a phone's files screen the row above the project scrolls sideways, but the cut
  edge does not say so: "Back to document" ends outside a screen of 390 px.
- Undo can take two presses for one word in a component's text. When the answer to a
  change made just before, in a code block or another field, comes between two
  letters, the browser starts a new step there. Nothing is lost, and the steps stay
  in order. To see it, hold that answer back in a test (`holdNote`) and let it go
  in the middle of a word. The browser's step should stay open then.
- On a Mac with an Apple chip, Chromium can crash in the browser tests ("Page
  crashed", Playwright's build 1243, on an M2 and an M4). The crash reports are all
  alike: a worker that has just started stops at an illegal instruction which is a
  valid one, in code the browser made itself. That looks like the browser's own
  fault. It was seen while diagrams were compared or drawn in a note, with an image,
  and as a note's Source opened. The same tests pass when they run again. Look again
  with the next Playwright.
- Three browser tests fail now and then, for reasons of their own. In
  `tests/browser/document-embeds.spec.ts`, "renaming an expanded child" can end
  with `renamed.md.md`: the name is filled in while the dialog still adds the
  extension. In `tests/mobile/source.spec.ts`, "native actions respect the
  visible file" can ask what is open just before an opened dialog has closed the
  file switcher and the native source editor (about 1 run in 50). In
  `tests/browser/rendered-undo.spec.ts`, "undo and redo show the place they
  changed" can find the page scrolled away again right after Undo brought the
  place into view (about 1 run in 50). That one may be the app's.
- `escape-string-regexp` 4.0.0 is a devDependency only to keep the install layout
  that ESLint left. Without it Bun installs one shared copy of version 5 for
  `mdast-util-find-and-replace` and `mdast-util-frontmatter` in place of two, the
  bundle carries that function once instead of twice, and the chat card has to
  be built again as a new version. Remove the line with the next chat card build.
- Oxlint runs only the rules ESLint had. For the two plugins in use, its
  `correctness` category would add 36 findings: 28 `no-control-regex`, 5
  `react/jsx-key`, and one each of `no-useless-escape`, `react/no-children-prop`
  and `no-unsafe-optional-chaining`. Four type-aware rules, which need
  `oxlint-tsgolint`, would add 55: `no-misused-promises` 29, `no-floating-promises`
  11 (10 of them in tests), `switch-exhaustiveness-check` 9 and `only-throw-error`
  6. Decide which to turn on. The Expo app in `mobile/` keeps ESLint and
  TypeScript 6.
- `third-party-notices.txt` lists the same entries in an order that can differ
  between two builds of one commit, and `sw.js` changes with it, so a build can
  ask browsers to update when nothing changed. Sort the entries that Vite's
  `build.license` writes.
- `bun run test` leaves `supabase/functions/mcp-server/tools/previewManifest.ts`
  modified, because a test runs a build that rewrites it, until the next
  `bun run build` puts it back. CI checks the file before the tests, so it only
  shows locally. Keep test builds from writing into the repository.

## Earlier work

- Undo in a live note keeps a place inside text restored by another editor,
  and two people undoing the same deletion restore the letters once.
  `liveStore.test.ts` covers overlapping deletions, private drafts, intentional
  repetition and the random edits with seeds 812236864 and 915364208.

- After a file or folder is renamed or moved in the app, each link in a note
  opens the file it opened before, written again only where it would not. The
  move, the delete dialog and a click read a link in one way: from the note's
  folder, or from the project's root when nothing is there. Links with `./` and
  `../` no longer stop a move. `moveLinks.test.ts` covers this, also in random
  projects, and `moves.spec.ts` in Chromium and Firefox.

- In a note's Rendered view, a click on a link puts the caret in its words and
  offers Open link and Edit link, which changes where it goes and leaves the
  rest of its Markdown as written. Command-click or Ctrl-click opens it at once,
  as does a click by someone who can only read the note. Command+K or Ctrl+K, and
  a web address pasted over words, make a link of the words selected, and Edit
  link can take a link off.
  `rendered-links.spec.ts` covers it in Chromium, Firefox and on a phone.

- What is pasted in Rendered comes in as headings, lists, tasks, tables, code
  and links, from Markdown, web pages, Google Docs, Word, spreadsheets and code
  editors, and a component's tag as the component. With Shift, only the text
  does. It is one step to undo, the page scrolls to its end, and it goes in also
  when the note changes meanwhile. Drawings, tables, components and code can be
  copied, cut and pasted, in one note or another, and other apps get them as
  tables, code, links and pictures. Text written above a note's first block or
  below its last leaves no blank lines and keeps the last line break.
  `rendered-paste.spec.ts` and `rendered-copy.spec.ts` cover the journeys, with
  what those apps put on the clipboard in `clipboards.ts`; `pasteMarkdown.test.ts`
  and `copyMarkdown.test.ts` cover the source.

- What is typed or pasted in Rendered is in the source as it is, without
  backslashes, where Markdown reads it as text. Fewer edits are refused: bold,
  italics, strikethrough and Heading go over a line break, formatting goes over
  an image in a line, Code goes on a web address and on wrapped text, an emoji
  goes beside bold text that ends in "!", and the empty line under a table takes
  a heading or a list. Shift+Enter and formatting keep a list's indentation and a
  quote's markers on the next line. What is written at a note's end leaves no
  blank line and keeps the last line break. The first click into a note places the
  caret also when the browser is late to report it; the caret went back to the top.
  `fluidProjection.test.ts` covers the edits in md and mdx,
  `rendered-editing.spec.ts` the typing and the click.

- Rendered takes Enter at either end of a line the source wraps, and over text
  beside one, and a space at the end of a line that already ended in one. A
  quote or list written again keeps the lines of its other text as they are:
  Enter in a wrapped quote with bold text was refused, and each letter typed at
  the end of bold text in a wrapped list item indented its next line further.
  Undo and redo pressed faster than a long note is checked each take a step.
  Text pasted into a table cell goes in as one line. The pane Split adds shows
  the text the other one is at, and a note's pictures stay while its source does
  not parse for a moment. `fluidLists.test.ts` covers the edits in md and mdx;
  the rendered editing, undo, place and smoothness browser tests and
  `images.spec.ts` cover the rest.

- Save in Rendered stores the code, component text, titles, strings and numbers
  still being typed, and typing goes on in the same place. Code goes in the note
  at each pause. Undo selects the drawing or table it brings back, and leaves the
  caret where it is when nothing is left to undo. Words selected with a drag that
  ends outside their cell or code stay selected, and in Firefox code or a field
  clicked first takes what is typed. `rendered-save-typed.spec.ts`,
  `rendered-every-key.spec.ts`, `rendered-undo.spec.ts` and
  `sourceDrafts.test.ts` cover it.

- Undo and redo in a component's fields and code change nothing elsewhere in the
  note, and work with the keyboard on a button or shown code. They take back
  Tab, a line break and a paste there. A second Save while the first is on its
  way counts, in drawings and diagrams too, and so does one right after Enter
  makes a code block. A word composed in a title is stored once. The keyboard
  stays on the next control when a component is made anew, and in a field whose
  text someone else changes. "Load the saved version" asks about text still being
  typed. `rendered-fields.spec.ts` covers it, with a second Save in
  `drawing-editing.spec.ts` and `diagram-editing.spec.ts`.

- A note opens in Rendered when a list or a quote wraps inline code onto another
  line, or a quote's wrapped line starts with an escaped ">". Before, it showed
  only an error. The reader finds where each wrapped line's text starts from what
  the parser read (`decodedBoundaries.ts`). `fluidProjection.test.ts` and
  `rendered-editing.spec.ts` cover it.

- Drawings, diagrams and images shared on their own open whole, and can be
  zoomed and moved around. Open tabs share the appearance and reading settings.
  Try again loads a part of the app that did not download, with its styles, and
  a part that stays missing stops no other. The browser asks before a half-typed
  comment or message to the assistant is lost with the page. What a person does
  to a project stands when a list from before it arrives late, and someone
  invited to a project again has the copy on their device back. Deleting an
  account clears every setting its device kept. `file-sharing-display.spec.ts`,
  `settings.spec.ts`, `library.test.ts` and `account-deletion.spec.ts` cover
  them.

- Open files follow moves and deletes made by other people, agents and other
  devices. A moved file's tab goes to the new path with its view and unsaved
  edits; a deleted file's tab closes, or stays as a file not saved yet when it
  has unsaved edits. A note with suggestions the project does not have yet stays
  put until they are settled. Edits kept on the device while a newer version was
  saved say so when the file opens again, and Save asks first. An embedded
  document's unsaved edits have the explorer's unsaved mark without a tab, and a
  renamed note keeps its view. `tests/browser/followed-files.spec.ts` covers the
  journeys; unit tests cover the stored drafts, the tabs and the follow plan.

- Writing in Rendered loses fewer keys: an empty line stays open under its
  block when a newer version of the note arrives, names and addresses keep their
  underscores, a table cell keeps the keyboard after a space or formatting and
  takes undo, a callout's text can end in a line break, code blocks open at the
  first key and can be left with the keyboard, a selected drawing, table or
  component can be deleted, and paste and dictation go after it.
  `rendered-every-key.spec.ts` covers them in Chromium and Firefox.

- Notes have two more reading settings: full-height drawings and diagrams, and
  wide code blocks. A shared file opens with the settings its owner chose, which
  Share file shows and changes, and anyone reading it can change them for their
  own device from Display. Drawings in notes are the same size on every screen;
  they were twice as large on high-density ones. See
  [file sharing](file-sharing.md).

- Sign out signs out this device only, and Settings > Account signs out the
  others. A page that stays open looks for a new version about once an hour, and
  the first press of Update ready now reloads into it also in the visit that
  installed the app. `auth.spec.ts`, `settings.spec.ts` and `offline.spec.ts`
  cover them.

- Agents are told when an MDX note they saved will not render: `write_file`,
  `save_files`, `append_to_note`, `create_and_show` and `update_and_show` name
  the note, the place and how to write a literal `<` or `{`. The save is kept as
  it was sent. `noteSyntax.test.ts` and each tool's own tests cover it.

- Project categories can be inside each other, up to five levels. A category's
  page shows the categories in it and links back up, and New category, Move
  category, archive and restore work on whole groups. Apps from before this
  keep working with a flat list, and agents have `move_project_category`. See
  [project categories](project-categories.md).

- Library status and catalog refreshes no longer report unchanged workspace
  files. Open projects observe their durable saved copies, server versions,
  draft and conflict markers, folders and image readiness. A second browser
  tab's already-synced changes are still discovered. Ready images continue
  to publish while other downloads wait. Ordinary background preparation
  stays in the sync indicator instead of inserting a temporary sidebar
  banner. Initial preparation and failures keep their notices. Unit checks
  cover those subscriptions; `save-continuity.spec.ts` checks retained sidebar,
  tab and preview elements and sidebar position across local and incoming saves.

- The files navigation owns the keyboard-operable explorer separator through
  `aria-owns`. The pane library requires that separator to remain a direct DOM
  child of the group. The browser accessibility snapshot includes it in the
  navigation. Axe's DOM-based `region` rule still flags that sibling when
  scanning the full page.

- Browser checks now verify the project menu and restored file route after
  switching projects. The early-edit Format and Notion actions run against a
  controlled clock, and Source-check sampling starts on the returning tab’s
  activation. See `side-panels.spec.ts` and `workbench-typing.spec.ts`.
- Rendered image insertion and replacement require the same approved projection
  that opened the chooser. A component rebuild or revoked approval preserves
  the note and rolls back the chooser's staged files. Choosing a project image
  that changes at the selected path requires selecting its new version.
- Private notes bind original-image reads to the immutable asset shown inline.
  Replacing an image at the same path during inspection discards the old reply.

- Rendered table cells report pending changes immediately and save local drafts
  during typing pauses. Switching cells while an edit is being applied preserves
  the next cell's text and caret. Closing a parent waits for embedded edits and
  keeps the child drafts. Confirming Discard after fast typing removes only the
  closing file's draft. Browser regressions cover editing, reload and close in
  Chromium and Firefox, with table draft recovery on phone Chromium and WebKit.

- Explorer files can be dragged onto a folder or Project root through the
  checked atomic move operation, with reference updates and open tabs
  following their files. New files and folders use the selected folder or
  selected file's parent, including current-tab reselection and phone dialogs.
  Clean note, drawing and diagram sessions no longer recreate moved paths.
  Directory lists retain the parents of empty nested folders, so refreshing
  keeps those parents expanded, selected and valid as creation/move targets.
  Chromium and Firefox cover move/reload/move-back, collisions, unsaved edits,
  read-only access and all creation kinds.
- An extra source newline beside a drawing or another protected block
  becomes a visible editable blank paragraph. Rendered typing, Enter,
  Backspace, shared Undo/Redo and Save/reload preserve its source and drawing
  identity. Focused source-mapping units and Chromium/Firefox regressions
  cover single/multiline JSX, selection, compact gaps and existing editing.

- Selecting rendered code preserves the native selection and reading
  position, including drag, double-click and keyboard copying after a prose
  selection. Code stays selectable in editable chat cards, and only
  **Edit code** opens the code editor, without accidental edits or saves.
  (Later: a letter typed or text pasted on the shown code opens it too.)
- Code blocks offer Copy code in rendered Markdown/MDX notes, read-only
  views, chat cards and isolated component previews. Copy preserves original
  whitespace and highlighting annotations, or the current code-editor draft,
  without changing or saving the note. Clipboard refusal offers a retry and
  manual selection; frame requests retain activation and isolation checks.
- Code fences share highlighting for 72 common programming, shell, markup
  and configuration languages in notes and chat cards, with case-insensitive
  aliases such as `cpp`/`c++`, `c#`, `rs`, `py` and `yml`. Embedded languages
  are registered together before caching; a bounded two-second per-line
  tokenization budget allows cold C++ and MDX grammars to finish. Language
  labels and exact source stay unchanged, and highlighting remains lazy and
  self-contained for isolated frames and offline use.
- Rendered Enter preserves ordered-list `.` and `)` delimiters, including
  non-1 starts, nested and loose lists. Enter, Backspace and Undo/Redo keep
  precise Markdown/MDX source; unit and Chromium/Firefox regressions pass.
- Stopped sync retains bounded known-safe validation explanations across
  browser reloads, with legacy record and account isolation coverage.
  Retry progress covers queued work, disables duplicate manual retries and
  returns to Synced without refresh. Older request results cannot restore a
  stale error after recovery; saved files and newer drafts remain intact.
- In Rendered, a click on blank space or below the note's content opens a line
  to write on, and the note changes only once text is typed. Enter always gives
  a line, also under a heading, in a quote, beside empty lines and at the end of
  a line the source wraps. Empty table cells take text, punctuation at the end of bold text
  is written, and keys pressed while a code block is made go in it. The comment
  buttons sit beside the text and skip empty headings. Unit and
  Chromium/Firefox regressions pass.
- The rendered view edits lists in many more shapes with the standard keys
  (Enter, Tab, Shift+Tab, Backspace, Delete, Shift+Enter), keeps numbered
  lists counting, keeps each island's state across edits, answers each
  keystroke with a small ack, and no longer moves or flashes the note while
  typing or when its fonts, palette or a notice arrive. Every edit stays
  exact; unit and Chromium/Firefox regressions pass.
- T1: find out whether MCP Apps hosts allow runtime-compiled components (#2)
- T2: ship license notices for bundled third-party code (#3)
- T3: extract searchable passages from notes and diagrams (#4)
- T4: sign-in and OAuth consent pages (by the maintainer)
- T5: fail pull requests whose migrations are out of date (#5)
- T6: test the MCP server's tools and check Edge Functions in CI (#6)
- T7: restore the drawing tests with a synthetic Obsidian drawing (#7)
- T8: tell open projects about remote changes over Realtime Broadcast (#8)
- T9: run the drawing fidelity checks on the synthetic Obsidian drawing (#9)
- T10: Enter right after arrow keys splits at the old caret position in Chromium (#10)
- T11: rendered notes use components from project files, and follow their changes (#11)
- T12: the app restarts offline (#12)
- T13: projects exported from the prototype import into elaborat.ing (#13)
- T14: Ctrl+S saves the file whose editor has focus (#14)
- T15: the first visit downloads less for offline use (#15)
- T16: returning to the rendered view keeps its place and does not take focus (#16)
- T17: a touch scroll over a rendered note does not focus the editor, and a tap does (#17)
- T18: Undo in the Source view reverts an edit made in the Rendered view (#18)
- T19: renaming a node on a diagram's canvas updates its code (#19)
- T20: a reloaded project never drops a remembered tab (by the maintainer)
- T21: "Unsaved changes" goes away when the text is back to the saved copy (#20)
- T22: rename and move a folder (#22)
- T23: accept an invitation, and leave a shared project (#23)
- T24: delete a file or a folder (#24)
- T25: archive, unarchive and permanently delete a project (#25)
- T26: closing the last tab keeps the project page mounted (#26)
- T27: the file store refuses to delete a file with unsaved edits (#27)
- T28: viewers and archived projects open read-only (#28)
- T29: sign in with a one-time code, GitHub or Google (#29)
- T30: see who a project is shared with, and change or remove their access (#30)
- T31: a sync conflict shows what differs before you choose (#31)
- T32: a stale message from the rendered frame never shows as a render error (branch claude/t32-stale-frame)
- T33: a new file asks for its name, and an unsaved new note can be renamed (#32)
- T36: show_file keeps a note's component files under the size cap (by the maintainer)
- T37: stop loading deferred drawings once the host stops answering (by the maintainer)
- T42: the card's messages to the model don't replace each other (by the maintainer)

After T33 the work was tracked elsewhere until the queue came back here in
October 2026; `git log` describes each change by its outcome.
