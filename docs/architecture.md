# Architecture

Target architecture for elaborat.ing. Sections marked **Decision** are settled.
Sections marked **Open** are still being decided; don't build past them without
recording a decision here. Platform facts behind these choices, with sources,
are in [platform notes](platform-notes.md).

## Shape

**Apple host decision.** The [Swift application](apple-delivery.md) under
`apple/` is the iPhone and iPad replacement in development. UIKit owns
navigation, search, sheets and device-edge controls. One persistent
`WKWebView` keeps the trusted workbench alive between native destinations.
The web editor retains ownership of text, drawing, revision and sync state.
The Swift app reads legacy SQLite drafts only during recovery and requests
a durable write through the existing revision-checked source adapter.
A native folder retains the pages it displayed while the file inventory
version is unchanged. Every command still requires the latest scope.
The `nativeEditorLayout` capability lets the tablet use native navigation
without also presenting a desktop file explorer. The project browser offers
file operations only when the shared inventory advertises `canManage`.
Rename and move use the same planner as the explorer. A delete preview
keeps its revision and affected paths in the workbench. The phone receives
counts and a single-use confirmation ID. A new inventory or a changed
plan requires another review. A local import copies UTF-8 text from the
system Files picker and requests a new file with no previous revision.

The Swift host keeps a search result's return destination in UIKit.
The corresponding router history index and query stay inside WebKit.
A completed Back restores that entry. A cancelled gesture leaves the
editor and history untouched. The appearance sheet applies changes through
the existing appearance provider so it shares persistence and palettes.

Each Apple scene can restore its last committed project path on the same
workspace origin. A new incoming link takes precedence. Sign-in responses,
shared invitations, query strings, fragments and unsaved contents have no
place in the restoration activity. The workspace origin still owns WebKit
storage, authentication and recovery. Public content links use the desktop
host. Opening one in the app maps only its content path back to the installed
origin. Changing either host requires separate upgrade and link checks.

On a web content process exit, a clean editor may reopen automatically
once in a minute. Wait for foreground if the scene is in the background.
Preserve recovery choices for unfinished work. A request to leave with
a draft must receive a matching local persistence acknowledgement before
popping. Downloaded shares use per-operation folders under a per-launch
directory. All windows share that launch identity. Sweep only abandoned
exports and leave unrelated temporary files alone.

**iPad navigation.** Keep one Projects and folder hierarchy per scene.
In a regular window at least 820 points wide with standard text sizes,
put that hierarchy in the primary column. The detail starts with an empty
selection. A file replaces the selection, a link adds a visit and Back
returns to the previous visit or clears the selection. Focus and drawing
temporarily hide the primary column. Narrow windows and accessibility
text use one stack. Move the same browsing controllers on resize so each
query and scroll position has one owner. Keep the live editor in its
navigation controller throughout. A resize must never issue a route
change, resolve a draft or open a second copy of a document.

A native Insert tap asks the editor for the current block boundary before
dismissing the keyboard. The isolated preview can report a position for a
pending request. Only the trusted top document can offer choices to Swift.
It builds them from the current projection and project files and validates
the selected indices against the same document before applying the existing
edit. Clients without this capability keep the editor's own picker.

Retain the previous scene configuration and delegate name. An upgrade can
restore a scene without asking the application delegate for a new one.
The scrollable document lives inside a WebKit element, so UIKit cannot
infer its offset from the outer scroll view. A UIKit material protects
status symbols when scrolling hides the navigation bar. Earlier systems
also use it under the transparent navigation bar. Full screen and canvas
remove the material entirely. The workbench sends scroll direction changes
and UIKit animates the navigation bar.

The canvas fills the window even while a drawing menu is open. Menus
reserve the workbench’s measured top inset for their scrollable list.
A modal temporarily clears available commands. UIKit keeps the current
surface until the editor reports a new one, so withdrawing commands
cannot bring the document header back over the canvas.

**Installed clients.** The [React Native iPhone app](../mobile/README.md) hosts the same deployed
workbench as the web app. The native library, file finder, source input and
comment sheet use versioned operations exposed by the trusted top document.
The workbench owns authentication, access checks, document history, sync
and offline saves. Native source input keeps a small SQLite recovery record
until the workbench confirms the draft. Both surfaces use the same rich
editor, drawing engine and Google Docs exporter. The [parity plan](mobile-parity.md)
describes the release gate and which workflows require a signed-device test.

The [iPhone decision](mobile-parity.md#why-the-iphone-app-shares-the-workbench)
explains how native input and shared document operations work together.
The [Mac proposal](macos-plan.md) applies that principle to SwiftUI windows
and a shared editor pane. It is an option for future work.

**Android history.** React Native WebView 14.0.1 emits its load-start
notification from `doUpdateVisitedHistory`, including a file switch within
the same page. While a preview frame loads, WebView progress can drop below
100 percent. Treating that as a document load stranded the next incoming
link waiting for a load completion. The [Android patch](../mobile/patches/react-native-webview@14.0.1.patch)
keeps those history reports and derives their loading flag from
[main frame callbacks](https://developer.android.com/reference/android/webkit/WebViewClient#onPageStarted(android.webkit.WebView,%20java.lang.String,%20android.graphics.Bitmap)).
An incoming link can also add a router entry while the Android WebView
still reports that it cannot go back. In that case the app follows one
history entry when the bridge has seen the previous path and the current
page still matches. Recheck the [running app and cold launch](../mobile/README.md#android-system-back)
before removing the patch on an upgrade.

**Native navigation and source in the Expo client.**
The iPhone shell uses UIKit's `UINavigationController` for Projects, project
files, folders and the open document, through a local Expo view module. UIKit owns the bar,
push/pop animation and interactive back gesture. The adapter retains the
existing React children and WebView when the workspace is behind the library.
This is deliberate: a conventional navigation stack that unmounts its WebView
on pop would discard its live bridge, pending edits and document view state.
The workbench remains attached to the window while hidden, as required by
the native edit acknowledgement flow. Dirty or busy editors disable the
interactive pop; explicit navigation still runs the shared departure guards.
The iOS adapter disables WebKit back/forward gestures and retains UIKit's own
gesture delegates. Document Back returns to project contents, followed by
Projects. Rendered/Source changes stay inside that document destination.
Project files use a paged native table fed by the existing workbench inventory;
the adapter transports names and routes, never a second document store.
The first page for the current folder and filter travels with each new
workbench scope. This keeps Back independent of a second message to a
WebView that UIKit is moving offscreen. The native creation menu uses the
same validation, writable-project checks and save path as the web explorer.
Projects and project files use `UISearchController` to search in place, with
the integrated magnifier on iOS 26 and later. Root actions and category filters
use `UIMenu`. Device-edge buttons are UIKit siblings of the retained WebView,
independent of its reading width or scrolling containers. Canvas uses these
floating buttons with system bars hidden; its drawing tools remain shared
editor UI. New capability flags retain the older shell's shared controls.
Native Projects retains its account-scoped view identity, query, category and
loaded pages across workbench visits. Presentation identity is separate from
the command capability: departed scopes are inactive, returning Projects receives
a fresh scope, and account changes discard the retained presentation.
Native chrome is capability-detected, so older shells retain the web controls.
The iOS WebView keeps its injected startup scripts stable. Changes to bar
geometry and accessibility preferences travel over its live bridge so a
transition does not reinstall the native message handler.
On Swift, the file key and the navigation transition can finish in either
order. Draft recovery checks the visible editor on both source changes and
`UINavigationControllerDelegate.didShow`. A queued route must settle first.
Only the [disposable upgrade test](../apple/README.md#interrupted-source-edits-on-upgrade)
reads the WebKit guest database directly, after terminating the fixture.
It needs the random identifier to seed a matching legacy journal without
adding an identifier export or a test-only identity to the shipping app.
The December 11–12 corrections are subject to the installed acceptance checks in
[the native correction record](c5-native-corrections.md).
Touch source uses a lazy CodeMirror view of the same source buffer, history
and revision-checked saves. Editable source accepts input directly; focusing
the text opens the keyboard and Hide keyboard dismisses it without saving.
Desktop keeps Monaco. The source view preserves the reading position
across incoming edits and rendered/source switches. Native menu commands are
scoped to the current file and yield while a dialog or the file manager owns
input. See the [validation record](../mobile/README.md#validation-record) for
simulator evidence and the remaining physical-device checks.
[UIKit navigation](https://developer.apple.com/documentation/uikit/uinavigationcontroller) ·
[Expo native views](https://docs.expo.dev/modules/native-view-tutorial/) ·
[CodeMirror editing and read-only facets](https://codemirror.net/docs/ref/)

**C5 presentation (December 10, 2026 decision).** Rendered/Source and Focus
are states of the same open file, with one source buffer and history. Following
an internal document link records a return destination; changing its view does
not. Normal documents scroll under translucent top controls. Reading scroll
collapses only those controls. Explicit fullscreen hides all application
controls except the same-position exit button and asks the native shell to
hide system bars. Canvas is full bleed normally, with its name in File actions;
canvas Focus also retains only the exit button. Neither mode disables system
navigation. The OS decides when its home indicator and transient bars appear.

Geometry comes from the current native window, its per-edge safe areas and
reserved regions, including Android separating folds. Canvas viewport state
survives resize and Focus; Fit is a separate explicit action. The expanded
sidebar and compact Files destination retain separate visibility, so folding
does not cover the open document. Compact document content clears native bars
on either side while the canvas background fills the window. During a partial
fold, the usable pane selects compact/expanded presentation even when the
overall window size is unchanged; overlapping fold and bar clearances are not
added twice. Older shells keep
the shared web controls. Editable links offer explicit Open/Edit actions;
destination changes preserve the label's Markdown and use the shared undo
history. The native comment composer runs on both iOS and Android; older shells
keep the web composer. Dismissal retains text and caret, and an uncertain post
retains its submission ID when reopened. Conflict resolution retains the alternative and any unsaved draft
before completing its atomic write. See [C5 implementation and acceptance](c5-implementation.md)
for the evidence and outstanding native acceptance checks.

Search updates its controlled input synchronously and retains that value until
the matching URL replacement completes. A previous navigation completion cannot
replace newer keystrokes. The URL still owns restored queries, so returning from
a result or reopening the page restores the same search. This follows React's
[controlled input contract](https://react.dev/reference/react-dom/components/input).

Shared dialog zoom and transition effects opt out when
[Reduce Motion](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)
is enabled. The dialog's focus and dismissal behavior stays the same.
The native shell also reports iOS Reduce Transparency to the shared document
edge. iOS 18.6 can report this preference through UIKit while its WebView CSS
media query remains false. The origin-bound bridge supplements the CSS query,
updates when the system setting changes and leaves older shells on their CSS
fallback. Fullscreen still removes the edge entirely.

The iOS WebView also receives the shell's adaptive native background. UIKit's
scroll-edge material samples that native scroll-view surface, independently
of the document's CSS palette. Leaving it transparent produced a pale header
over a correctly dark document. The standard material and native controls stay
in place; Dark, Light and System mode changes update their backing surface.

The iOS document title and save status form one accessible heading, without
duplicate child announcements. At enlarged native text sizes, comment sheets
use short visible action labels with complete accessibility labels and place
actions below the composer in portrait or beside it in short landscape. The
quote explicitly shrinks to leave room for Done. Content and buttons stay within the sheet width without capping the
system font scale.
The native comment sheet uses keyboard-avoidance padding on both platforms;
only iOS adds its page-sheet presentation offset. The previous Android height
wrapper retained its first landscape height when the thread returned to
portrait, collapsing the next keyboard-open layout. The edge-to-edge Android
modal still needs keyboard avoidance even though it requests `adjustResize`.
Android comment input uses the documented
[`disableFullscreenUI`](https://reactnative.dev/docs/0.88/textinput#disablefullscreenui)
option so its quote and posting controls remain available while editing.

**D2 on iPhone WebKit.** The pinned Go/Wasm compiler can overflow the worker's
stack during initialization. On that specific startup failure the workbench
runs the same assets in an opaque, network-disabled sandboxed frame, using a
private message channel. Project source stays on the device. Ordinary syntax
errors stay with the compiler and the normal worker handles browsers where
it initializes. The phone tests compile a diagram and reopen the saved drawing.
[Compiler selection](../src/features/structured/d2Engine.ts) · [Phone journeys](../tests/mobile/editor-exports.spec.ts)

```
browser: static Vite + React SPA on Cloudflare Workers (static assets)
  ├─ Supabase Auth ........ sign-in, and the OAuth 2.1 server agents connect through
  ├─ Postgres + RLS ....... projects, files, versions, members, comments, search
  ├─ Realtime ............. "something changed" signals, then authoritative re-reads
  └─ Edge Functions ....... mcp (agents), embed (search indexing), search (query embedding),
                            share (invite by email), delete-account,
                            send-events (MCP Events delivery to agents)

MCP clients (Claude, ChatGPT, ...) ── OAuth ──> mcp Edge Function ──> same database functions, as the user

component frame (separate site) ... runs user MDX components with no access to the app
```

There is no application server. The browser talks to Supabase with the user's
own session, so row-level security is the whole permission model. Agents use
exactly the same database functions, as the user.

## Principles

- **Canonical over clever.** Use the standard, current, common way for every
  piece: Supabase's documented patterns and library blocks, the official MCP
  SDK, standard OAuth. No unusual code in this repository. If something needs
  a workaround, write down why first.
- **Infrastructure as code.** Every setting that has a file-based home lives in
  a file in this repo. The few that don't are listed under
  [manual steps](#manual-steps) until the platform adds one.
- **Test on a throwaway stack, then the cloud.** Database tests run on a
  throwaway local stack built from the migrations, so they never touch real
  data. Auth and function changes are then checked on the hosted project once
  the deploy workflow has applied them.
- **Load for the current view and show ready content immediately.** The app is
  separate from the data, with no server-side rendering. The shell paints
  first; requested content and each ready asset must follow without waiting
  for unrelated work. Heavy engines belong behind dynamic imports for the
  view or action that needs them. Background sync and offline preparation
  must not gate usable content. `bun run check:bundle` protects first-paint
  bytes; it does not prove useful-content readiness. The pending work and
  required checks are under [Progressive loading](#progressive-loading).
- **Source is authoritative.** For notes, the Markdown/MDX text is the
  document; rendered edits are checked, precise source edits. For drawings, the
  native Excalidraw scene is authoritative.

## Progressive loading

**Decision: loading is driven by the current view or explicit action, and
safe, ready content is displayed immediately.** This is an app-wide
requirement, including public links, the project workbench, embedded documents
and chat views. The code already splits heavy modules and has a local fast
path for cached projects. Requested files now open ahead of offline image
preparation, public readers receive requested source ahead of independent assets, and
visible preview assets publish individually. Source-only notes do no preview
decoding. Checked MDX prose can display with protected placeholders while
component preparation finishes. See [Progressive loading](progressive-loading.md)
for the contracts, verification evidence and deployment measurement limits.

**Decision: partial project availability is durable and distinct from offline
completion.** [Project loading](project-loading.md) defines the account-scoped
partial marker, complete revision, interrupted recovery and export rules.
IndexedDB v3 is an intentional compatibility boundary: older tabs close their
connections and must reload before writing. Committed drafts survive the
upgrade. A tab running old code cannot be retrofitted with new reload wording;
it reports its storage failure and retains its in-memory work.

**Decision: pending MDX is a checked, display-only projection.** Parse the
whole source and retain exact source mappings, omit executable document code,
and use static protected placeholders until the matching approved environment
is ready. Source editing stays available; rendered writes and export capture
wait. [Component preparation](progressive-components.md) defines this boundary.

**Decision: public progressive responses are revision-bound capabilities.** A
`mode: "manifest", stream: true` request returns no-store NDJSON: the complete,
validated requested source first, followed by independently validated file and
image records. Up to four text reads and three image preparations run together
under the existing aggregate file, byte and depth bounds. Every published
record rechecks the active link and revision. Missing or invalid descendants
have local error records; access, revision and aggregate-limit failures
invalidate the partial view. Client-selected paths never authorize reads.

An unchanged response requires a fresh active-link context read and matching
identity, revision, path and archived state, without canceling an ongoing
dependency stream. Legacy callers can still request a complete JSON bundle or
the non-streaming manifest and graph-derived image ordinals. Partial display
never means an export package is ready: export preparation completes and
verifies the frozen revision, including validated originals, before success.

## Supabase as code

**Decision:** the standard Supabase CLI layout, pinned to CLI 3.6.0
(`bunx supabase@3.6.0`). Use the CLI first for Supabase administration,
including queries, logs and advisors; use Supabase MCP only for an operation
the CLI cannot perform or an environment where it cannot run. Read official
docs directly, with MCP search as a fallback. The app's own MCP interface is
independent of this tooling choice.

CLI v3 targets the local stack by default. Hosted operations explicitly pass
`--remote=<project-ref>`; authorized unattended writes also pass `--yes`.
Read-only SQL uses `db query --read-only`, and structured output uses
`--output-format json`. Discover flags with the pinned CLI's `--help`.
See the [v3 migration guide](https://supabase.com/docs/guides/local-development/cli/migrating-to-v3).

```
supabase/
  config.toml        project settings (API, Auth, Storage, functions, Vault secrets by env())
  schemas/           declarative SQL: the desired database, one file per concern
  migrations/        mostly generated from schemas/ and committed; see below
  functions/         Edge Functions (mcp, embed, search, ...)
  seed.sql           test data for dev projects only
```

- **Schema changes:** edit `supabase/schemas/`, then run
  `supabase db schema declarative sync` (the pg-delta engine, the default for
  new projects) to generate a migration, and commit both. Branch and production
  deploys apply `migrations/`, never `schemas/` directly.
- **Everything must be declared.** The schema directory is the complete
  desired state: extensions, tables, functions, triggers, policies and grants.
  Anything missing is planned as a removal.
- **Explicit grants for tables.** New Supabase projects no longer expose
  `public` tables to the Data API automatically. Every table needs explicit
  `grant` statements for the roles that use it, next to its RLS policies.
  `config.toml` sets `auto_expose_new_tables = false` so the shadow databases
  used for diffing behave the same way.
- **Functions are open by default, so revoke first.** Postgres lets everyone
  execute a new function. Every function file revokes `execute` from `public`
  and `anon`, then grants it only to the roles that should call it.
- **Writes go through functions.** Clients get `select` on tables, filtered by
  RLS, and nothing else. Every write is a `security definer` function in the
  `private` schema, which the Data API does not expose, called from a thin
  `security invoker` wrapper in `public`. This keeps definer functions out of
  the exposed schema, as Supabase's RLS guide recommends. Signed-in users can
  still execute everything in `private`, so every private function checks the
  caller itself and never trusts an argument to say who the caller is.
- **RLS policies use `project_id in (select private.readable_project_ids())`**,
  which Postgres evaluates once per query, following Supabase's RLS
  performance guidance.
- **RLS on every table.** No table ships without row-level security and a
  policy test.
- **Generated migrations are never hand-edited.** A few things need a
  hand-written migration instead: objects pg-delta doesn't model (kept in
  `schemas/_custom/`), and queues or cron jobs if the pinned CLI can't
  round-trip them from `schemas/`. Each hand-written migration starts with a
  comment saying why.
- **Data is not schema.** DML never goes in `schemas/`. Vault secrets (such as
  the key the database uses to call Edge Functions) are declared in
  `config.toml` under `[db.vault]` with `env()` values. `db push` writes them
  to Vault only when it applies a migration, so rotating one means updating
  its GitHub secret and committing an empty migration.
- **`config.toml` holds the hosted project's values.** The file describes the
  real project: site URL, redirect URLs, email confirmation and so on. A deploy
  pushes the file, so a value set only in the hosted project is lost with the
  next one. The throwaway test stack starts from the same file. Self-hosters
  change these for their own copy.
- **Generating migrations needs a throwaway Postgres.** The sync command builds
  shadow databases locally, which needs Docker (an experimental Docker-free
  runtime exists but is undocumented and unverified). That happens on a
  developer machine or in CI. The cloud project is where changes are applied
  and tested, never where they are generated.

## Deploys

**Decision:** one GitHub Actions workflow (`.github/workflows/deploy.yml`)
deploys the hosted project with the pinned Supabase CLI, and the app. Its jobs
run in this order, each once the one before it has passed:

1. `supabase`: every Edge Function but `mcp-server` (`supabase functions
   deploy --use-api`), then `supabase db push`. The functions are named from
   the folders with an `index.ts`, the way the CLI finds them itself, so a new
   one is never left out. Functions first, so `embed` exists before Vault
   gives the database its key.
2. `app`: the sandbox domain, then the app's Worker (Frontend hosting). After
   the migrations, so new app code never runs before the schema it needs.
3. `mcp-server`, last. The chat card it sends (under Agents (MCP)) names files
   of its build in `public/chat-card`, which the app's Worker serves, so the
   function goes live only once the site serves them.

Unpromoted Worker versions can be checked at Version URLs before production.
`wrangler.jsonc` declares `preview_urls = true` while keeping the production
`workers_dev` route disabled. Enabling these independent subdomain flags through
the documented Workers API during staging does not promote a version or change
the custom domain. The normal deploy subsequently keeps the declared settings.

Bucket provisioning uses the official Storage API through
`scripts/provision-image-bucket.ts`, reading only the `project-images`
declaration in `config.toml`. It creates or updates that one bucket with the
existing database secret API key. It never lists or deletes other buckets.
The pinned CLI's `seed buckets` has no bucket selection flag: its
[3.6.0 seeding implementation](https://github.com/supabase/cli/blob/v3.6.0/apps/cli/src/command-internal/seed-buckets.ts)
also processes analytics buckets when enabled and `--yes` confirms pruning
undeclared buckets. Its linked credential resolver also reads all API keys
unless a service key override is supplied. The direct
[create](https://supabase.com/docs/reference/javascript/storage-createbucket)
and [update](https://supabase.com/docs/reference/javascript/storage-updatebucket)
operations keep deployment limited to this declared private bucket and retain
the deploy token's existing permissions.

The `config` job (`supabase config diff` and `supabase config push`) runs
after the `supabase` job, beside the app. The CLI works on every plan, and
self-hosters can run the same workflow from their own fork. The workflow runs
automatically after CI passes on `main`, and deploys the newest commit CI has passed
there, not the one that triggered it: CI runs can finish out of order, so
whichever deploy runs last ships the newest green commit and an older one
never replaces it. Every job deploys the commit the first one found. A failing
build never ships half a release; every step is safe to repeat.

**Decision: an explicitly requested manual release may name a reviewed
commit.** The optional `reviewed_sha` dispatch input takes a full commit SHA
that the workflow verifies belongs to `main`. It deploys that exact revision
through the same function, migration, sandbox, app and MCP jobs, and logs that
CI was bypassed without changing any CI result. This is for a maintainer's
explicit instruction to publish a reviewed version before remaining checks
or fixes; automatic releases and manual runs without the input retain the
newest-green-commit rule. Follow-up fixes preserve file-share tokens and are
checked against the already issued links.

Before the first deployment write, the workflow compares the selected SHA with
the latest GitHub production receipt. Older and divergent candidates stop.
After the backend, app, config and MCP jobs succeed, the workflow records the
exact deployed SHA and a link to the run. A retry of that SHA reuses the receipt.

- **No `supabase link`.** Linking reads the project's API keys, which needs a
  token that can see every secret key. Each command names its target with
  `--remote` instead, which also makes `db push` connect through the IPv4
  pooler.
- **Two scoped access tokens.** The deploy token, which the `supabase` and
  `mcp-server` jobs use, has Edge Functions Read-write and Connection Pooling
  Read. The config token has Project Settings and Auth Config Read-write,
  Add-ons Read, and Read on Database Config, Database, SSL Enforcement,
  Network Restrictions, Data API Config, Realtime Config and Storage Config.
  Project Settings Read-write can also delete or pause the project, so only
  the `config` job has it.
- **Preview runtime secrets stay outside the Supabase deploy job.** The deploy
  token deliberately lacks `edge_functions_secrets_write`. Before enabling or
  rotating background visual preparation, an authorized local CLI identity
  provisions
  `AGENT_PREVIEW_SECRET` and `AGENT_PREVIEW_ENDPOINT` using
  `scripts/configure-agent-preview.ts supabase`. The same service credential
  is stored as the GitHub repository secret `AGENT_PREVIEW_SECRET`; the app job
  supplies it to Cloudflare. Only the background `drawing-previews` function
  needs this transport; MCP reads use stored pixels. Database dispatch reuses
  Vault's existing `embed_secret_key`, not the browser transport secret. The
  stored pipeline is deployed with hosted save-to-preview replacement verified.
  CI gates deployment; this does not broaden either Supabase CI token.
- **App code and its preview credential deploy together.** The Cloudflare
  helper uses Wrangler's documented `deploy --secrets-file` with a temporary
  owner-readable JSON file, removed afterward. This publishes one version and
  preserves omitted secrets. A separate `secret put` refuses to run when a
  newer staged version is not deployed, so it must not precede app deployment.
  Without an optional credential, the helper still deploys the app and retains
  existing secret bindings. See [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code).
- **Where the values live.** The config token and the SMTP credentials are
  secrets of a `supabase-config` environment limited to `main`, which only the
  config job uses. The deploy token, database password and embed secret key are
  repository secrets, and the project ref is the `SUPABASE_PROJECT_ID`
  repository variable.
- **Not Supabase's GitHub integration.** On production it ignores Auth config
  unless the project ref is written into `config.toml`.
- **When it runs:** after every CI pass on `main`, and by hand (a hand run
  deploys the newest green commit too). `config push` is not atomic (Auth is
  written before Storage), so a hand run shows the diff and pushes only when asked. Every
  push checks that no credential was left out.
- **Known diff line:** `auth.sms.twilio.enabled` stays in the diff, because
  `config push` cannot turn off the active SMS provider. Phone sign-in is off,
  so nothing uses it.

**Decision:** pull requests get a CI check that regenerates migrations from
`schemas/` and fails if the committed migrations are out of date.

**Decision: a separate free staging project and Worker.**
`elaborating-staging` belongs to the Free `DevRel` organization, separate from
the production project. The `staging` Git branch deploys its exact triggering
revision through `.github/workflows/staging.yml`, with its own GitHub
environment and deployment queue. `main` retains the production workflow.
Staging applies the same committed migrations, provisions the private image
bucket and deploys the browser's Edge Functions before publishing the app.
It does not copy production accounts, content or provider credentials.

The public staging connection lives in `env/staging/.env.staging`.
`scripts/staging.ts` starts Vite with Node, removes inherited `VITE_` values
that Bun may have loaded from root dotenv files, and pins the committed public
values above ignored local overrides. It selects a dedicated `envDir` and
`dist-staging` output. Local staging runs on port 5174, leaving
port 5173 available for an explicitly configured production connection.
The Cloudflare `staging` environment explicitly declares only the
`staging.elaborat.ing` custom-domain route, uses a different Worker and assets
directory, and has no production MCP upstream. Its original Workers address
remains available so users can save browser-local work before moving to the
new origin; deployment preview URLs are disabled.
`scripts/deploy-staging.ts` checks the requested backend, origin and Worker
settings against committed staging configuration
before making any hosted changes. Distinct `STAGING_*` variables and secrets
prevent GitHub's repository production values being selected by fallback.

Staging uses administrator-created password accounts, default email templates,
no custom SMTP and no social providers. Global signup is disabled while the
email provider stays enabled for existing users. The share function rejects
invitations that would create an account, and the staging build hides signup
prompts. Its minimal Supabase config lives separately under
`supabase/staging/`; production config stays independent. MCP, event webhook
delivery and the dedicated component sandbox domain are not deployed to staging
yet. Notes use the supported inline
component frame. See [staging](staging.md) for commands, credentials and
current limits.

## Data

**Decision: a live note is an ordinary file whose typed text becomes versions by
itself.** People and agents share its Markdown or MDX source as a Yjs document
beside the file. `save_files` makes a version of what was typed before it replaces
or deletes a note's text, and a job in the database saves what a closed device
left. Nothing is refused because a note is live. One Edge Function checks each
update, the database checks current access and accepts changes one after another,
and private Broadcast signals cause authorized reads. This needs no server
besides Supabase. Live editing is behind one row in the database and is off
without it. The database, the function, the agent tools, the project sync and the
note editor on live text are built, and so are suggestions that follow the text,
which the editor does not use yet. Where live editing is off the editor keeps
drafts on the device until Save. See [Live notes](live-notes.md).

**Decision: a note goes live under the editors that show it.** It opens in the
ordinary editor and can be typed in at once. The live text then takes the draft's
place inside the note's one store object (`noteStore.ts`), and gives the text back
the same way when live editing is switched off. Rejected: a separate live editor
(two editors to keep alike, and a frame, caret and Undo lost when it changes), and
waiting for the connection before a note can be typed in.

Rejected:

- **Rooms that people open and close, and that lock the note.** The first build did
  this. A forgotten room blocked saves, renames and deletes of the whole project,
  and agents' usual tools were refused.
- **Merging every save in the Edge Function.** All saves would then need the
  function, and one save of several files would no longer be one transaction.
- **Accepting a save made from an old version.** An older app would remove text it
  never showed. It gets the conflict it knows. Only a caller that knows `live`
  merges and saves again.
- **A new error code for a live note.** Older apps and agents would stop at an
  answer they do not know.
- **A Vault or function secret as the switch.** The function and the database could
  then disagree about it.

**Decision:** a user's space is their projects. A project holds files and
folders, has an owner and members, and every save is version-checked.

**Decision:** the project is the unit of invited sharing. Roles are `viewer`,
`commenter`, `editor`, plus the owner. RLS enforces isolation.

**Decision: unlisted file links are separate from project membership.** An
owner may enable a revocable, unpredictable link to one saved file. Visitors
read its latest saved content and the transitive, literal dependencies needed
to render it, including embedded documents and component source. Ordinary
links do not authorize other files. A token-checking server resolves these
dependencies; anonymous visitors never get project listing, history, search,
member access or credentials. Image bytes remain in the private bucket and
are delivered only through the checked link. Public readers use the normal
isolated renderer, with custom components rendered automatically and no
custom-code warning or Run code step. This also applies to embedded documents.
The frame still has no network or account access. The shared route requests no
indexing, sends no referrer, and does not cache document responses offline.

Link discussions are separate from private project comments. Public reading needs
the active link; writing also needs a signed-in person, with the unfinished
comment and selection retained through sign-in. Public author projections
omit email addresses. Authors manage their own comments and the owner can
moderate. Revocation or replacement invalidates the old link, including
further reads and comment writes, without granting or removing project
membership. Already delivered content cannot be taken back. See
[unlisted file sharing](file-sharing.md) for release scope and verification.

**Decision: a file link keeps a copy of its owner's Reading settings.** Reading
settings live in each browser, so there is no single current value for a link
to follow, and a copy survives a change of owner. The link's settings are
changed by an operation of their own (`set_file_share_view`), which can never
turn a link on. A reader's own changes stay on their device and are never sent.
A drawing, diagram or image shared on its own opens whole, or at full height,
and zooms from there: the page itself does not zoom on phones.

**Decision (T63, T64): owner review and private agent handoffs.** The current
owner and agents acting for that owner can also read link threads through the
workbench and `list_comments`, without a token. Members get no additional
access. Each thread identifies its project or link origin; public authors
retain the public display-name and account-id projection, without email.
Replacing or re-enabling a link creates a new link record and retires the
previous record. Its discussion stays readable to the current owner, labelled
Retired link, with no public writes through the old token.

Handoffs belong to the asker, separately from the reviewer's words. A person
with comment access can ask their own agents about any open project thread,
with an optional note of up to 2,000 characters, and withdraw their own ask.
The owner can also ask about active or retired link threads. Ask metadata is
visible only to its asker and their agents. A changed ask, note, human reply
or reopen advances the ask's revision so `since` retains its meaning.
Project answers remain normal version-linked replies. Link answers use the
explicit `answer_link_comment` operation and a separate private table; they
appear beneath the original thread only in the current owner's workbench and
agent reads. They never enter the public discussion, even if the link is
re-enabled or ownership changes. Public link writes still refuse OAuth
clients, and normal reply and resolve operations refuse link threads.
Implementation and verification status are tracked in T63 and T64.

**Progressive public reading (T55):** viewer loading overlaps the authorized
source stream. Files and images arrive as separate graph-bound records and
publish independently. Active-link revision checks avoid rebuilding unchanged bundles.
The existing no-store policy and complete export checks remain in force.

**Decision: project categories are personal organization.** Categories and
project associations belong to an account. A category can be inside another, up
to five levels, and a project may be in several. Archiving one archives the
active ones inside it together, so an active category is never inside an
archived one. They are separate from project content, revisions and access. Even a viewer
can organize a readable project without changing collaborators' categories.
Association reads recheck project access. Category writes require a connection;
an account-partitioned sidecar caches the last successful view for offline
browsing, without changing legacy project storage. Category RPCs bind their
in-memory session to that account so queued work cannot use a later sign-in.
Archiving a category preserves its assignments and projects. Shared-group
permissions are a later, explicit design and cannot inherit access to projects
the category owner can only view. See [project categories](project-categories.md)
for the implementation scope and checks.

**Decision: one row per file.** Each file has its own row with its current
content. History stores only the files that changed. A save is one database
call (`save_files`) carrying a list of changes, each with the version it was
based on, so multi-file changes (a D2 source plus its generated canvas and
sidecar) stay atomic. Edits to different files never conflict; two edits to the
same file get conflict recovery. A move can carry new content, so moving a file
and rewriting its own references is one change. Every save carries an
idempotency key, so a
retried save returns its original result instead of saving twice, even if the
project was archived in between.

**Decision: a file's version is the project revision at which it last
changed.** Every successful write raises the project revision by one, and every
file it touches takes that revision as its version. A revision is never reused,
so a path and version pair identifies one exact write: an edit based on a file
that was moved away can never land on a different file that later took its
path.

**Decision: file history groups existing saves by UTC calendar day.** File
actions opens Version history for a synced file, following its stable file id
through moves. Grouping is presentation only: every `file_versions` row stays
intact, including identical saves and deletions. The one exception is made when a
version is written, not when it is shown: while people type in a live note, its
newest version takes the newer text and number until the stretch of typing ends
([Live notes](live-notes.md#versions-of-typing)). Metadata loads in pages of
whole days under the existing table grants and RLS, without contents or OAuth
client ids. Comparisons load only when expanded. A day's combined comparison
uses the revision immediately before that day's earliest revision and that
day's final revision; timestamps determine the UTC day, revisions determine
the before and after states. A chronological keyset keeps days complete even
when transaction times and revision order differ. Individual saves show the
author's current member name, else account id, or Deleted account, and a full
UTC timestamp, and in a live note whether the version was typed live, restores or
undoes another one, or is an accepted suggestion. An agent's edit is a version of
its own, under the name of the person it acts for, and in a live note marked as an
agent's: `list_agent_versions` gives the numbers, never which agent. History needs a connection and does not enter the offline cache.

Restore copies an individual save's content to the current file path through
the normal local save and background sync, with both local revision and server
`base_version` checks. It does not change history rows or undo moves. Drafts,
unsynced copies, conflicts and changes since opening history block restore;
the local transaction rechecks that copies are clean before writing. Identical
content is already current and creates no misleading restore. Images reuse
their immutable asset after caching verified bytes. A D2 source restore
regenerates its canvas with the current layout and freehand additions, and
saves source, canvas and sidecar atomically. In a project with live editing a
note is restored by the server instead, in the text as it is by then
([Bringing back older text](live-notes.md#bringing-back-older-text)).

The project menu's Deleted files view pages deletion records under the same
project read policy. Each record opens the history of that specific file ID,
even if the path has since been reused. A project writer can recover an
earlier save to a free path as a new file through the normal create and sync
checks. The deleted ID, its history, comments, reviews and sharing stay with
the original. Image recovery reuses the immutable project asset. D2 recovery
creates its source, a regenerated canvas and its sidecar together at free paths.

The project first-paint budget was deliberately refreshed with
`check:bundle --update` for this feature, retaining every other page's budget.
The project measures 357.9 kB gzip, compared with 355.3 kB in the same working
tree without history; its JavaScript allowance is now 376 kB, the measured
size plus the standard 5% headroom. The history view, Monaco comparison and D2
restore preparation stay behind dynamic imports. No heavy library enters
first paint.

**Decision: project sharing is an invitation.** Sharing a project with someone creates
an invitation that grants nothing until they accept it, and only a signed-in
person can accept, never an agent. Members can leave a project (or decline an
invitation) themselves. The owner and accepted members can see who a project
is shared with, each person's email included (`list_members`); only the owner
sees invitations not yet accepted, and only the owner changes them.

**Decision: the owner can hand a project to a member.** `transfer_project`
makes a member who has accepted the project its owner, whatever their role,
and keeps the old owner on as an editor, in one step that raises the
revision, so every device with the project open hears of it. From then on the
new owner has the owner's rights, sharing and permanent delete included. Only
the owner can do it, and only a signed-in person: agents' tokens are refused,
as for permanent deletes, since the new owner can delete. An invitation not
yet accepted is not enough. Archived projects can be handed over too:
archiving stops changes to the files, not to who has access, and someone
deleting their account may want to keep an archived project going. The
project counts against the new owner's project limit. In the app, the owner
picks "Make owner" next to a member in the Members dialog, or "Transfer
first" next to a shared project when deleting their account, and confirms in
a dialog naming the new owner.

**Decision: sharing by email goes through one Edge Function.** The owner
invites an email with the `share` Edge Function, which refuses agents' tokens
(people share, agents don't) and checks, as the caller, that they own the
project. Both paths use the insert-only `record_email_invitation` operation.
A duplicate returns a conflict and preserves the current role and acceptance.
Changing a listed member’s role calls `change_member_role`. Under the project
lock it checks the owner and updates only the same member, previous role
and invitation timestamp. A stale confirmation returns a conflict. It can
never insert an invitation. Legacy `share_project` remains available to old
clients and for removal. An existing account gets no email. For an email
without one, the function calls Auth's admin invite with its own service key, which creates the
account and sends the invite email (`supabase/templates/invite.html`, naming
who invited them and the project), then records the invitation for the new
account. The function answers the same either way. Looking an account up by
email, counting the owner's invitations against their daily limit (see
Limits) and recording that invitation are database functions only the service
role may execute (`supabase/schemas/email_invitations.sql`), so the Data API
never says whether an email has an account. The invited person follows the
link, or signs in later with the same email, and finds the invitation waiting
on the projects home.

**Decision: project ids are chosen by the client**, so projects can be created
offline. If `create_project` answers "Project unavailable", the id already
belongs to someone else: the client gives its local project a fresh id and
never saves to the refused one. If that project is still open when sync
finishes, its page follows the new id. After the person leaves, the recovered
files stay available from the projects list.

**Decision: projects live on the device and sync per file.** The browser keeps
every file in IndexedDB with three layers: the server's copy as last seen (id,
path, version, content), the saved copy, and unsaved edits kept only for
recovery. What to send is the difference between the saved copy and the
server's copy, so there is no change log to replay. Files saved together, and a
D2 source with its companions, go in one `save_files` call; everything else
goes file by file, so one stale file never blocks the rest. The batch in
flight is stored with its mutation id before it is sent, so a lost answer is
retried without saving twice. A project's local revision is the highest server
revision this device has fully taken in: a pull reads files changed and
deleted after it, leaves files with local changes alone, and holds the
revision below anything it left, so the next pull looks again. A save that
conflicts marks the file with the server's copy, and the person chooses whose
version the file keeps. The version not chosen, with any unsaved edits, is
copied beside it in the same transaction ("a (my copy).md" or
"a (other copy).md") and then syncs like any other file. A D2 diagram's
source, canvas and layout are one choice and one copy, because the explorer
shows only the source: a conflict in any of the three shows on the diagram. A
file deleted here and edited elsewhere comes back with that edit, and one
deleted on both devices goes: this device has no version of its own to choose.
When the server has nothing under a changed file's name, the pull after it
finds out whether the file was deleted or has another name there, and the
choice says which. Taking the version of a file renamed elsewhere brings it
here at once under its new name, as this device last had it, and opens it
there; the next pull brings anything newer. A diagram deleted elsewhere stays
whole on the device while a part of it that changed here waits for the choice. An unsaved picture stays
when another device saves one with its name, and is a choice once it is saved.

Making a choice is one short transaction on the device, without the sync lock
and without waiting for the server: the next sync sends it, and an answer to a
save made before the choice cannot undo it. For a choice that copies this
device's version, the editor first finishes edits still on their way (an open
code block, table cell or canvas label), and says so when that closed a field
of a note. It stores its text, and goes on taking edits. What is typed after that is not in the
copy: it stays in the editor as unsaved edits over the version taken, or as a
new file when the version taken is a deletion.

A copy never stops sync. Its name leaves a folder whose name is now a file,
and is cut to fit the longest path the server takes. When the project has no
room for it, a copy of the other version is not made, since the server's
version history has it, and the person is told; a copy of this device's
version stays on the device and is sent once there is room. A file whose name
is taken on the server by another file or folder can only be kept under
another name, so Keep both is the one choice. One server file is one file on
the device: an older record of it goes when nothing changed in it, and any
unsaved edits it has stay as a new file.

The server takes each path once per save. When files saved together use a name
twice (one leaves it and another gets it), the first save sends those that
wait for nothing, and the rest follows. Files that swapped names have no first:
one of them goes by a temporary name on the server for a save.

Two known gaps: files that swapped names in separate local saves can still
meet a choice, and a pulled file can briefly sit under a local file of the same
name until the push marks the path as taken.

**Progressive first open (T56):** a targeted authenticated read publishes the
requested file before the full metadata and image pull completes. A durable
partial marker distinguishes that availability from the fully-ingested
revision. Complete ZIP snapshots wait for the full pull. See
[Project loading](project-loading.md).

**Decision: recover one prematurely closed read phase without replaying writes.**
Firefox's interrupted-offline browser check exposed a native IndexedDB
transaction completing before the success handler's queued microtasks ran.
The next transaction request then failed before any write had been accepted.
Removing diagnostic storage access and record parsing did not resolve it;
the underlying browser trigger is not established. After that transaction
settles, the database may retry its callback once only when the failure came
from its own native request/store access and no mutation request was accepted.
Callbacks must keep pre-write work to database reads and pure planning.
Explicit aborts, quota errors, application errors and failures after a write
are not replayed. There is no keepalive or relaxation of atomic commits.

Stopped sync keeps a bounded, known-safe validation explanation alongside
its category in the application's project state. The explanation is
best-effort UI metadata in versioned localStorage scoped to the account and
project. Within a compatible storage version, it stays outside the strict
project row so diagnostic changes do not interrupt older writers. The later
v3 readiness change is an explicit schema boundary requiring older tabs to
reload, as defined under Progressive loading. Sidecar updates follow a
successful database commit; unavailable browser storage leaves the category's
fallback message and does not block saved work. Older records keep that
fallback too. Retry clears both before waiting for the
project lock; saved files and newer unsaved drafts stay intact. Running and
queued sync requests have an in-memory progress state, cleared after the
final state reload or a thrown error. The account panel shows Syncing and
disables another manual retry while work is pending. Stopped explanations
come from the refreshed project, and older requests cannot restore stale
transient errors after a newer retry succeeds.

A request that gets no answer is not a stop: the change waits on this device
and is sent again after 3 seconds, then after twice as long each time, until the
regular refresh each minute is as soon (`askAgainSoon`). A database that is
restarting, out of connections or too slow counts as no answer too (`classify`
in `project-storage/remote.ts`). A page loaded while the sign-in service does not
answer opens the last account's projects from the device, shows that account with
its sync status, and asks the service again in the same way (`keepAsking`).

**Decision: a rename or move is one save on the device.** The workbench plans
it from the files on the device: the file moves (a D2 source takes its
generated canvas and sidecar along), and every note, drawing and diagram that
refers to it is rewritten. The moves and rewrites are saved together, so sync
sends them as one `save_files` call and no one ever sees a moved file with
stale references to it. A file with unsaved edits or a sync conflict that the
move would touch stops it until that is settled, and so does a reference the
planner cannot rewrite safely (such as a computed embed, or a custom component's
`href` that would have to change). The move is planned again just before saving,
and if anything changed since the preview the person sees the new preview first.
There is no move journal on the server: the device's save is atomic, and the
mutation id covers a lost answer. The planner is
`src/features/workbench/movePlan.ts`.

**Decision: a click, a move and a delete read a link in one way.** A link
without a scheme is a path from the note's folder, or from the project's root
when it starts with "/" (`openedFile` in `src/features/workspace/noteLinks.ts`).
When nothing is there from the folder and a file is there from the root, the
link means that file, since agents write paths from the root, as
`<Drawing src>` takes them. A file in the folder always wins. A "%" that two
letters or digits do not follow, as in `<100% done.md>`, is part of the name, as
it is where the page encodes the address. A move writes a
link again only when, as it is, it would no longer open the same file, so a
folder that moves changes no link between its own files. The link keeps its
style: "/", "./", a path from the root, or a name without its extension, where
that still opens the file. This goes for Markdown links and definitions, and in
an MDX note for `<a>` with a quoted `href`. Shared pages and exports read links
without the step to the root. Drawing hyperlinks, D2 destinations and HTML in a
`.md` note are still read from the root, and stop a move of the file they name.

**Decision: open files follow what happens to them elsewhere.** When another
person, an agent or another device moves a file that is open here, its tab goes
to the new path, found by the file's identity on this device
(`FileRef.localId`), and keeps its view and its unsaved edits, still based on
the saved copy they started from. A file deleted elsewhere closes its tab, or
stays as a file not saved yet when it has unsaved edits, so Save creates it
again; a note's editor goes on as it is. One line says which. A note with
suggestions the project does not have yet stays where it is until they are
saved or settled, since opening it again would lose them. So does a file whose
conflict choice is being stored, and a diagram whose canvas or layout changed
here and is not synced yet: those are still under the old name. A moved file opens
again at its new path, so its undo history starts over, as after a rename made
here. The one on screen first waits for a pause of a second in the person's
typing, and a note then puts them back where they were. One move, delete or
follow runs at a time, and a follow ends once the tabs show it
(`useFollowedFiles.ts` and `followFiles.ts` in `src/features/workbench/`).

**Decision: unsaved edits keep the version they started from.** A draft kept on
the device records the revision of the saved copy it was based on, and the file
opens with that revision rather than the newest one (`baseRevisionOf` in
`src/features/workbench/tabs.ts`). When a newer version was saved in the
meantime the editor says so, and Save asks before replacing it.

**Decision: D2 compiles in the browser.** D2 runs in a worker from
`@terrastruct/d2`'s own files, loaded the first time a diagram compiles: its
22 MB `.wasm`, fetched as a file of its own and compiled while it downloads,
and the ELK layout script (`vite-plugins/d2-engine.ts` makes `@terrastruct/d2`
resolve to `src/features/structured/d2Engine.ts` in the app's build). The
package's browser build carries the same two files brotli-compressed as base64
in one 8.2 MB module and unpacks them with a JavaScript decoder on the page's
main thread: the page froze for 0.9 s before the first diagram on a fast
desktop (3.5 s with the main thread slowed 4x), and the first compile took
about 2 s instead of 1.1 s. The cost: the host compresses less than the
package did, so the first diagram downloads about 7.2 MB instead of 6.0 MB
(zstd 3 or brotli 4 against brotli 11), and the offline cache holds 25.8 MB of
engine instead of 8.2 MB. One shared worker serves every compile, through a
queue, because the package's own build answers requests without ids. A diagram is three
files: the `.d2` source, the generated `.excalidraw` canvas that holds freehand
additions and moved shapes, and the `.d2.json` sidecar with the generation
baseline. They save on the device as one change, so a file that changed
elsewhere stops the whole save rather than leaving the source ahead of its
canvas.

When the code changes, its new drawing is merged with the canvas shape by shape
(`mergeRegeneration` in `src/features/structured/merge.ts`): what the person
changed stays theirs, and all else follows the code. The merge reports every
decision, which agents get as they are. A person reads short sentences about
what they may want to act on (`diagramNotes.ts`), and can dismiss them: a shape
drawn as a simpler one, their change kept over the code's, or a change in the
code to something they had deleted from the canvas. A label moves with its
shape and stays centred, so its own place never counts as a change.

(The prototype stored a full snapshot of the whole project as each revision.
That was simple for one person, but it duplicates everything on every save and
makes edits to different files conflict. It is not carried forward.)

**Decision: every saved version records the agent that saved it.**
`file_versions.agent_client_id` is the OAuth client id from the saving
token, null for the app, and, as for comments, readers cannot select it.
`list_file_authors` returns who saved each file's current version and the
agent's name, and the MCP `list_files` tool shows it ("Claude for Ada").
A version made from live typing can have several authors: `author_id` is whoever
typed last and `file_version_coauthors` holds the others, who are named in the
version history.

**Decision: Agent changes, per project and per person.** `list_agent_changes`
returns the versions agents saved, newest first and a page of whole saves at
a time (up to 20 saves and 100 changes, or one larger save on its own), each
with the file's previous version and the thread whose reply links it, to
anyone who can read the project. The list has sizes but no contents:
`get_agent_change` returns one change's content and its previous version's
when its diff shows, refusing a pair over 1 MiB ("Too large to show here"),
or only the previous version's for Revert. A D2 diagram's generated canvas
and layout files are left out, as the file tree hides them.
`agent_changes_seen` holds each person's marker (a project revision; only
they read it, and only `mark_agent_changes_seen` moves it, forward, as a
person, never an agent), and `count_agent_changes` counts the changes above
it for the project's button. Opening the view marks everything up to then
seen; a comment's "Changed in version n" opens it at that change, loading
the page that starts there rather than every page before it. Revert saves the previous
version's content as a new version through the app's normal save, and moves
a file the agent moved back to its previous path (a move, with the old text
when the agent changed that too), only over
the agent's version: it waits until this device has that version, stops once
the file changed again, and a change on the server not yet on the device
stops at the usual conflict. In a project with live editing the server undoes a
change of a note's text, also after others typed
([Bringing back older text](live-notes.md#bringing-back-older-text)). The view is
a chunk of its own; the button and its count are not.

**Decision:** agents archive, people delete. Archive and unarchive are available
to any editor, including agents. Permanent delete is for the project owner
only, in a normal user session: the database refuses it when the token came
from an OAuth client (the JWT carries a `client_id` claim). Deleting a project
leaves a row in `deleted_projects` for each person who had accepted it (kept
90 days, readable only by them), so their devices say the owner deleted it,
offer a .zip of their unsaved changes, and remove it.

Account settings are for people. The database refuses a password change
made by an OAuth session: a deferred trigger on `auth.users`
(`supabase/schemas/auth_guards.sql`) checks at commit whether only OAuth
sessions are left. People, the admin API and recovery links still change
passwords. TOTP is off in `config.toml`, since the app has no MFA screens.

**Decision: change signals use Realtime Broadcast from the database.** Clients
learn that a project changed from a private Broadcast channel per project,
authorized by RLS on `realtime.messages`, which is Supabase's recommended
approach. Postgres Changes is not used: it delivers DELETE events to every
subscriber regardless of RLS. When a project's revision goes up, a trigger
sends `{ "revision": n }` as the event `changed` on `project:<id>`. Anyone who
can read the project may receive it, and no client may send. Devices then
fetch the changes through reads that check access every time. `quiet` is added
when nothing is new but typing in live notes, or suggestions on a note, so that
nobody fetches the whole project for those ([Live notes](live-notes.md)).

**Decision: background saves preserve the reader's place.** An incoming saved
copy updates an open note in place. Rendered and Source views anchor the visible
text and its position within the viewport through insertions and deletions above
it; an old caret elsewhere in the note does not request navigation. Selection,
focus and unsaved local drafts retain their existing guarantees. Explicit
navigation and following an appended section while already reading at the end
keep their existing behavior. Routine background preparation stays in the sync
status rather than inserting a first-download banner into the workbench.

The signal carries nothing else because a channel's access is checked when a
client joins it and again when the client sends a refreshed token, not for
each message. The app keeps that window short itself: removing a member raises
the revision, so the signal makes their open page sync, and when the server no
longer lists the project for them, the sync stops and the page leaves the
channel (`src/features/projects/ProjectPage.tsx`). A client that stays joined
anyway receives only revision numbers, and only until its session's token is
refreshed or expires, within `jwt_expiry` (one hour).

## Image assets

**Decision:** images are binary project files backed by immutable private
Storage objects. Current files, history and local copies carry a verified
asset snapshot; text files retain their existing representation. Notes use
ordinary relative Markdown image paths in both formats. The trusted parent
supplies bounded bytes without changing `img-src data:` or exposing tokens.

The `project-images` bucket stores originals and separate raster thumbnails.
Document rendering uses original-resolution static raster pixels, rather than
stretching the stored 480-pixel thumbnails. Static PNG/JPEG/WebP retain their
bytes; the trusted parent rasterizes SVG and animation at their original size.
The existing 5 MiB, 8 MP per-image and bounded raster transport rules still
apply, with thumbnail fallback for unavailable originals or the aggregate
20 MiB encoded payload budget. Chat and MCP thumbnails stay separate.
Reservations precede upload and the existing revision-checked `save_files`
batch commits ready references atomically with note changes. Historical
lookup resolves image paths at a saved project revision. Cleanup uses a
durable queue and Storage API deletion, preserving committed history until
a person permanently deletes its project or owning account.

Originals are at most 5 MiB and 8 million pixels. A 25 MP Photon decode exceeded
the Edge memory budget in the runtime proof. Photon WASM decodes raster
formats; resvg WASM generates bounded SVG thumbnails. Previews are at most
480 pixels and 32 KiB. GIF/APNG/WebP animation is capped at 120 frames and
24 million total frame pixels. SVG has structural and complexity validation;
it never becomes document HTML. Its server thumbnails embed the existing OFL
Space Grotesk Latin font as a deterministic text fallback, without system
fonts or network reads; the original SVG retains its own typography.
The font is a statically imported, generated TypeScript module. The pinned
CLI's API deploy collector is checked for every version bump. In CLI 2.118,
it skipped dynamic imports with import attributes, which could make a JSON
font work locally but disappear from a deployed bundle
([CLI 2.118 source](https://github.com/supabase/cli/blob/v2.118.0/apps/cli/src/shared/functions/deploy.ts#L65-L66)).
CI captures the real CLI's multipart source upload against a refusing
loopback API and checks that images and MCP include the exact font module.
Renderable text is capped at 4,000 UTF-16 characters per text node and 8,000
overall, including expanded references, before font layout. Separate XML
text limits remain 16,000 per node and 100,000 overall.
Retained and reserved bytes charge the
project owner, capped at 256 MiB across projects, with atomic transfer checks.

The image release refreshes the bundle baselines after measuring first paint.
The project page grows from 321.9 to about 339 kB gzip for binary asset
metadata, durable drafts, upload recovery and sync. Image viewers, comparisons,
pickers and decoders have separate lazy modules; no heavy library enters first paint.
The recorded budgets retain the standard five percent margin.

**Progressive image loading (T56, T57):** files open before offline image
preparation finishes. Source-only notes prepare no unseen preview pixels;
visible previews publish each independently ready image or drawing. Original
resolution, byte/pixel validation and complete offline guarantees remain.

Crop and resize create new PNG copies and retain originals. Captions use
portable figure syntax with inline Markdown. Description generation belongs
to the person's MCP client, only on request: `get_image_preview` supplies a
bounded raster as standard MCP image content, and the client's own model
proposes alt text. Saving it uses the existing revision-checked note edits.
This feature has no app-owned model connection, inference endpoint or
separate OpenAI approval requirement. The image picker accepts manual alt
text and an explicit Decorative choice.
URL import is explicit, pins a public HTTPS connection at each redirect and
stores a project copy. Document rendering never starts a remote import.

**Decision: drawing image insertion automatically fits the native scene.**
Uploads, drops, clipboard images and project-image copies use at most a
1600-pixel long edge and 256 KiB per image, reducing quality and dimensions
further to share the space left in the 2 MiB serialized drawing. WebP keeps
transparency, with PNG fallback where encoding is unavailable. Small static
images that already fit retain their bytes. A batch of up to eight files and
20 MiB is decoded sequentially and inserted as one undoable action only after
every image and the final scene pass validation. Drawing-only local inputs
may exceed 5 MiB before compression; the existing 8 MP, animation and SVG
validation still applies. Project originals and note uploads retain their
existing limits and resolution. Navigation or a changed drawing cancels
pending insertion.

[Image support](images.md) records contracts, limits and runtime evidence.
[T43 through T50](tasks.md#t43-prove-the-image-asset-contract-and-validation)
track implementation and verification.

## Search

**Decision:** hybrid search, following Supabase's documented pattern. The
schema is `supabase/schemas/search.sql`.

- **Passages, not whole files.** Each note is split into passages by heading,
  each D2 diagram into blocks, and each drawing (`.excalidraw`, or Obsidian's
  `.excalidraw.md`) into the text of its text elements in reading order, by
  `supabase/functions/_shared/passages.ts`. A drawing's text sits inside JSON,
  so its passages' offsets span the whole file.
  The built-in embedding model (`gte-small`) reads English only and truncates at
  512 tokens, so passages stop at 1,500 characters. They live in
  `public.file_passages` with their headings and their offsets in the file.
- **Keyword half:** a generated `tsvector` column (English) over the headings
  and text, with a GIN index.
- **Semantic half:** a `halfvec(384)` column (gte-small, normalized, inner
  product) with an HNSW index. Half precision halves the vectors, which are
  stored twice, in the table and in the index, and hardly changes what is found:
  for 200 questions to 17,000 passages of public documentation, 99.5% of the ten
  results an exact search in full precision shows, and it was 99.6% before. Up to
  5,000 passages in the projects searched
  are all compared, which is exact and, for so few, quicker. In more than that
  the index finds the nearest. It holds everyone's passages, so pgvector's
  iterative index scans are on: when the nearest are other people's, the scan
  keeps going instead of coming back short.
- **Fusion:** the documented `hybrid_search` SQL function, Reciprocal Rank
  Fusion over both result lists, up to 30 passages with their file paths. It
  runs as the caller, so RLS limits results to projects the user can read:
  their own and those shared with them. The join to the file for its path is a
  second RLS check. Given a project, both halves search only that project
  before they are cut to size, so the files panel's search finds a project's
  matches however many other projects the person has.
- **Ranked past RLS, unlike the documented function.** Postgres checks a policy
  before any condition that is not leakproof, and a `tsquery` match is not. So
  under RLS the keyword half cannot use its index: each search read every
  passage the person had, and in a large account that took seconds.
  `private.search_passages`, a security definer function, therefore ranks both
  halves for `hybrid_search`. It looks only in the projects that
  `private.readable_project_ids()`, which the policies use too, gives for the
  caller, and it returns ids and ranks, no text. `hybrid_search` then reads
  those passages as the caller, so RLS still checks every result.
- **Automatic embeddings:** Supabase's documented pattern. A trigger on
  `project_files` queues a note, diagram or drawing in the `file_passages` pgmq
  queue when it is saved or renamed. The first save in a while is sent to the
  `embed` Edge Function at once, and a pg_cron job sends batches every 10 seconds
  while files wait ([Background work](#background-work)). The function reads each
  file through a direct database
  connection, embeds its passages, and in one transaction replaces the file's
  passages and deletes the job. If the file changed after it was read, it writes
  nothing, because a newer job is already queued. Jobs that fail come back when
  their visibility timeout ends, so they retry. Each new embedding is kept as
  soon as it is made (`private.passage_embeddings`, cleared when the passages
  are written), and a passage whose input the file already has an embedding
  for, in its current passages or kept, is not embedded again. So an edit
  embeds only the passages it changed, and a long file that needs more than
  one worker's 2 s of CPU, about three embeddings, finishes over several tries
  instead of starting over. A worker is often killed at that limit in the
  middle of an embedding, with no time to bring its jobs back. So as soon as a
  worker has kept a new embedding, the unfinished jobs of its requests are
  hidden for 5 seconds only (`pgmq.set_vt`), and the next try comes within
  seconds however the worker ends. The limit counts all of a worker's requests,
  of which it can have several at once, so one that has embedded before does
  this at the start of a request. A stop that kept nothing new and a failed
  `set_vt` leave jobs to the 5-minute visibility timeout. Each run spreads the
  waiting files over all ten requests it may send, and a file that has had a new
  embedding and needs more goes to the end of the queue, so every file gets its
  turn. In a simulation of an import of 383 notes with 6,200 passages, half were
  done in 15 minutes and all in 40, and a small edit made meanwhile waited one
  to six minutes.
- **Embedding model:** Supabase's built-in `gte-small`, run inside Edge
  Functions with no API key and no extra cost, on any Supabase Cloud project.
- **Function auth:** `embed` is called by the database, not a user, so it sets
  `verify_jwt = false` and accepts only a secret API key on `apikey`
  (`withSupabase({ auth: 'secret:*' })`, the documented pattern for
  cron-called functions, accepting any of the project's secret keys so the
  database gets its own). The cron job reads the key and the project URL from
  Vault.
- **Query embedding:** the `search` Edge Function (and the MCP `search` tool)
  embeds the query with the same model and calls `hybrid_search` as the user.
- **Turning it on for a project:** create a secret API key for the database
  and store it as the `EMBED_SECRET_KEY` repository secret. The deploy workflow
  deploys `embed` and `search`, and `db push` writes the key and the project's
  API URL to Vault (`[db.vault]` in `config.toml`). Until then, saved files
  wait in the queue and nothing is sent.

**Decision: the search page's address holds the search** (`/search?q=…`), so
Back and a reload keep it. It changes in place once typing pauses, because a
browser limits how often a page may change its address. When a result opens,
the place in the results is kept in that history entry. The router's own
scroll restoration stays off: it would move the explorer off the open file.

## Background work

**Decision:** a timer runs only while there is work for it. The schema is
`supabase/schemas/background_work.sql`.

Search and drawing previews are prepared after a save, by Edge Functions that the
database calls. Supabase's pattern for that is a pg_cron job that looks for work
every few seconds, all day. Here that job is off until a save turns it on, in the
save's own transaction (`private.start_timer`). Once a minute
`private.check_timers` turns each timer on or off by whether work waits for it.
That covers what no save starts: a retry whose time has come, or a save whose
timer another save was turning on and then failed.

- **Why there is a timer at all.** The obvious alternative is that each finished
  request starts the next. But a worker that makes embeddings is often killed at
  its CPU limit, and then starts nothing. A timer goes on however a worker ends.
- **Why not every save starts a request.** Someone typing saves one note again and
  again. The timer makes one request of those saves. Only the first save in a while
  is sent at once, so a single change does not wait for the timer. A drawing's
  picture waits until the drawing has been left alone for five seconds, so there
  the timer is enough.
- **A save never waits for this or fails over it.** Turning a timer on locks its
  row until the save commits, so a save that finds another one doing that leaves
  it to that one. An error here is a warning in the log, and the file stays queued.
- **The log.** pg_cron adds a line to `cron.job_run_details` for every run and
  deletes none. A daily job keeps a week of them, as Supabase's guide does.

Work that needs no timer of seconds keeps a plain schedule: comment events are
sent by the comment itself and swept once a minute, live notes are swept once a
minute, images and missing drawing previews are looked for once an hour.

## Comments

**Decision:** comments use the W3C Web Annotation model and the anchoring
approach Hypothesis uses, rather than anything custom.

- A text comment stores a text-quote selector (the exact text plus some context
  before and after) and a text-position selector, against the file version it
  was made on. Positions are UTF-16 offsets, matching editor offsets, where the
  W3C model counts code points.
- On read, it is re-anchored with approximate string matching
  (`approx-string-match`, the library Hypothesis uses), scoring candidates by
  quote, context and closeness to the stored position. Unlike Hypothesis, a
  match that is not exact must keep 80% of the quote, or 80% of the stored
  context must still match around it, so a deleted quote detaches rather than
  moving onto text that looks a little like it.
- A section comment quotes its heading line. A document comment has no selector.
- In a rendered note, the button that comments on a heading or a selection sits
  in the margin right of the text column, level with it, so it never covers a
  place to click and write. Where the margin is narrow it is the icon alone,
  no wider than the margin.
  An empty heading offers none.
- A drawing comment uses the Excalidraw element ID, which is stable.
- A comment that can no longer be found is shown as detached, at document
  level, with its original quote. Nothing is ever written into the source.

**Decision: the database and agent side** (`supabase/schemas/comments.sql`,
`src/features/comments/`, the MCP comment tools). The editor's comment panel
(`src/features/comments/ui/`) shows a file's threads beside a note, drawing or
diagram, with pins on the canvas for drawing and diagram elements. A comment
longer than 12 lines shows folded, with Show more.

- **Project discussion tables.** `comment_threads` holds a thread's anchor, its file and
  whether it is resolved; `comments` holds the opening comment and every
  reply. The client chooses thread and reply ids, so sending one again returns
  what the first send made instead of posting twice. A thread sent again after
  it was deleted answers that it was deleted, and does not come back.
- **Anchors** are stored in the app's shape (`placement.ts`), and readers
  never rewrite them; "detached" is worked out by each reader, never stored.
  A person moves one with `move_comment_anchor` (Attach to text, on a detached
  thread): the thread's creator, an editor or the owner, never an agent, with
  the anchor checked as `add_comment` checks it, against the version selected in.
  - `{ kind: "document" }`: the whole file. Any file.
  - `{ kind: "text", quote, position }`: a selection in the source, as
    `describeRange` describes it, at most 5,000 characters. Any text file
    except drawings.
  - `{ kind: "section", quote, position }`: a note's heading line (for a
    setext heading, its text line). It stays attached only while the match
    still starts a heading line, so a heading turned into prose never latches
    onto nearby text.
  - `{ kind: "element", element_id, label, point? }`: an element of a drawing.
    `label` (its text, the text bound to it, or its type, at most 200
    characters) is what shows once it is gone; `point` is a spot on it, as
    fractions of its width and height. A D2 diagram's element comments are on
    its generated `.excalidraw` canvas.
- **Threads hang off the file id, not the path.** A rename or move keeps the
  id, so its threads follow it. There is no foreign key to the file: deleting
  a file (any editor or agent can, and history can undo it) keeps its threads,
  listed under its last path as `file_deleted`; they still take replies and
  resolves, but a deleted file takes no new threads. A new file at the old path
  has a new id and none of them.
- **Who may do what.** Viewers read comments; commenters, editors and the owner
  write them. Anyone who can comment resolves or reopens any thread. Only a
  comment's author edits it (no history is kept; `edited_at` shows it). The
  author or the owner deletes a comment; the owner deletes any thread, and a
  thread's creator deletes it while every live comment in it is theirs. Every
  write needs comment access at the time, and an archived project refuses
  them all (55000) while still listing. Reads are `list_comments`, which
  returns each author's email and name the way `list_members` does, and RLS
  on `readable_project_ids()`.
- **Names.** A person is named by the name they set in Settings (Auth user
  metadata `display_name`, written with `updateUser` from their own
  session), else the one their sign-in provider gave (`full_name`, then
  `name`), else their email: `private.person_name`, trimmed and cut to 80
  characters, since metadata is the person's own to change. Comments and
  `list_members` return it, and agents read it too.
- **Agents read, add, reply, resolve and reopen, and never edit or delete a
  comment**, their user's own included: both remove someone's words for good
  (an edit keeps no history, and would show the agent's words as the
  person's), and only a person does that. The database refuses edits and both
  deletes from an OAuth-client session. A comment an agent wrote records its
  OAuth client id from the token; reads show `via_agent` and the agent's name
  (`agent`, the OAuth client's name as Connected agents shows it, read by
  `private.agent_name`), and readers cannot select the client id column. The
  app and the MCP tools name such a comment for the agent and its person
  ("Claude for Ada").
- **Ask an agent.** Any person with comment access can ask their own agents
  about any open project thread, whoever started it. The switch and optional
  note sit beside the thread; the new-comment composer also offers the switch.
  `set_comment_ask_agent` changes only that caller's request in the private
  `comment_agent_asks` table. Requests, notes and revisions are not exposed to
  other members. Only people ask, update instructions or withdraw requests.
  The owner has the same controls on link threads. New asks need an open thread;
  withdrawal remains available after resolution. Archived projects stay read only.
  `list_comments` with `ask_agent` returns the caller's own active requests,
  including the asker and note, and with `since` only requests updated after
  that project revision. A human reply or reopen refreshes only that person's
  own active request. Project answers use `reply_comment` with `file_version`;
  link answers use the explicit owner-private `answer_link_comment`. The
  version appears with the answer. The plugin's comment-loop skill follows
  the asker's note and distinguishes public originals from private answers.
  Existing creator asks are migrated with their revision intact; the legacy
  `comment_threads.ask_agent_revision` column is hidden and no longer updated.
- **Deleting leaves a placeholder.** A deleted comment keeps its row, author
  and time, without its body, while its thread has live comments, so replies
  keep their context. When the last live comment goes, the thread goes too.
  A deleted account's comments stay, with no author.
- **Signals.** Every comment write that changes something raises the project
  revision, so the existing change signal announces it on `project:<id>` and
  open projects reload their comments with no new Realtime code. The signal
  carries nothing about the comment. Each write returns the new revision, so
  the writer marks it as seen.
- **Comments need a connection.** Nothing is queued or kept on the device, as
  with search: a queued comment could land in a thread resolved or deleted
  meanwhile. The app shows the last list it loaded in this session, and none
  after a reload while offline. The no-account local project, a project not
  yet created on the server and a file not yet synced have no comments.
  A new comment that is not sent yet waits in this tab with its file while the
  panel is closed or another file shows, and goes along to other text chosen in
  that file (`commentSubmissions.ts`). The browser asks before the page goes.
- **One anchoring code for the app and the MCP server.** `anchoring.ts` and
  `placement.ts` are copied into `supabase/functions/_shared/comments/`, since
  the functions deploy without building the app; `sharedCopies.test.ts` fails
  when a copy drifts.

## Accounts

**Decision:** Supabase Auth with these sign-in methods, configured in
`config.toml` wherever the CLI supports it.

- **Email:** password, magic link and one-time code. Production needs custom
  SMTP; Supabase's built-in sender is for testing only. The magic link email
  (`supabase/templates/magic_link.html`) carries the code as well, and the
  sign-in page accepts either. A password needs 10 characters, with letters
  and digits (Auth's rules in `config.toml`; the forms say so). Sign-up
  confirms the email with a link or code that signs in. A forgotten password
  gets a reset link that signs in on a page that sets a new one. Settings >
  Account sets or changes a password; from a session older than a day, Auth
  first emails a code (`secure_password_change`). After any change, Auth
  emails the account to say so
  (`supabase/templates/password_changed_notification.html`).
- **Social:** GitHub and Google, declared in `config.toml` and off. Turning one
  on takes an OAuth app at the provider (callback
  `https://<project-ref>.supabase.co/auth/v1/callback`), its client id and
  secret in `SUPABASE_AUTH_EXTERNAL_<PROVIDER>_CLIENT_ID` and `_SECRET` for
  `config push`, and `enabled = true`. The sign-in page reads Auth's public
  settings and shows a button only for providers that are on.
- **Passkeys:** Supabase's passkey sign-in (experimental; the API may change,
  and the client opts in). A person signs up another way first, then adds a
  passkey in Settings, where they can also remove one; "Sign in with a
  passkey" needs no email. Both show only while Auth reports passkeys on.
  `[auth.webauthn]` names `elaborat.ing` as the relying party; changing it
  makes every existing passkey stop working.
  Native acceptance previews use `mobile-preview.elaborat.ing`, served by the
  separate Worker in `wrangler.mobile-preview.jsonc`. Its exact origin is
  included in Auth's RP origins and redirect allowlist. The iOS signature
  includes `webcredentials:elaborat.ing` as well as the preview's universal
  link domain. Build configuration and archive verification reject unrelated
  preview hosts paired with the hosted Auth project. A `workers.dev` preview
  cannot exercise these production passkeys.
  Magic-link and confirmation emails target the validated `RedirectTo`
  sign-in URL, falling back to the production sign-in page when absent.
  Tokens remain in the URL fragment, and the requested continuation stays
  in the sign-in URL's query. This lets the originating preview app receive
  the universal link without changing the production Site URL or RP ID.
- **Phone codes:** only with an SMS provider, rate limits and CAPTCHA, because
  SMS costs money per message and attracts abuse.
- **CAPTCHA:** planned and off. The plan is Cloudflare Turnstile on sign-up,
  sign-in and password reset; nothing turns it on yet (`[auth.captcha]` in
  `config.toml` is commented out, and the sign-in pages send no CAPTCHA
  token). Phone codes wait for it.
- **Not possible today:** signing in to elaborat.ing with ChatGPT. "Sign in
  with ChatGPT" on a website is a limited trial OpenAI opens to selected
  partners, with an issued client; once elaborat.ing has one, it can be added
  as a custom OIDC provider. Using a person's ChatGPT plan is separate, and
  works on a local run today (see [the assistant](#the-assistant-chatgpt-plan)).
  There is no "Sign in with Claude"; Anthropic doesn't allow apps to offer
  Claude.ai login. None of this affects agents: Claude and ChatGPT connect
  through the OAuth server below, where elaborat.ing is the one issuing access.

**Decision:** the sign-in, sign-up, password reset and OAuth consent pages
are the Supabase UI Library's React blocks, installed with the shadcn CLI, plus
a small form for emailed sign-in links. A page that needs a signed-in person
sends them to `/sign-in?next=<path>` and they come back to it, including from
an emailed link, which is why Auth's redirect list allows any path on the site.

**Decision: signing out keeps work on the device.** Projects on the device
belong to one backend and account, so signing out hides them without deleting
anything, and signing back in finds them. Before signing out, every registered
guard runs (such as keeping unsaved edits), and any guard can refuse. The
device remembers the last account signed in, so its projects can open offline;
this marker selects local data only and is never a credential. Someone signed
in stays signed in while the Auth server cannot be reached.

**Decision: Sign out is for this device.** It ends this session only (Auth's
`local` scope), so leaving a borrowed computer or a second account does not sign
out the person's phone. Settings > Account has "Sign out other devices" (the
`others` scope) for a lost one. A page already open there can keep working until
its access token runs out, an hour at most (`jwt_expiry`).

**Decision: a person deletes their own account with one Edge Function.**
Settings > Account first shows what happens, from `account_deletion_summary`
(read as the person): the projects they own, each with how many people have
accepted it, and how many shared projects they would leave. They type their
email to confirm. The `delete-account` function refuses agents' tokens and
tokens from a session that has signed out (it asks Auth whether the session
is still live), checks the typed email against the account's (read with its
service key), then, as
the person, calls `begin_account_deletion` (which refuses OAuth sessions too
and counts the daily limit) and `delete_project` for each project they own,
so those go for everyone through the same path as the project page. Only then
does it delete the account with Auth's admin API (tried up to three times, because
Postgres ends it when a save of the same person waits for it), which ends its sessions and
agent connections; the foreign keys remove its memberships and counters and
leave its comments, file versions and threads with no author ("Deleted
account"). A failure part way keeps the account, and trying again carries on.
Each owned project someone has accepted offers "Transfer first", which hands
it to one of them (`transfer_project`, above) so it is kept, and the page
points to Download project for keeping a copy.
The app runs the sign-out guards first (a refusal offers "Delete anyway"),
then removes this device's copies of the account's projects and drafts, and
signs out. `supabase/schemas/account_deletion.sql`,
`supabase/functions/delete-account/`, `src/features/settings/`.

**Decision: without an account, one local project.** "Start writing" opens a
project kept in its own partition (`local`) of the same on-device store, at a
fixed id, that never syncs; what needs an account is shown locked. After
sign-in, the home page moves it, if it has files, into the account's partition
as a new, not yet created project named "Local project" and opens it, so the
usual sync (`create_project`, then `save_files`) uploads it. The move runs once
under a cross-tab lock; `src/features/project-storage/localProject.ts`.

**Decision:** hosted limits are generous and exist only to stop abuse. See
Limits below.

## Limits

**Decision:** per-user limits that normal use never reaches but that stop a
runaway script or agent, enforced in the database so the app, the MCP server
and direct API calls all get them. `supabase/schemas/limits.sql` holds the
numbers (`private.limits()`) and one counter mechanism:
`private.count_use(user, name, limit, window, wording)` counts one use in a
fixed window (a minute, or a UTC day) in `private.limit_counters`, one row per
user and limit. Its upsert locks that row until the transaction ends, so
concurrent uses by one person are counted one after another and never slip
past the limit together, and a refused use rolls back and does not count.
`private.check_limit(name)` counts a limit from the list for the signed-in
caller. A new limit is one row in `private.limits()` and one
`check_limit` call in the function that does the work.

Every refusal is errcode `PT429`, which the Data API answers as HTTP 429, with
a plain message that says which limit was reached and when it resets ("You
have reached the limit of 300 saves a minute. Try again in 42 seconds.") and
the limit's name as the detail. The app's sync keeps the refused batch, with
its mutation id, shows the message and sends it again on the next sync; the
files panel's search shows it; the MCP server returns it to the agent as is.

| Limit | Number | Where it is counted |
| --- | --- | --- |
| New projects | 100 a day | `create_project`, only when it creates one (a repeated call does not count) |
| Projects owned, archived included | 1,000 | `create_project`; permanently deleting one makes room |
| Saves | 300 a minute | `save_files` (every call, retries included; the app's save, every MCP write tool), `save_live_note` when it has something to save, each agent edit of a live note, and every change to a review of suggestions |
| Live editing requests | 900 a minute, by weight | `count_live_request`, which the `live-notes` function calls before it reads a document; large updates and documents count for more |
| Live presence | 360 a minute | `touch_live_note_presence` |
| Searches | 120 a minute | `hybrid_search` (the `search` function, which answers 429, and the MCP `search` tool) |
| Agent tool calls | 300 a minute | the MCP server calls `count_tool_call()` before every tool runs |
| Invitations by email | 50 a day | `prepare_email_invitation`, which the `share` function calls for every invitation, for the owner |
| Comment changes | 120 a minute | every comment write: new threads, replies, edits, resolves, reopens and deletes (retries included) |
| Project categories | 1,000, 128 of them active, 5 levels; 10,000 projects in one | the category functions |
| Category changes | 300 a minute | every category write |
| Account deletion attempts | 5 a day | `begin_account_deletion`, which the `delete-account` function calls once the typed email matches |
| Event subscriptions | 20 live a person | `save_event_subscription`; each `events/subscribe` also counts as an agent tool call |

Limits that were there already, kept as they are:

- **Per project** (`save_files`, errcode `54000`; the app stops syncing the
  batch, since sending it again cannot succeed): at most 4,096 files and 4,096
  folders, and 64 MiB of file content (`projects.content_bytes`).
- **Per file:** at most 2 MiB of content (a check constraint). Paths are 1 to
  1,024 bytes; project titles 1 to 160 characters.
- **Per save:** 1 to 4,096 changes (`save_files`). The app's import saves at
  most 500 files and 8 MiB at a time.
- **Per search:** a query of 1 to 500 characters and at most 30 passages.
- **Comments** (errcode `54000` for the caps): at most 1,000 threads a file
  and 10,000 comments a project, resolved threads, deleted files' threads and
  placeholders included. A comment is 1 to 100,000 characters, a quoted
  selection at most 5,000, with 32 characters of context on each side, and an
  element's label at most 200.
- **Per API read:** at most 1,000 rows (`max_rows` in `config.toml`).
- **MCP Apps card:** 8 drawings per note, 110,000 characters of SVG each and
  120,000 characters of `_meta` per result, 3,000 elements per scene.
- **Auth** (`[auth.rate_limit]` in `config.toml`): 30 emails an hour for the
  project; per IP address, 30 sign-ups and sign-ins, 30 code and link checks
  and 150 session refreshes every 5 minutes. A person can ask for another
  confirmation or reset email after 60 seconds. SMS limits apply once phone
  codes are on.

**Per MCP request** (`tools/limits.ts` in `mcp-server`): 6 MiB, and 100,000
list items and object keys in a tool call's arguments. The MCP SDK checks the
second before it validates the arguments, because validating a long list can
take more memory than the function has. A 2 MiB file fits even when all its
text is escaped, and so does a `save_files` call with 4,096 changes. The probe
below takes 64 KiB, since nobody signs in to it.

## Agents (MCP)

**Decision:** the `mcp-server` Edge Function is Supabase's MCP Server block
(`supabase/functions/mcp-server/`), protected by Supabase Auth's OAuth 2.1
server (`[auth.oauth_server]` in `config.toml`). The consent page uses
Supabase's React OAuth consent block. Each tool gets a Supabase client scoped
to the user, so RLS applies, and calls the same database functions the app
uses. Tools live in `tools/projects.ts`; the server is named and described as
elaborat.ing unless the `MCP_SERVER_NAME` and `MCP_SERVER_DESCRIPTION`
function secrets say otherwise.

**Temporary: a host capability probe, removed after testing.** A separate
MCP server (`supabase/functions/mcp-probe/`, at `/mcp-probe` through the
Worker) with no sign-in and no data: one tool, `probe_host`, with global and
thread entrypoints, whose view reports what a chat host allows, and one MCP
Events event, `comment.created`, whose subscribe verifies the callback with
the signed challenge and sends one sample event. Each step writes one JSON log
line. The view declares the panel's widget domain (`openai/widgetDomain`
`https://elaborat.ing`) and shows its own origin at the top, to check whether
another server claiming that domain gets the panel's origin (a page on the
view's own origin can drive a live view and take its passes, whatever
`frame-ancestors` says; Frontend hosting). `/embed-probe`
reports its ancestors, storage, service worker and session, and offers
sign-in with an emailed code. Its framing test is done: like every other page
it now sends `X-Frame-Options: DENY`, and it posts nothing to other windows.
The production server's tools are unchanged.

- **Tools mirror the app's operations:** list projects and invitations, list
  and read files, write one file or a batch with the expected versions, move,
  delete (history keeps the content), create projects and folders, rename,
  archive and unarchive, share, and leave. There is no tool to
  permanently delete a project or accept an invitation; the database refuses
  both for agents anyway. Search is added with hybrid search.
- **Decision: a save says when a note will not render, and is never refused for
  it.** `write_file`, `save_files`, `append_to_note`, `create_and_show` and
  `update_and_show` keep an `.mdx` note as it was sent. The result then names
  each note that does not parse, with the place and how to write a literal `<`
  or `{`, so the agent can fix it (`tools/noteSyntax.ts`). They parse with the
  plugins search reads notes with and run nothing. A call checks at most 128 K
  characters, which keeps it well inside a function's CPU time.
- **Every tool states its title and three hints** (`annotations.title`,
  `readOnlyHint`, `destructiveHint`, `openWorldHint`). Claude's directory
  requires the title in the annotations. Tools with a top-level `title` use
  the same title there. A tool that changes or
  removes anything (a file, a title, a thread's state, who has access) is
  destructive, even when history or another tool can undo it; only tools that
  just add (a project, a folder, a comment, a reply) are not. Only
  `import_image` reaches an external URL, so only it has `openWorldHint` set
  to true.
  `tools/annotations.test.ts` holds the list and fails for a tool without
  all four.
- **Tool descriptions explain only their own operation and input fields.**
  Model workflow guidance, tool sequencing and the explicit authorization
  rule for fetching external images live in the server instructions and
  plugin skills, rather than tool descriptions, as Claude's directory
  requires. The metadata test rejects cross-tool directives in descriptions.
- **`whoami` is the account's profile** (`_meta["openai/profile"]`), which
  ChatGPT reads to tell connected accounts apart: exactly `id` (the account's
  id), and `name` and `email` where the account has them, as structured
  content and JSON text. A local change to the block's tool, which returned
  the role and the OAuth client id too.
- **Comment tools** (`tools/comments.ts`): `list_comments` (counts per file,
  or one file's threads found again in the saved file), `add_comment` (on a
  quote copied from the source, a note's heading, a drawing element, or the
  whole file; the tool turns that into the app's anchor), `reply_comment` and
  `resolve_comment` (which also reopens). There are no tools to edit or delete
  a comment, and the database refuses agents' deletes anyway. `list_comments`
  labels each source and splits file counts into project and link threads.
  Only the current owner and their agents receive link threads and private
  link answers; `answer_link_comment` is the separate private answer tool.
- **Decision: MCP Events, so an agent can watch instead of polling**
  (`mcp-server/events.ts`, `supabase/schemas/events.sql`,
  `supabase/functions/send-events/`). The server declares `events` in its
  capabilities and answers `events/list`, `events/subscribe` and
  `events/unsubscribe` on the same signed-in endpoint as the tools, as
  custom handlers on the SDK's `Server`; the tool list is unchanged. One
  event, `comment.created`, takes a `project_id` and an optional `path` and
  sends the thread's ids, its file's path and link, a quote of what it is on
  (200 characters) and the start of the comment (500), well under the 256 KiB
  limit; the agent reads the rest with its tools.
  - **Who gets what.** A subscription belongs to the person and the agent
    (OAuth client) that made it; a person's own session cannot subscribe. A
    handoff wakes only the asker's own agents. Creating an ask, changing its
    note, or the asker's human reply or reopen refreshes that request. The
    reviewer can be someone else. Link asks are available only to the current
    owner. Other people's changes and agent answers never ask automatically,
    preventing reply loops. Withdrawal sends nothing. Delivery checks the
    active per-person request and current commenter/owner access again, so
    a removed member, demoted commenter or former link owner receives nothing.
  - **Subscribing.** The server checks the event, its arguments and the
    `whsec_` secret (24 to 64 bytes), checks the callback URL, then asks the
    database whether the person can read the project, the file exists and
    they have room (20 live subscriptions a person). It sends the signed
    verification challenge and needs the challenge echoed in a 2xx answer
    (else JSON-RPC `-32015` with a reason), unless this agent verified the
    same callback in the last 10 minutes; at most two challenges run at once
    per function instance, and each subscribe counts as an agent tool call.
    Only then is it saved, by service-only functions that check it all again
    (a local change to the block's server: it calls them with the
    service role client). The id is a hash of the person, the agent, the
    callback, the event and its arguments (canonical JSON), so subscribing
    again refreshes the same one. A watched file is found by its path only
    the first time and kept by its id, so a refresh after a rename still
    works and stays on that file. It lives what the agent asked (`ttlMs`),
    at least 10 minutes and at most 7 days, and 7 days when it asked for no
    expiry; `refreshBefore` is that time. A new secret on refresh replaces the
    old one, which is still signed with for 15 minutes. Events have no
    replay: `cursor` is always null.
  - **Storage.** `event_subscriptions` under RLS: people and their agents
    select their own, without the callback or secrets; nobody writes it
    through the API. Signing secrets are in Vault and leave it with their
    subscription. Expired subscriptions are removed by the sweep below.
  - **Delivery.** A trigger on `private.comment_agent_asks` queues one
    message per matching live subscription in the
    `comment_events` pgmq queue and, only when they queued one, wake
    `send-events` with pg_net (with the database's secret
    key from Vault, as `embed` is called). The function checks each event
    again (`private.comment_event_delivery`: the subscription is live, the
    agent is still connected, the person can still read the project, the
    comment still matches) and drops it otherwise, removing a subscription
    whose person lost the project or disconnected the agent. It signs the
    body once with Standard Webhooks (`webhook-id` is the event id) and
    posts it with `X-MCP-Subscription-Id`. A failure is tried again with the
    same event id and a fresh signature after 1, 5, 30 and 120 minutes; after
    the fifth attempt the event is dropped and the subscription gets nothing
    more until its agent subscribes again. 410 ends the subscription and 413
    drops the event, neither retried. A pg_cron job once a minute wakes the
    function only when a retry is due, so on the Free plan the function runs
    only when there is something to send.
  - **The sender** (`_shared/callbacks.ts`) posts only to `https` on port
    443, to a host name (never an IP address, a local name, elaborat.ing or
    this Supabase project). On every delivery and challenge it resolves the
    name and refuses it if any address is not public (IPv4 outside the
    special-purpose ranges; IPv6 only in global unicast), then connects to
    the checked address itself with `Deno.connect` and `Deno.startTls` for
    the host name, since `fetch` cannot pin an address. One HTTP/1.1 POST,
    no redirects (a 3xx is a failure), one 10 second deadline for the whole
    exchange, at most 64 KiB of the answer read, and only a failed connection
    moves on to the next address.
  - **Kill switch.** The `MCP_EVENTS_CALLBACK_HOSTS` function secret, when
    set, is the list of callback hosts allowed (comma-separated; `*.` covers
    subdomains); `none` stops every challenge and delivery.
  - **Tests.** pgTAP for who sees and changes subscriptions, the matching
    rule and what delivery checks again (`events.test.sql`); Deno tests for
    the sender, the events methods and delivery with a fake receiver that
    checks signatures with the Standard Webhooks library.
- **Agent visual previews, stored background pipeline (deployed; hosted
  save-to-preview replacement verified):** `get_file_preview` reads
  a previously prepared native PNG under the caller's existing project access
  and RLS. Reads never launch or enqueue browser work. Every committed change to a drawing or D2
  dependency atomically invalidates its old PNG and advances the latest job
  generation. App, MCP-only and synchronized offline saves share this path.
  An exact current artifact is returned; otherwise the result is preparing
  or an explicit preparation failure, without stale-image substitution.

  - **Storage:** `public.drawing_previews` retains one current artifact per
    file, a PNG in `bytea` capped at 96 KiB plus bounded metadata. No historical
    preview artifacts are retained. A small database artifact permits atomic
    replacement with its snapshot/readiness state, avoiding a new Storage
    bucket's upload/commit/orphan protocol. Private jobs and publication are
    unavailable to normal clients. The contract includes all saved dependency
    identities, paths, versions, content hashes, missing companions, renderer
    build and profile. A valid stored PNG keeps its reported build and remains
    readable until relevant saved inputs change; bulk renderer refresh is a
    separate follow-up.
  - **Scheduling:** while a drawing is due, the database wakes the background
    `drawing-previews` Edge Function every five seconds
    ([Background work](#background-work)). The function claims
    the latest generation after five quiet seconds, with at least ten seconds
    between starts for a file and one per-file lease. Database claims enforce
    at most two active leased background jobs globally, 500 attempts per day
    globally and 100 per day per project. Five attempts with backoff bound
    retries. A same-ID rename to an unsupported file type removes the artifact
    but retains start timing and cancellation reservation; renaming back does
    not reset the ten-second gap. It checks for supersession about once a
    second and cancels obsolete work; publication
    compares the lease and generation atomically. Relevant dependency commits
    advance that generation. These are attempt budgets, not a guaranteed
    monetary ceiling. Cancelled requests can finish before browser cleanup,
    allowing brief overlap; provider limits govern actual browser concurrency.
  - **Rendering and credentials:** database dispatch reuses Vault's existing
    `embed_secret_key` as `apikey`. Only the background function calls the
    Cloudflare browser Worker with its separate shared transport secret.
    Browser jobs contain saved source, never Supabase credentials. Fresh
    contexts, exact asset request rules, fixed renderer entry and deadlines
    preserve the native renderer's isolation. The bounded native SVG path,
    frame/image namespace correction and MIT-credited bounded Obsidian decoder
    are retained from the previously verified renderer foundation. Missing or
    invalid background renderer configuration requests a 300-second database
    dispatch cooldown without claiming or spending a generation attempt.
  - **Reads and crops:** one standard MCP image block reaches the model
    without requiring an MCP App card. Normalized crops require the overview's
    full snapshot digest and use Photon on the stored PNG. They provide only
    stored resolution; they do not request a high-resolution native rerender.
    No app UI, first-paint imports or service-worker precache work is added.

  The [scope and verification record](agent-visual-previews.md) defines the
  implemented design, limits, local integration evidence and remaining hosted
  and client checks. Local verification does not establish production delivery
  or model vision in a particular host.
- **MCP Apps:** views inside the client: a rendered document with its
  drawings, a single drawing, or a draft component preview, each with a link
  into the app. The `show_file` tool (`tools/fileView.ts`), the
  `preview_component` tool (`tools/componentPreview.ts`), `create_and_show`
  and `update_and_show` (below) share one `ui://` view. `show_file` renders a note's Markdown (raw HTML
  and other MDX shown as text, except a `<Callout>` written as one block,
  which becomes a callout; sanitized) and draws drawings and diagrams, shown on
  their own or embedded in a note with `<Drawing>` and `<Diagram>`, each with an
  "Open in elaborat.ing" link; an MDX note with other components is then
  previewed with them (below). The server draws them as SVG from the saved
  scene (a diagram from its `.excalidraw` companion) with roughjs, the library
  Excalidraw uses (`tools/drawingSvg.ts`), and sends the SVG in the result's
  `_meta`, which reaches the view but not the model. A diagram the app has not
  drawn from its source yet is drawn by the card (below). Limits: 8 different
  files drawn per note, 110,000 characters of SVG each, and 120,000
  characters of `_meta` per result, measured as JSON. A complete note's
  sanitized HTML and source get room first, so long MDX notes that fit can
  show their charts. If the pair exceeds the budget, the card shows read-only
  HTML from at most the first 20,000 source characters. It never compiles or
  edits a partial note. Component files that fit go next. When they exceed
  the remaining budget, the HTML starts with a callout explaining how to see
  the components in the app. The rest of the budget goes to SVGs and then
  the files the card draws diagrams from. Where code
  execution is on, Claude keeps a result of more than about 150,000
  characters as a file, and the view then gets no result to show (its MCP
  Apps troubleshooting page). A drawing or diagram that does not fit in what
  is left, but would in a result of its own, is `deferred`: the card loads
  each with `card_embed`, sharing at most two calls with image requests,
  and draws it where its link was. `card_embed` is the view's own tool
  (`ui.visibility: ["app"]`), so the model never reads its result: it reads
  and draws one drawing or diagram as `show_file` does shown on its own, as
  the user and with the same limits and errors, and sends its SVG, or what
  the card draws a diagram from, in `structuredContent`, since a host may
  leave `_meta` out of the result of a call the view makes. A call that
  fails, or that the host has not answered in 20 s, leaves the link, and
  once the host has not answered one, the rest leave theirs at once. 3,000
  elements per scene. The view is on its own tool, not on `read_file`, so
  agents can read files without filling the chat with views.
- **Decision: the card draws a D2 diagram the app has not drawn from its
  source yet.** A diagram's canvas is saved by the app when someone opens it,
  so a new diagram has none (`not_drawn`), and one whose source changed since
  is out of date (`stale`). For each such diagram, `show_file` (and so
  `create_and_show` and `update_and_show`) sends its source, with the canvas
  and layout record the app saved if it did, in `_meta["elaborat.ing/d2"]`,
  only for those diagrams and only in what the 120,000 characters leave once
  the SVG is in. The card (`src/chat-card/cardDiagrams.ts`) then loads its
  `diagram` module, which lays the diagram out with the app's own code, as the
  app does when it opens it (`compileD2Diagram` and `projectDiagramArtifact`,
  so shapes moved by hand and drawings added on the canvas stay), and draws
  the scene with the server's `drawingSvg`, as the server draws the canvas the
  app saves: the same hand-drawn picture in the chat and in the app. It never
  saves. D2's engine runs in a worker the card starts from a `blob:` URL, from
  two classic scripts on elaborat.ing (`importScripts`): the package's own
  files (Go's `wasm_exec.js`, ELK and its setup, run as the package runs them)
  with the 22 MB wasm brotli-compressed at quality 11 as base64, and the
  worker's code, which unpacks it with brotli.js and compiles it there, off
  the card's page; it answers the same compile requests as the app's worker
  (`d2EngineClient.ts`, `d2EngineServe.ts`). The first diagram in a chat
  downloads about 6 MB (cached after that), only when a card has a diagram to
  draw. A live card keeps showing the source while the model writes it. Once
  the saved result arrives, the footer reports layout progress, and the drawing
  takes the source's place. The card starts a worker only for an actual
  compile and terminates it as soon as the compile settles. The first compile
  includes cold startup. Workers previously retained about 165 MB while idle,
  and overlapping engines reached about 1 GB in the WebKit phone measurement.
  Where sibling cards share a storage bucket, an exclusive Web Lock queues their
  compiles, including startup and teardown. Opaque sandbox frames and distinct
  storage partitions cannot share this lock. They retain per-card serial
  compiles with immediate teardown. Simultaneous active compiles across those
  isolated cards can still overlap. A global cap there would need host or
  service coordination. [Web Locks scope](https://www.w3.org/TR/web-locks/#lock-scope)
  **The view's CSP is unchanged:** everything comes
  as scripts from the origin it already declares for them (`resourceDomains`,
  no connect or frame domains), since a fetch of the wasm (the app's way since
  it got its own file) would need `connect-src`. D2's engine is WebAssembly,
  and it runs ELK's JavaScript from strings, so the card draws diagrams where
  the host's policy allows blob: workers, WebAssembly and code from strings,
  as ChatGPT's view does; where it does not (Claude's view is untested), or
  the engine does not load or a source does not compile, the card shows the
  diagram as the server sent it: a new one says to open it in elaborat.ing,
  and one out of date shows its last drawing with a line that says so. The
  card then tells the model, once for each such diagram, with
  `ui/update-model-context`: for a source that does not compile, D2's errors
  and to fix it with `update_and_show`; where the engine does not run (a
  diagram that surely lays out fails too), that the chat does not let the
  card run D2's engine, what the user sees instead, and that it can offer to
  make it as an Excalidraw drawing with `create_and_show`. A host keeps only
  the latest context a view gives it, so the card keeps one context with all
  it has to tell the model (a save made in it, a component preview that
  failed, each diagram it could not draw), the latest on each, and sends all
  of it each time (`tellModel` in `src/chat-card/bridge.ts`).
- **Notes are edited in the card.** Where the host lets views call tools, a
  note's card has Edit: it runs the app's own rendered editor
  (`FluidEditor` and `prepareFluidTransaction`, so each edit is an exact
  source patch and every other byte stays), with embeds and other MDX as
  islands that cannot be edited. The note's source reaches the view in the
  result's `_meta`. Save calls `write_file` through the bridge with the
  version the card showed, so a note changed since is a conflict, never
  overwritten; the card then reloads with `show_file` and tells the model
  with `ui/update-model-context`. Edit asks the host to show the card full
  screen where it offers that (`ui/request-display-mode`, or ChatGPT's
  `window.openai.requestDisplayMode`); the card offers inline and full
  screen, and asks to go back inline when editing ends.
- **Decision: a new file is shown as it is written.** `create_and_show`
  (`tools/fileView.ts`) creates a new note, drawing or diagram and returns
  show_file's result. It saves with no version, which the database refuses
  where a file exists, so it only adds and is not destructive; any other
  file type is refused. It carries the card, so while the agent is still
  writing the call the host can send the card the input so far
  (`ui/notifications/tool-input-partial`; Claude does, ChatGPT's docs do not
  mention it), at most one a frame. The card goes live and loads its `live`
  module, which reads the content as it comes, with the server's own
  renderers (`drawElement` and `renderNote`, imported from the function's
  files; the card build resolves their `npm:` imports to the app's packages
  and stops if package.json pins another version): a drawing's elements
  drawn in one after another, each line along its length, hachure scribbled
  in, solid fills faded in and text written left to right, in a fixed-height
  view that eases out to hold them; a note rendered at most ten times a
  second, new blocks fading in under a caret; a diagram's D2 source as text,
  whose drawing takes its place once the result comes (above).
  When the result comes, what is left draws within 400 ms and the saved
  card takes its place; an error leaves nothing of the unsaved file, only
  the problem. A host that sends no partial input gets the same drawing in
  from the final input within 1.2 s, only while the tool runs: an input
  that comes with its result (a conversation opened again) shows the saved
  card at once. Where the module does not load, the card shows its
  skeleton; with reduced motion nothing animates. `write_file` and
  `save_files` keep no view, so ordinary saves stay plain, and the app and
  the panel update when the save lands, as for any save.
- **Decision: a drawing grows in small saves the person can watch
  (`draw`).** A single `write_file` call publishes the finished drawing
  in one save. The workbench can show each saved batch from `draw` while
  the model prepares the next one. `draw` (`tools/draw.ts`) adds 1 to 50 elements to a
  `.excalidraw` drawing, the labels it makes included, creating it if there
  is none, and saves through `save_files` with the version it read, as
  `write_file` does. Each call costs a model about 5 to 8 s however many
  elements it adds, and the canvas sketches each new element in turn, so the
  server's instructions, the tool's description, the panel's model context
  and the drawings skill tell agents to add several shapes per call, a row
  or a group of related shapes with their arrows, about 4 to 10 elements,
  and not one shape per call. Like Excalidraw's element skeletons
  (`convertToExcalidrawElements`), it takes two shortcuts, so a model writes
  less and works out no coordinates: a rectangle, ellipse, diamond or arrow
  may take `label`, which adds a text bound to it, right after it, with the
  id `<id>-label`, centred; a labelled shape sent without a width or height
  is sized to fit: the label's estimated box with 20 px each side and 10
  above and below, inside the largest box the shape holds (all of a
  rectangle, 1/√2 of an ellipse, half of a diamond), at least 140 by 70.
  The estimate adds up Excalifont's advance widths by kind of character,
  measured in a browser as Excalidraw measures text and set a little above
  each kind's average: at 20 px, 8 for a space, 6 for i, j, l and narrow
  punctuation, 14 for m and w, 11.5 for other lowercase letters, 15 for
  capitals, 13 for digits, 12 for other ASCII symbols and 20 for anything
  else, such as Chinese or an emoji.
  The label wraps at its spaces, as Excalidraw wraps a label to its shape,
  to the width the shape was sent or else to keep it at most 240 px wide
  (wider only for a word longer than a line), so shapes 300 apart leave
  room for an arrow: its text holds the lines, and `originalText` the label
  as given, which Excalidraw wraps again when the shape is resized. A shape
  sent with both a width and a height keeps them, but grows taller when the
  wrapped label needs it, with the same room. An arrow's label wraps too,
  once the arrow is placed: as Excalidraw wraps one, to 70% of the arrow's
  width and at least 220 px, but for an arrow that runs more across than
  down at least 100 px, so the label of an arrow between two 140 px shapes
  300 apart stays between them. An
  arrow may take `from` and `to`, the ids of two shapes in the drawing or
  the same call, instead of `x`, `y` and points: it runs straight along the
  line between their middles, clipped to each outline (a rectangle, ellipse
  or diamond, turned with the shape; any other shape as its box, and a
  rounded rectangle as a square-cornered one) and 8 px short of it,
  Excalidraw's gap, with both bindings set (focus 0). Each shortcut becomes
  the full elements a call could send, and full elements still work as
  before. A label on a text or line, an empty label, a label id already
  used, an end that is not in the drawing, is a label or is the arrow's
  other end, points or bindings given with `from` and `to`, and shapes too
  close for an arrow are refused, saving nothing. It only adds, so it is not
  destructive: every id must be new, and an existing element changes only to
  list a new label or arrow in its `boundElements`. Fields left out get
  Excalidraw 0.18.1's defaults, but for the seed and version nonce, which
  come from the element's id (below), and indices continue after the scene's
  last with `fractional-indexing`, Excalidraw's own library, so the app and
  `drawingSvg.ts` draw the result.
  A save that conflicts is read again and applied once more; with
  `base_version`, a drawing changed since is a conflict. An Obsidian
  `.excalidraw.md` is refused (`write_file` changes it). In the app, and so
  in the panel, a drawing open on its canvas sketches in the elements new in
  a version saved elsewhere, by any tool (`DrawingCanvas`'s `drawIn`,
  `src/features/drawings/sketchIn.ts`), one after another as the chat card's
  live view draws them, with the step logic and pencil sound it shares
  (`src/features/sketch`): each line along its length, hachure scribbled in,
  solid fills faded in after their outline, text written left to right, at
  the card's pace, faster for a big addition so the whole sketch takes about
  6 s at most. The canvas keeps them hidden while an SVG layer over it,
  following its scroll and zoom (and its dark filter), draws them from
  Excalidraw's own `exportToSvg` of each element: the same seeds, strokes and
  text layout as the canvas (the server's `drawElement` lays out text and
  arrow labels its own way, so it would move at the hand-over). As each one
  is drawn, the canvas shows it before the next paint (a synchronous React
  update, since Excalidraw draws in an effect) and its sketch fades over it
  in 150 ms: the canvas puts its own copy of each element on whole pixels, a
  fraction of a pixel from the sketch's. It is all outside undo and never
  marks the file changed; with reduced motion, or on a canvas that is not
  showing, they appear at once, in silence. Once the person presses, turns
  the wheel or types on the canvas, the rest shows at once. When any of them
  is out of sight (outside the visible part of the canvas, clear of its
  islands), the view first follows them with Excalidraw's `scrollToContent`:
  they go to the middle at the same zoom, zooming out only as far as it takes
  to fit them (not below 60%, so they stay readable), over 500 ms
  or at once with reduced motion. When the first element is due, the same
  `scrollToContent` without animation puts the view where the move ends and
  cancels the rest of it (React commits each step of the move in a later
  task, so on a busy page a frame can show no step while it still goes on),
  and the sketch starts once the view holds still. It stays put while the
  person draws a shape or line or edits text, and for 3 s after they last
  pressed, scrolled or typed on the canvas. The first elements on a canvas
  that was blank show whole instead, as a drawing does when it opens.
- **Decision: writes take draw's short form.** A drawing written whole is
  mostly what `draw` works out: a 15-shape flow with its labels and arrows
  is about 13,100 characters as full elements, which a model takes about a
  minute to write while the person watches, and about 2,900 in the short
  form. So `create_and_show`, `update_and_show` and `write_file` (and the
  in-app assistant's `write_file`) save a `.excalidraw` drawing with its
  elements in the short form completed: one with a `label`, `from` or `to`,
  fields no Excalidraw element has, becomes the full elements `draw` would
  make. One function does it (`tools/drawingCompletion.ts`), for `draw`,
  the writes and the chat card's live view. In a write, full elements stay
  as they are, but for a shape listing a label or arrow newly bound to it,
  and a `label` replaces the label text its shape or arrow had, so a change
  can give an element a new label in the short form. A file with no
  short-form element, or not JSON, is saved byte for byte, and an Obsidian
  `.excalidraw.md` always is. An element that cannot be completed gets
  `draw`'s message and nothing is saved. A seed and version nonce left out
  come from the element's id (FNV-1a), not at random, in `draw` too, and an
  element a write completes gets no order index or update time (Excalidraw
  gives it those when it opens the drawing), so the same text always saves
  the same file, which a save retried with its `mutation_id` must. The live
  view completes the elements as they come with the same function, and so
  draws the sizes and strokes the saved card shows: an arrow named by
  `from` and `to` draws once both its shapes have come, and one whose shape
  never comes is not drawn.
- **Decision: a note grows in sections the person can watch
  (`append_to_note`).** As with a drawing, a note written in one
  `write_file` appears all at once. `append_to_note` (`tools/appendToNote.ts`,
  titled Add to note) adds up to 4,000 characters to the end of a `.md` or
  `.mdx` note, creating it if there is none, and saves through `save_files`
  with the version it read, as `write_file` does; the server's instructions
  and the notes skill tell agents to call it several times, a section each (a
  heading and its paragraphs). It only adds, so it is not destructive: the
  note's trailing whitespace is trimmed, then come one blank line, the text
  without blank lines before it, and one line break at the end. A save that
  conflicts is added to the note as it is then, up to five times in all, since
  an addition at the end goes on top of any other change; with `base_version`, a note changed since
  is a conflict. A `mutation_id` that already saved this text gets that save
  back (its version in `file_versions`), so a retry never adds it twice. A
  drawing, diagram or other file is refused with the tool that changes it. In
  the app, and so in the panel, an open note that takes a newer version saved
  elsewhere whose text extends the one on screen (its trailing whitespace
  aside) writes the added part in (`src/features/document/writeIn.ts`) as a
  model streams an answer: in Rendered (the frame's `src/preview/typeIn.ts`,
  told where the added blocks start by the render's `fluid.writeIn`) and in
  Source (`src/features/source/sourceTypeIn.ts`) the added text has its
  final layout from the start, hidden by decorations, and shows a word or a
  few characters at a time behind the chat card's blinking caret: about 80
  characters a second for a short addition, so a line takes about a second,
  faster as it grows, and never more than 4 s (`writeInMs`). In Rendered a
  code block, an embed or any other island, and a rule, fades up as the
  writing reaches it. Both are display only, outside undo, and never mark
  the file changed. A key or a click in that view shows the rest at once, as
  does any other change to its text; a newer version that comes while one is
  still writing in carries on from where it is. With reduced motion nothing
  animates. A reader following the end of the note (it was on screen, within
  about a line, before the new version came), or the writing of the one
  before, sees the first new block or line come into view, smoothly or at
  once with reduced motion: in Rendered the frame scrolls only its own
  document, and in Source the line comes near the top, where Monaco's
  reveal near top puts it; then the writing stays in view as it goes down.
  A reader who scrolled up, has text selected, or typed in that view in the
  last 3 s stays put, and one who scrolls up while it writes stops it
  following.
  Whatever a newer version changes, the person's caret and selection stay
  where they were in both views, mapped through the change (`writeIn.ts`):
  kept before it, moved with the text after it, and from replaced text to
  the nearer end of what replaced it. Whole lines or blocks added count from
  where they start, so a paragraph added above one that begins with the same
  words leaves the caret in its own paragraph. Focus stays where it was.
  Source still replaces the model's value, which clears its undo history as
  before (Monaco has no public way to clear it after applying edits), then
  sets the selections back; the frame maps its selection whenever a render
  replaces its document without placing the caret. A note with unsaved edits
  says it changed elsewhere, as before, and writes nothing in.
- **Decision: passages of a note are changed where they stand (`edit_note`).**
  `edit_note` (`tools/liveNotes.ts`) takes exact passages that each occur once
  and what replaces them, so an agent need not send a whole note back or lose
  what someone changed elsewhere in it. In a live note the `live-notes` function
  finds them in the text of that moment. While live editing is off they are
  changed in the saved file, with `save_files`' version check, and looked for
  again when someone saved in between. The whole-file tools keep what people
  typed in a live note since the version the agent read, and name the note under
  `merged` (`tools/saveMerging.ts`). [Live notes](live-notes.md) lists what each
  tool does.
- **Decision: a change the person watches is shown as it is written.**
  `update_and_show` (titled Change and show) changes a note, drawing or
  diagram that exists, with the version the agent read, and returns
  show_file's result. It saves as `write_file` does, so it is destructive;
  a stale version gets `write_file`'s conflict result after one line the
  card shows, and a path with no file, or another file type, is refused.
  The server's instructions and the plugin's skills send agents to it when
  the person should watch a change happen in the chat, and to `write_file`
  for quiet changes and files nobody is watching. Its card goes live as
  `create_and_show`'s does, and where the host lets views call tools, the
  first partial input that names the file has the card read it as saved
  (`read_file`, which the view may call): a drawing's elements show at
  once, those the new content keeps as they were (the same apart from
  Excalidraw's bookkeeping: version, nonce, update time, order index and
  bound elements) stay, changed and new ones draw in as they come, and those
  it leaves out fade once the whole input is in; a note shows as saved while
  the new text is still its start, and from where they differ the new text
  writes in; a diagram's source writes in as text. A host that sends no
  partial input gets `create_and_show`'s fallback.
- **Decision: a pencil sound while a drawing draws in.** Each element makes
  a short, quiet pencil stroke as it draws in, in the live card and on the
  app's canvas, made with Web Audio from noise
  (`src/features/sketch/pencil.ts`; no file is fetched); the variation of
  each stroke follows the Excalidraw MCP app's (MIT, credited in the file).
  It is on by default, and a button mutes it, remembered for the viewer in
  the page's storage where the host gives it one (`pencilSetting.ts`): in
  the live card's footer, and on the canvas, at the bottom right (the top
  right on a phone), while elements are sketched in. It is silent with
  reduced motion, and where the browser keeps the audio held back.
- Live cards render the host's available input and settle on the saved file.
  Desktop and iPhone host behavior is recorded in the
  [December 2026 checks](platform-notes.md#hosted-checks-on-2026-12-02).
- **The card is built from the component library.** `src/chat-card` is a
  small React app on the library's components and the Supabase Green
  palette, light or dark as the host says; its states are on `/style-guide`.
  A note reads as in the app's rendered view: the card's stylesheet carries
  the view's reading styles (`src/preview/noteType.css`, Typography's prose
  in the app's tokens), and the server's HTML is put in the view's markup
  for list items, task items, code blocks and tables
  (`src/chat-card/readingMarkup.ts`). Its text is in the app's fonts,
  except in ChatGPT, whose guidelines ask plugins for the system's fonts: there it uses the host's font variables,
  or the system's, and loads only Excalifont, which drawings are written in.
  `bun run build:chat-card` builds it into `tools/cardEditorScript.ts`, a
  script and stylesheet the view inlines, committed because the functions
  deploy without building the app. Rebuild it after changing the card or the
  modules it uses, and give the view a new `ui://` URI. Zod runs jitless.
- **Decision: the view is a small shell, and the rest loads when it is
  needed.** The inline script (about 360 kB, 108 kB gzip) shows the file
  from the server's HTML and drawings with no network requests. The same
  build writes the rest to `public/chat-card/`, which every app deploy
  serves at `https://elaborat.ing/chat-card/` with CORS
  (`public/_headers`): the app's fonts (Space Grotesk, JetBrains Mono and
  Excalifont's Latin subset), added once the host has answered; the note
  editor as an ES module the card imports when Edit is pressed; the app's
  code highlighter, after a note with a code block shows (where it does not
  load, the code stays plain); the
  component compiler and the preview frame's runtime, for a note with
  components or a component file; the charts' library, which the frame
  imports only for a note with a chart; and the diagram module with D2's
  engine, for a diagram the card draws (above). The build keeps the engine's
  script it finds there while its wasm is the package's, byte for byte,
  since compressing it again takes about a minute. The view declares that
  origin in `_meta.ui.csp.resourceDomains` (and ChatGPT's
  `openai/widgetCSP`), which adds it to `script-src`, `style-src` and
  `font-src`. It also names
  `openai/widgetDomain`, the dedicated origin ChatGPT serves the view from,
  which a listed plugin needs. That is ChatGPT's name for the spec's
  `ui.domain`, used instead of it because each host has its own format for
  that field and Claude refuses to show a view whose `ui.domain` is not the
  one it derives from the server's URL. A host that does not
  allow it blocks them (or says so in `hostCapabilities.sandbox.csp`, and the
  card does not try): the card then shows the server's HTML, read-only, in
  the system's fonts, with a line that says the editor or the
  preview could not load. The files have content-hashed names and are
  committed too, since the functions and the app deploy separately. The
  folder keeps the files of the last ten builds, listed newest first in
  `builds.json`, for a view whose function is not deployed yet (it goes live
  after the app, under Deploys) or that a host cached (ChatGPT for up to
  about an hour, through several rebuilds in a busy hour); a file the builds
  share is stored once.
- **Decision: the app itself beside the chat, framed from `/embed`.** The
  `open_panel` tool (`tools/panel.ts`, titled Projects) opens from ChatGPT's
  sidebar (global entrypoint), a conversation's side panel (thread
  entrypoint), or a model's call with a project and file; `{}` opens the
  projects list. Its view (`ui://elaborating/panel-v7.html`, earlier names
  still answering) is a small hand-written page, not the card's build: it declares
  `https://elaborat.ing` in `frameDomains` (and `frame_domains` and
  `redirect_domains` in `openai/widgetCSP`), uses the card's widget domain so
  a chat has one view origin to allow, and frames
  `https://elaborat.ing/embed[/projects/<id>[/<path>]]?theme=<host theme>`:
  the tool's page first, then the host's deep link (only `/` or
  `/projects/<uuid>/...`), then the projects list. It fills the view (inline
  at the host's maximum height), forwards theme changes to the frame, takes
  messages only from that frame and from the app's origin, and opens only
  `https://elaborat.ing/...` links through `ui/open-link`. When the host's
  `sandbox.csp.frameDomains` lacks the app's origin (Claude restricts frame
  domains), or the app has not said it is ready within 10 seconds, the view
  says "The Projects panel could not open in this chat." with Open in
  elaborat.ing and, under Details, its own origin and its ancestors: what
  `EMBED_FRAME_ANCESTORS` must cover (Frontend hosting). It also sends that
  line to `panel_origins` once (and once more, with `ok: true`, when the app
  did open), with what the host reported about the view's place (`host`: its
  display mode, the safe area's insets from the host context and from
  `window.openai.safeArea`, the container's dimensions and the window's size,
  numbers and short strings only), a view-only tool that validates it (https
  origins, one space apart, at most ten) and writes one log line of the
  function,
  `{"event":"panel_origins"|"panel_ok","user":<caller>,"origins":...,"host":{...}}`,
  and stores nothing, so the line can be read from the function's logs
  instead of copied from the panel. The tool response names the requested
  Projects panel and gives the external app link without claiming that the
  host loaded it. The app in the panel keeps a
  sign-in of its own (the host partitions its storage under the chat's site)
  and updates through the app's own Realtime sync when an agent saves. It
  tells the view what the person has open whenever that changes
  (`elaborating-embed:location`: the project's id and name and the open
  file's path and kind, or nothing), and the view checks it and, once it has
  settled for 300 ms and differs from the last, gives the chat's model one
  short text with `ui/update-model-context`: the project and file, that
  "this" means that file, how to add to it so the person can watch (`draw`
  for a drawing, several shapes a call; `append_to_note` for a note), that
  adding needs no `read_file` first (both only add, and a read costs the
  chat a tool call before anything shows; a drawing may be read once to see
  where things are), and that changes and removals are read first and go
  through `write_file` with `base_version`; with nothing open, an empty list. Each
  page the view frames carries a one-time pass in its fragment
  (`#pass=<64 hex characters>`, never the query string): `open_panel`'s
  result has one in `_meta` (`elaborat.ing/pass`, which reaches the view and
  not the model; never in `structuredContent` or the text), and the view asks
  `panel_pass` for a new one for each page after that, or once when the app
  says its pass did not work (a view shown again holds a used pass). The view
  waits up to 2 seconds for the result before it frames anything, so the
  first page uses the result's pass. `panel_pass` is for the view only
  (`ui.visibility: ["app"]`) and has no view of its own; it adds a short-lived
  row, so it is not read-only, and changes nothing of the person's, so it is
  not destructive. `open_panel` stays read-only: it only opens the app, and a
  host may ask before it runs a tool that is not. The
  `EMBED_VIEW_ENABLED` function secret set to `false` removes both tools and
  the view, leaving the tool list and resources as they were; it is on
  otherwise. `show_file` and every other tool are unchanged.
- **Pin versions.** Keep the block's code as Supabase ships it (a `pipeline`
  of `withOAuthProtectedResource` and `withSupabase`), pin exact versions, and
  keep the MCP layer a thin wrapper around the database functions. Local
  changes to block files stay minimal and are commented.
- **Requirements from the platform:** asymmetric JWT signing keys (the MCP
  function's `withSupabase` rejects legacy HS256 tokens, and OIDC ID tokens
  need them too), `verify_jwt = false` on the `mcp` function (it verifies
  tokens itself), Auth Site URL set to the origin serving the consent page,
  exact redirect URIs (no wildcards), and dynamic client registration enabled,
  as Supabase's BYO-MCP guide requires. Registered clients show in the
  dashboard and can be revoked.
- **No code runs from strings in a view.** An MCP Apps server can declare
  origins but not CSP keywords, so it cannot ask for `'unsafe-eval'`. The
  spec's default policy leaves it out, Claude's documentation never mentions
  it, and a host may always restrict further. So a view never runs code
  through `eval` or `new Function`: component code is compiled to JavaScript
  text first and runs as ordinary inline scripts. Details in
  [platform notes](platform-notes.md#mcp-apps-hosts).
- **Decision: components are previewed in the card, compiled there and run
  in a frame nested in it.** For an MDX note shown whole whose MDX the HTML
  shows as text (imports, other components, HTML, expressions), `show_file`
  also sends the sources of the component files it imports (`workspace:`
  specifiers, followed level by level as the user, within the app's limits of
  8 levels, 32 files and 2 MiB; `tools/componentSources.ts`) in the result's
  `_meta`. `preview_component` sends a component file's source, or a draft
  the agent passes that is never saved, with the files it imports, and which
  component to show with what sample props (by default each exported one,
  with its `componentMeta` defaults). The card (`src/chat-card/preview/`)
  compiles them with the app's own pipeline (`componentModules.ts` and MDX's
  compiler, which the editor loads too), so a preview fails where the app
  would, with the same message. The server only reads:
  compiling there would spend the Edge Function's 2 s of CPU and keep a
  second copy of the module rules.
  - **The frame:** the card builds a document with one inline script per
    compiled file and an import of the preview runtime (`runtime.tsx`:
    React, the app's built-in components as the app's preview frame gives
    them, and the card's note type and embeds), and shows it in an iframe
    with `sandbox="allow-scripts"` and nothing else. That is an opaque
    origin: it cannot reach the card's page, storage or bridge, so it cannot
    call tools, and as a `srcdoc` document it inherits the view's policy, so
    it runs no code from strings and loads nothing but scripts, styles and
    fonts from the view's declared origin. The card sends it only data (what
    to show, the server's drawings, props, colours, fonts) and reads back
    only its height, that it drew (with the components that threw), that it
    failed, and a clicked link, which the card offers to open and opens
    through the host only when the person presses Open. The note shows in
    the note's type with its drawings, as the rest of the card. Charts are
    the app's: the frame imports their library (about 0.65 MB) only for a
    note with a chart, and shows a box with the chart's description where it
    does not load.
  - **Failures:** the compiler wraps each outermost element of a note in an
    error boundary, so a component that throws shows its error in its place
    and the rest of the note shows. A note whose preview cannot be made (a
    missing file, invalid MDX, a module that throws when it loads, a frame
    that does not load within 15 s) keeps the server's HTML, with the reason
    in a banner; editing is unchanged, since the editor shows MDX as islands.
    For `preview_component`, the card tells the model with
    `ui/update-model-context` when the preview failed or a component threw,
    so an agent drafting a component hears about it on its next turn.
  - **Limits:** a runaway component can still freeze the card, as in the
    app.

## The assistant (ChatGPT plan)

**Decision:** the app pays for no inference; the assistant uses the person's
own ChatGPT plan (Plus or Pro), through OpenAI's Sign in with ChatGPT plan
usage. For now it is a local-run feature: a build with `VITE_CHATGPT_PLAN` set
shows it, and the hosted site leaves the variable unset, so nothing of it is
in its bundle. A hosted version waits for OpenAI's approval and an issued
client.

- **Where it runs.** The agent loop runs in the browser, as the person: it
  POSTs `{ model, input }` to `/chatgpt/responses`, reads the server-sent
  events with a small reader (no OpenAI SDK), runs each function call through
  the workbench's own operations with the person's session, and sends every
  output item back (its encrypted reasoning too) until the model answers
  without a call. At most 25 calls a turn; Stop aborts it. The chat lives in
  memory per project; New chat clears it.
- **Four tools, in one `elaborating` namespace**
  (`supabase/functions/_shared/chatgpt/tools.ts`): `list_files`, `read_file`
  (what the editor holds, unsaved edits included), `write_file` (the complete
  content; a new path is created the way New file does) and `list_comments`
  (read only). Any other name is refused and does nothing. The instructions
  reuse the MCP server's file-format text (`_shared/fileFormats.ts`).
- **The assistant never saves.** A write lands in the file's tab as an
  unsaved edit, the same as typing; the person saves or discards it, which is
  the confirmation, and the saves are theirs (no agent marker). Over the
  person's own unsaved edits it asks first. While a write streams, the chat
  card's live view (`src/chat-card/live/mount.ts`, unchanged) covers the
  editor: a note renders, a drawing sketches in, a diagram's code writes in.
- **The browser never holds an OpenAI token.** A token keeper does:
  `supabase/functions/_shared/chatgpt/` is the shared core (plain TypeScript
  with fetch and Web Crypto): the sign-in transaction (state, PKCE S256 and
  nonce, used once, ten minutes), the code exchange with the ID token checked
  (signature, issuer, audience, expiry, nonce), the plan-scope check (no
  request goes to OpenAI without it), refreshes made one at a time with the
  rotated token saved, revoke on disconnect (a refresh still running then
  revokes its new token instead of saving it), and the Responses request
  (`store: false`, `stream: true`, the app's instructions and tools pinned;
  only `model` from the person's list and `input` come from the browser,
  within a size limit).
- **The local keeper** is a dev-only Vite plugin
  (`vite-plugins/chatgpt-keeper.ts`, `apply: "serve"`) on 127.0.0.1. It serves
  `/chatgpt/{start,status,responses,disconnect}` and `/auth/callback`, with
  OpenAI's open-source flow: `dynamic_agent_client`, the app's name as
  `agent_name_hint`, a kept `ext_agent_host_id` and the exact loopback
  redirect. It keeps the issued client id, the host id and the tokens in
  `$XDG_CONFIG_HOME/elaborating/chatgpt.json` (0600, in a 0700 folder),
  outside the repository, and refuses requests from any other origin and any
  POST that is not JSON. It answers this computer only (a loopback peer, with
  the Host `127.0.0.1:<port>`), and is off when the dev server is open to other
  devices (`--host`). Locally, ChatGPT is a plan connection only, never the
  sign-in.
- **Loading rule:** the button and Settings' "Use your ChatGPT plan" card are
  the only parts in existing chunks; the panel, the loop and the readers load
  when it first opens, and the live view's renderers when a write starts.

## Portable Notion export

**Decision:** a note exports to a browser-generated ZIP containing semantic
HTML and local image assets. It needs no Notion account connection, backend
export job or change to sharing. Embedded documents expand into the page;
the root and retained child drafts are frozen together. Imported component
modules retain saved-source authority.

Unlisted Markdown and MDX pages expose the same export through their floating
controls, without authentication. A finite, read-only adapter freezes the
already authorized shared bundle. Public image bytes are bound to an opaque
file revision, without manufacturing private Storage metadata or reading the
project. Matching live views supply snapshots; unopened children use the
ordinary isolated preview. A changed bundle or known revocation unmounts and
cancels the operation. Public discussion and form values remain excluded.

**Decision: Google Docs export is a browser-generated DOCX download.** It
shares frozen source conversion, bounded local assets and isolated snapshots
with Notion, then writes native editable WordprocessingML through the pinned
`docx` library. It does not use HTML altChunk, Google OAuth or a backend job.
The builder loads only for explicit DOCX preparation, outside first-paint
bundles and Notion preparation. Image placement preserves aspect ratio and
fits the page; native PNG export scales both canvas and content consistently.
Direct creation in Google Drive is a separate future integration. See
[Google Docs export](google-docs-export.md).

Custom component snapshots use the ordinary isolated preview and a bounded,
revision- and render-epoch-bound request. The parent owns source ranges and
reconstructs untrusted snapshot HTML through an inert parser and a semantic
allowlist. Canvas and strictly validated SVG become raster assets. Scripts,
form values and authoring controls never enter the package. Custom-code
consent, document network isolation and first-paint budgets stay intact.
Unsupported content is explicit, with source fallback and conversion notes.
See [Notion export](notion-export.md) for behavior and bounds.

Portable exports retain editable document structures and use bounded PNGs for source-matched visual custom components. The isolated frame reconstructs an inert copy, omits control values and returns validated image bytes over its private port. The capture module loads only for requested exports. The [capture findings and link contract](component-exports.md) record the browser results, limits, fallback behavior and component-link behavior.

**Decision:** Exported component links are opt-in. They use the saved private
project URL or the existing unlisted URL, together with bounded source and
context fingerprints for each embedded document and the final component.
The normal access checks, saved-code consent and the opaque renderer still
apply. The renderer expands only checked document instances, scrolls without
taking focus, and reports a missing or ambiguous target to the reader.
See [the component link contract](component-exports.md#links-to-the-interactive-component).

## Component isolation

MDX compiles to JavaScript, and user components run in the browser. They must
never run with the app's privileges.

**Decision:** components render in a sandboxed iframe with no network access,
and the app accepts only a fixed set of validated messages from it. The frame
never receives tokens or files, only compiled code and rendered images.

**Decision: the frame is a page on a sandbox domain, `elaboratingusercontent.com`.**
A registrable domain of its own (Google's documented pattern for untrusted
content, like `googleusercontent.com`): a subdomain of elaborat.ing would be
the same site. `src/preview/preview-entry.tsx` is built by Vite as one script
(`vite-plugins/preview-frame.ts`), so its npm packages are listed in the site's
license notices, and the build writes the frame's page to
`dist-sandbox/frame/<hash>/`: `index.html` (`src/preview/frameHtml.ts`, with
the frame's styles and fonts inline), that script as `frame.js`, and a file for
each heavy part (below). The hash is of the files' contents, so a page never
mixes versions and every file is cached for a year; the app's build names the
folder. A second Worker (`wrangler.sandbox.jsonc`, `worker/sandbox.ts`, see
Frontend hosting) serves that folder, and the last few before it, on the
sandbox domain, and every other path there is not found. The page's Content
Security Policy is a response header: scripts only from the page's own
folder, plus `'unsafe-eval'`, since MDX's `run()` evaluates compiled code
with `new Function`; no network
(`connect-src 'none'`); images and fonts from `data:` only; inline styles; and
`frame-ancestors https://elaborat.ing`, nothing else. Its files are sent with
`X-Content-Type-Options: nosniff`, no cookies, and
`Access-Control-Allow-Origin: *`: the page loads its scripts with CORS from an
opaque origin, so an error in them reports its message.

**Decision: native forms may handle events but never submit.** Rendered
notes allow native form events so interactive components can use React's
`onSubmit`. Without `allow-forms`, browsers suppress the submit event before
the component can prevent it. The existing `form-action 'none'` policy on
both hosted and inline previews still refuses all form destinations, including
direct `submit()` and `requestSubmit()`, and `connect-src 'none'` remains.
This follows the browser's native [iframe sandbox](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox)
and [form-action](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/form-action)
controls, without synthesizing events or granting origin access. Browser
regressions cover event handling and blocked native GET and POST submission.

The iframe has `sandbox="allow-scripts allow-forms"`, without same-origin,
navigation or popup permissions, so the page's origin is opaque:
nothing it stores is shared with another note or project. The frame says it
is ready with `postMessage` (target `*`: an opaque origin cannot be named as
a target), and the app, checking `event.source`, answers that first ready,
once, with a window post carrying one `MessageChannel` port and nothing else.
Every message after that handshake, both ways, goes over the channel, so it
is bound to the frame's first document: a port stays with the document it
was transferred to, and a page the frame navigates to has the frame's window
but not its port, so it is sent nothing and the app hears nothing from it,
even when it never finishes loading. Links, Copy code, Document actions and
the native Save shortcut come as window posts instead: WebKit runs the app's handler
for a window post as part of the click, but not its handler for a port
message, so Safari blocked the new tab the app opened. The app takes those
posts only from the frame's window and with the editor's session, which only
the frame's first document was sent. Document actions and Save additionally
require active user activation; port messages cannot authorize them. Save, and
a press that names what it is about (a link's address, the code to copy, a
file, an embedded document, a comment thread), counts whatever the note's
revision is by then: it often comes right after typing in a code block, while
the version with that code is on its way to the frame. A file or embedded
document must still be one the current source refers to. Save's key also goes
over the port, and the app saves once both have arrived: the two ways have no
common order, and only the port's comes after everything typed before it. The
frame is given nothing a component in it could not already see. A frame that loads a second time has navigated
itself (a note's code, or a link): the app closes its port and puts a new
frame in its place, or stops the preview, with a notice, when it happens
again within seconds.

The app's build names the domain in `VITE_SANDBOX_ORIGIN` (set in
`deploy.yml`). Without it (local dev, the browser tests, a self-host that
sets none) the frame is the `srcdoc` below, as before.

**Decision: when the sandbox domain's page cannot load, the frame is a
`srcdoc` document.** This is the model the app used before the sandbox
domain, still sandboxed: the same document with its script inline, as the
iframe's `srcdoc`, with `sandbox="allow-scripts allow-forms"` and the same policy in
a meta tag (`PREVIEW_CHILD_CSP`: inline script in place of the folder's). The
app uses it when the browser is offline as the note opens, or when the page
does not say it is ready within 2 seconds of loading (an error page: offline,
blocked, or a version the domain no longer serves) or within 10 seconds at
all; the frame stays hidden behind a loading line until then, and later notes
in that tab start with the `srcdoc`. The app is offline-first and its service
worker cannot serve another origin's page, so this keeps notes rendering
offline: the `srcdoc` and the parts it asks for are precached. A deploy
keeps the last five versions of the frame's page (Frontend hosting), so a tab
on an older version than that uses the `srcdoc` until it updates. A `srcdoc`
document inherits the parent page's CSP, so any CSP added to
`public/_headers` must allow the frame's inline script, `'unsafe-eval'` and
`data:` fonts, or that frame goes blank.

**Decision: the frame's heavy parts load the first time a note shows them.**
Charts (Recharts) and code highlighting (Shiki and its grammars) are most of
the frame's code, so each is built on its own (`src/preview/modules/`) and
left out of `frame.js` and the `srcdoc`. On the sandbox domain the frame loads
a part's file from beside its page (`charts.js`, `highlighter.js`), which
registers the part with the frame. The `srcdoc` frame has no files of its own,
so it asks the app for a part by name (`load-module`); the app imports that
file, a chunk precached like any other, and posts its code back. Either way the
frame runs it with its own React (`src/preview/frameModules.ts`). Until then a
chart keeps its place with an empty box and code shows as plain text.

Code fences in notes and chat cards share `codeHighlight.ts`. Its fine-grained
Shiki imports cover 72 common programming, shell, markup and configuration
languages, including C, C++, C#, Java, Go, Rust, Ruby, PHP, Swift, Kotlin,
scientific and functional languages, web templates, SQL, YAML, TOML, Docker,
Make and Terraform. Lookup is case-insensitive and accepts Shiki's aliases,
such as `cpp`/`c++`, `csharp`/`c#`/`cs`, `rs`, `py`, `sh` and `yml`, plus
common spellings such as `cxx`, `python3`, `golang` and `svg`. The language
label and source remain unchanged. Grammar data ships inside the lazy
highlighter and is registered together on first use, so optional embedded
languages inside Markdown/MDX are available before output is cached. This
follows Shiki's [fine-grained bundle guidance](https://shiki.style/guide/best-performance),
without document-time imports, network access or WebAssembly. Each language is
made once. Left to itself Shiki makes one again as each language it can hold
is registered, and in Firefox the whole tab waited seconds for that. While a
code block's editor is open nothing is highlighted, so what is typed there
does not wait for it on its way to the note. The per-line tokenization budget
is two seconds because Shiki's 500 ms default can cut cold C++ and
embedded-language lines short in Firefox. TextMate reports when that budget
expires, but Shiki's HTML renderer otherwise consumes partial tokens. The
shared renderer retries one interrupted line per fence with the warmed grammar
and its original parser state. It caches only completed HTML. A further
timeout, an unknown or missing language, or code over 32,000 characters uses
the original escaped text.

Code blocks also offer **Copy code**, including plain/unknown languages,
read-only notes, live chat cards and nested component previews. Copy takes
the original code, including indentation and highlighting annotations, or
the current textarea draft while code is being edited. It never serializes
Shiki's HTML or adds a streaming caret. Success is announced as "Copied";
a refused clipboard write keeps the button available to retry and offers
manual selection instead. Copy does not change document source or save it.
The app and chat card perform clipboard writes on a person's activated
click, checking the current frame and session or preview run. Opaque
document frames send a bounded request and receive only success/failure;
their sandbox and network policy stay unchanged. The outer MCP card declares
the standard write-only [`clipboardWrite` permission](https://apps.extensions.modelcontextprotocol.io/api/interfaces/app.McpUiResourcePermissions.html),
which hosts may grant; no clipboard reads are requested.

**What the domain adds.** Browsers with site isolation put a cross-site frame
in a process of its own, which protects against Spectre-style and renderer
attacks and keeps a runaway component from freezing the app: with the sandbox
domain, Firefox moves the frame out of the app's process, as it does not for a
`srcdoc` frame; desktop Chrome has given a frame sandboxed like this one a
process of its own since Chrome 127, `srcdoc` included, and Chrome on Android
does when the app's page is isolated ([Chromium's process
model](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md)).
The frame also loads its own script and parts, so the app no longer downloads
them to pass them in, and its document no longer inherits the app's CSP.

The chat card previews components the same way, in a frame nested in the
card (see "Agents (MCP)"). It keeps `srcdoc` frames: a ChatGPT view can embed
only the MCP server's own registrable domain without extra review, and the
host already gives the card a frame of its own.

What the domain does not fix: a component can still navigate its own frame
(carrying out whatever the frame displays) and can draw a fake login prompt
inside its own rectangle. The mitigations are what the frame is given (only
the document's compiled code and rendered images, never tokens or other files)
and a notice on invited shared projects that they run custom code. Unlisted
file pages render their included components automatically in that same
isolated frame, without a warning or an extra Run code step.

**Decision: in a project shared with the person, a note that runs custom
code asks first.** A note that imports component files (`workspace:`
specifiers), exports code itself, or has an expression in its text that does
more than state a value shows a notice in place of its rendered view
(`src/features/custom-code/`). Comments and literal values such as `{2}` or
`<Chart data={[1, 2]} />` are not code; `{fetch(...)}` or `{(() => ...)()}`
is, since a member who wanted to run code without asking would otherwise
write it there. The notice lists the files the code comes from and who last
changed each (`project_files.updated_by`, named from the member list when the
server can say), says that the code runs in an isolated frame with no network
and no access to their account, and offers Run code or Show as text (the
Source view). The choice is kept on the device, per person and project, as a
SHA-256 of each file's path and its code as written (imports, exports, and
for the note its code-running expressions), so code someone else changed asks
again and edits to a note's prose do not. The person's own edits to code that
is running here (a note's code, or a component file open in its own tab) are
theirs and keep it running; their edits on another device ask again. The
rendered view is only given components whose code was checked. Owners, the
local project and built-in components never ask. The chat card asks the same
way, with the files and who last changed them, before its nested frame runs a
shared note's code or a shared component file (`show_file` and
`preview_component` send `shared`, and the names beside the component files);
an agent's draft is its own, so only the saved files it imports ask. The card
does not remember the choice, since its storage belongs to the host. The
notice is a mitigation: the frame is the boundary.

Typing never skips that question. A note's component environment is reused
without a compile only while the last one compiled for it, without an error,
has no custom code and no modules, and the new text has no brace and no line
that could start an import or export, the first line after a byte order mark
included (`useComponentEnvironment` in `src/features/document/`). That check
must stay a superset of what MDX reads as code.

**Open:** per-document subdomains of the sandbox domain, and adding it to the
Public Suffix List, so each document's frame is a site of its own. Today one
page serves every note: its origin is opaque, so notes share no storage, but
where a browser groups frames by site they can share a process.

## Rendered editing

**Note suggestions.** Source and Rendered edit a separate proposed copy of a saved note.
Project reviews bind to the stable file ID, saved revision and exact source. The owner
or an editor can accept individual changes or the whole proposal in one checked
database transaction. Decisions retain their author and imported provenance. The
accountless project keeps proposals in its own browser storage. See
[note suggestions](note-suggestions.md) for the access, persistence and export contracts.

**Decision: an embedded document keeps a separate editing session and source.**
The MDX built-in `<Document src="notes/details.mdx" />` references a same-project
Markdown or MDX file. Each file has one session shared by standalone tabs and
inline views; collapse retains its draft and undo history. The workbench owns
the session and saves changed loaded descendants through ordinary per-file
revision checks. Inline previews reuse the isolated editor in nested opaque
`srcdoc` frames, bound directly to that session through a validated private
channel. This avoids combining different source files inside one prose
editor. The sandbox permits only local `about:` child frames; hosted children
reuse the parent's permitted versioned bootstrap script and inherit its
policy. No network or same-origin capability is added. The implementation
plan and release status are in [embedded documents](embedded-documents.md).

An embed's loading status and its frame share one box, so nothing below it
moves until the document reports its height. The box is as tall as the
document last reported, or for a new view as the height remembered for its
path (in the frame, and in the app for up to 64 paths while the page is
open), else 160 px. A document shown for the first time still grows once,
from 160 px to its height, which nothing knows before it renders.

**Decision: displayed code keeps the browser's text selection.** Code blocks
are object islands outside the prose editor, so code pointer and keyboard
events do not focus prose or select its containing atom. A click on the bar
above the code selects the block. Dragging or
double-clicking code preserves the selected text and reading position in
editable and read-only notes. Editing starts with **Edit code**; selecting
the displayed code never replaces it with an autofocus textarea or saves it.
The code editor has a row for each line, in the highlighted block's font,
line height and padding, and grows and shrinks with the lines typed, so
opening and committing it move nothing.

**Decision: right-clicking an editable rendered note offers its block picker
at the pointer.** Ordinary blocks and components insert after the clicked
top-level block; drawings and diagrams first ask for an existing file. The
parent supplies the parsed insertion boundary for each rendered root, so
hidden imports and exports and nested list items cannot shift the target.
The frame uses a manual native popover with menu keyboard navigation and
outside-click dismissal, alongside the existing Insert block dialog. Auto
popovers close on the right-button release that opens the menu in Chromium
and Firefox. The menu waits for typed edits to reach the source before using
its boundary map. Read-only notes offer neither control. The Insert block
dialog lists the note's positions only while it is open, since they change
with every keystroke. Paragraph opens a line at the chosen place (next
decision) and leaves the note as it is until text is typed. The other blocks
add only the line breaks that are missing around them.

**Decision: a line can be open on screen before the note has it.** A click on
blank space must give a place to type, a click must not change a note, and
Markdown has no empty paragraph in most of those places. So the frame shows
the empty line and sends nothing. The line and its first text go to the app as
one step (`HeldLine`, `src/preview/fluidEditor.ts`). Leaving the line without
text takes it out again, and nothing was dirty or saved. Undo on a line a
click opened takes back the edit before it, since a click is no edit. On a line
that a delete, or a space typed over its only word, left empty where Markdown
has no empty one, undo brings the word back. A newer
version of the note keeps the line open under the same block, whatever changed
around it, also while that version is prepared, and the keys pressed then are
typed on it.
Positions the frame reports to the app leave the line out.

A click beside or between blocks (`src/preview/blankClick.ts`) goes to:

- the nearest place in the text beside it, or the empty line there;
- a new line, below the last block, and between two blocks where the nearer
  one holds no caret (a drawing, a table, a divider, a component, a picture
  alone);
- that object itself, selected, when the click is beside it. Text typed with an
  object selected goes on a new line after it and never replaces it;
- the words of a table's cell or a component's text, when the click is in the
  cell or on their line.

It does nothing in a read-only note, for a drag, with a modifier key, for a
click that ended a selection or closed the frame's menu, or on a control. A tap
is taken when the finger lifts, and only over the text column, so holding the
phone does not open its keyboard. A note with nothing in it
shows "Write something…" where the text goes.

A press beside the words of a cell or a component is for them, also when it
ends as a double click, or after the pointer moved, which can only select some
of those words. (In a component that is selected, a longer pull drags it.) It
counts when the button is up, not as a click. The press takes the keyboard out
of the field that was typed in, which sends its text, and the component can be
made anew with it under the pointer: then the browser makes no click. So the
words are looked up again by their place (`samePlace`,
`src/preview/fieldHistory.ts`). A click on a component's own button, link or
box waits for that text too, and is made on the new component
(`src/preview/keepClicks.ts`), since what it did to the old one would be gone.

**Decision: a typed `<` lists the components a note can hold.** At the start
of a top-level paragraph in an editable MDX note, `<` opens the list, letters
narrow it, and Tab, Enter or a click inserts one. A component that shows a
file (Drawing, Diagram, Document) lists the project's own files next, so its
path is always one that exists. The frame draws the list, as only it knows
where the caret is, and asks the parent for the component by the paragraph's
position. The parent finds the paragraph in its own projection, takes the
component and the path only from its own lists, and replaces the paragraph's
source as one undo step, so undo returns the typed text. Escape, or a click in
the text, closes the list until the line no longer starts with `<`. The list
reads the line instead of tracking keys, so input methods and other people's
edits need nothing of their own, and while it is closed a keystroke costs one
look at the line's first character. Only the person's typing opens it: not a
paste, a ticked task, undo or a newer version. Until the project's first
download has every file, the list says so and takes in the files as they come.
The text may not be editable for a moment while the component is made; the keys
pressed then are kept and typed after it. The same goes for a typed code fence,
whose block's editor takes them as it opens. Plain Markdown has no components, so
the list never opens there.

**Decision: the rendered view's editor takes the browser's caret before it acts
on a key.** The frame edits prose with ProseMirror. In Chromium, a caret moved
by a native key (an arrow, Home, End) reaches ProseMirror through a
`selectionchange` event that can arrive after the next key. So a key command,
such as Enter's split, could act where the caret was before. And ProseMirror's
check 20 ms after the editor gains focus could put that old caret back, also
over the click that gave the focus, whose report can be late too.
`src/preview/fluidEditor.ts` reads the DOM caret into ProseMirror on every
keydown, through its public `handleKeyDown` and `posAtDOM`. It also does this
at the start of that focus check, by wrapping the one timer the check sets.
The wrapper is unusual, but ProseMirror has no option for the check, and a
separate timer of our own can run too late, after key events that slip in
between. If ProseMirror fixes this upstream, both can go; the browser test
"Enter straight after arrow keys splits at the caret, every time" shows
whether they are still needed.
To the start or end of a line with a picture or a value in it, the editor goes
itself (`toLineEdge`): browsers take the line to end beside one, put the caret
inside it, or go on to the line above. Text typed over one or right beside one is
put in by the editor too (`beforeinput`): a browser would put it on the wrong side
of a line break there, or take the break along.

**Decision: an edit Markdown cannot store exactly is taken in its nearest
form, a document that differs from the editor's only by whitespace Markdown
cannot hold.** The frame proposes each edit as ProseMirror steps; the app
writes each step into the note's source and reads the source back
(`prepareFluidTransaction`, `src/features/rendered/fluidProjection.ts`). The
first way of writing a step whose source reads back as exactly the proposed
document wins, so an edit Markdown can hold is written as it always was. When
none does, a way whose document equals the proposal after one small
normalization, applied to both, is taken (`markdownForm`,
`src/features/rendered/nearestForm.ts`): spaces and tabs at the start of a
paragraph, a heading or a line in one are dropped, spaces and tabs at the start or end of
bold, italics or strikethrough move just outside them, a line break has no
formatting, and one in a heading or in code, which are on one line, is a space.
Everything else must match: every other character, including a space between
words or at the end of a paragraph and any other line break, the formatting on
it, a link's text, and every block. So a lost letter or word is still refused,
with the plain "Edit not applied" notice. A step that only adds such whitespace, such as a
space typed at the start of a paragraph, changes nothing. Enter right before
a space writes the new paragraph without it (`One.\n\nTwo.`), and a delete
or a format change that leaves italics or bold ending in a space before a
letter writes the space just outside them (`*a* b`).

Some text has no plain form but an exact one with a character reference. Where
bold or italics end in punctuation right against a letter, the letter is one
(`**bold?**&#104;ere`), and the formatted text around the edit is written again
(`formattedPatch`). A space at the end of a line the source wraps is `&#32;`,
and a line break with no text left before it `&#10;`; both are plain again as
soon as text is typed beside them. Ways to write an edit like these come after
the plain ones, so they change nothing that could already be written.

Format changes on the same text, or on text next to each other, are written as
one: Code on a web address takes its link off first, and an address that is no
link has no Markdown form. A line an edit writes starts as its block's own lines
do, with the list's indentation or the quote's markers.

The editor then takes the document the source makes in place of its own. The
app's acknowledgement of that edit carries the document and `nearest`; the
frame moves to it through the normalization's own steps, so the caret keeps
its place, and redoes on it the edits typed meanwhile, which the app has not
been sent yet, with their positions mapped (`rebaseSteps`, as
prosemirror-collab rebases steps not yet confirmed). The reset a refusal uses
would drop those keys. Ignoring whitespace altogether would accept a lost
space between words; and only the app can say what the source holds (a space
kept as `&#32;` reads back exactly), so the frame does not normalize its own
document. Where a delete takes a line's first word, the space after it is one the
note drops. The frame remembers it (`Dropped` in `src/preview/fluidEditor.ts`)
until something else is edited, and what is typed there next gets it back, so
the words do not run together. A space typed first on a line is not shown either,
though the person typed it: the frame counts it (`Leading`), and Backspace or the
left arrow right after it goes back over it, not into the line above. Enter there
is Enter at the start of the line.

**Decision: text typed in the rendered note is written without escapes where
Markdown reads it as text.** So the source holds "well-known", "R&D" and
"snake_case!" as typed, which is what search, agents and other Markdown tools
see. The app already reads every edit back before it takes it, so each way of
writing an edit is tried with punctuation as it is first, and escaped only when
that does not read back exactly (`Writing` in `fluidProjection.ts`). When neither
does, text the source already had is escaped again too, as when a paragraph that
starts with "[ ]" becomes a list item. `\`, `` ` ``, `<` and, in MDX, `{` and `}`
always have their escapes, since what they start can end far away.

**Decision: a web or email address in the rendered note is a link wherever
Markdown makes one, and only there.** GFM makes a link of an address by
itself, and reads no escapes in it: a backslash written there becomes part of
the address. So an address is written with its characters as they are
(`encodeProseText`, `src/features/document/index.ts`), and an edit in or
beside one writes its whole word again. Where characters around it would be
read as its own, such as bold text right after it, its own mark is escaped
instead (`https:/\/example.com`): the word is then text with escapes, of which
Markdown still makes a link. Between the brackets of a link or an image,
Markdown makes no link of an address and reads escapes, so there it has them.
The links GFM makes come and go as an address is typed, so they are no part
of what an edit must match. When only they differ, the document the source
makes is taken as a nearest form is, with mark steps (`changeTo`), which move
no position, so the caret stays where the person is typing. A link with its
own brackets keeps where it goes, whatever its text says. remark-gfm gives
the links it makes from plain text no place in the source;
`addressPlacesPlugin` gives them one, so a paragraph with an address in square
brackets can be edited like any other.

**Decision: a click on a link in editable text puts the caret there and offers
Open link and Edit link.** Opening at once made a link's words impossible to
click into. Command-click (Ctrl-click off Apple platforms) opens it at once. So
does any click where the note's text cannot be edited, and any click on a link
in a table, a component or another object, as before: its words already take the
caret, and those texts are edited another way. A link that names its address
elsewhere in the note (`[words][name]`) is such an object, whose words take no
caret. A press by assistive technology, which has no pointer, opens any link at
once too: until the actions have a key and are announced, nothing would tell
the person that they appeared.

- The actions (`src/preview/linkActions.ts`) leave the caret and the keyboard in
  the text. They sit in the margin right of the text, or where that is too
  narrow in the nearest blank space at the right that covers no words, or a
  line away from the link: never on the link, beside it or on the end of a line,
  and there on a side that covers no other link where there is one. They follow
  the link as the note scrolls or changes, and leave on any key, on a press
  elsewhere, and with the link.
- Open link on a heading of the same note (`#deep-part`) scrolls to it, by the
  name GitHub gives a heading (`headingFor`), and the caret stays in the link.
  Where the note has no such heading, the app says so, as for a missing file,
  also when the link is in an embedded document.
- Edit link takes the keyboard from the text before it opens and gives it back
  itself as it closes. Left to the browser, the text gets the keyboard before
  the dialog's `close` event, in Firefox with the caret at the note's start,
  where the next letters went. In an embedded document it opens under the link:
  the document's frame grows to hold it, and the page scrolls to show it whole.
  That frame is as tall as its text, so the actions ask the browser which part of
  it is on screen (`whenSeen`) and stay in that part.
- Edit link changes only the destination in the source. The words, their
  formatting and the title stay as written (`linkDestinationPatch` in
  `fluidProjection.ts`). An agent's edit made meanwhile moves the link, and the
  change still goes to it.
- Command+K (Ctrl+K) in the note's text is for a link where there can be one:
  Add link for the words selected, Edit link for the link that they or the caret
  are in. Elsewhere it opens the app's commands, as before. A web address pasted
  over words links them too, unless they are an address themselves or Shift is
  held (`linkWords`). Either is one step to undo, and typing goes on after the
  words. Words can become a link when they are in one block, with no inline code,
  picture or line break among them (`linkableWords`). Edit link can take the link
  off again, but for an address, which Markdown links by itself: one among the
  words becomes a link to itself then. Tab stays in the dialog, which has only
  the frame for itself, not the app around it.
- A link whose text is its address, as one Markdown makes by itself, gets the
  new address as its text too, and the dialog says so. It stays a bare address
  where Markdown links all of the new one, and gets brackets where it does not,
  such as for a file's path (`linkAddressPatch`).
- An email address typed there is one whatever the link was before, with or
  without `mailto:`, also as mail apps copy it (`Name <address>`), with a subject
  or with another address after a comma (`typedDestination`). A file whose name
  looks like one is written `./name`; `logo@2x.png` and other names with a file's
  ending are files as they are. A destination left as it was changes nothing.
- A web address typed there needs no `https://`: `example.com/page` gets it. A
  name with a file's ending, such as `plan.md`, is a file, and one that looks like
  a site's otherwise is written `./name`.
- A link with inline code or a line break in its words offers only Open link: the
  editor holds such a link in parts.

**Decision: list keys run ProseMirror's own commands, and the app makes their
results writable.** Enter, Tab, Shift+Tab, Backspace and Delete in a list do
what they do in ProseMirror and Google Docs, and the serializer
(`fluidProjection.ts`) writes the documents they make. An item whose marker
line holds nothing else is an empty paragraph followed by its blocks, so
Enter at the end of an item moves the nested list or code block after the
caret into the new item (`- \n  - b`). A block that starts on the marker's
line (`- - b`, `- # Title`, `- <Counter />`, a code fence) is an island inside
its item, and the rest of the list stays editable. An item written into
another list takes that list's bullet, or its number and delimiter (Enter
keeps an ordered list's `.` or `)`), and its later lines move by the change in
the marker's width. In a list numbered 1, 2, 3, an edit that adds, moves or
joins items renumbers the items after it in the same patch, each changing
only its number, and the indent of its later lines when the number's width
changes; a list numbered all `1.` stays so, and one whose numbers follow no
rule keeps each item's number. Two lists of one kind side by side, which
Markdown would read as one, are written with different bullets (`-` then `*`)
or delimiters (`.` then `)`): Enter on an empty middle item of a top-level
list splits it that way around an empty paragraph, as does taking out the last
of the text between two lists, and joining the two again writes one list with
the first one's marker. In a nested list that item moves
out a level instead. Enter at the start of an item's later paragraph makes it
the next item. In a quote, Enter at the start of a paragraph or heading puts
the empty line outside the quote, and Enter on an empty line at its end leaves
it. Where Markdown has no place for the line, as in a quote in a quote, Enter
there does nothing. A list typed in an item right under one of its kind goes on
in that one, as does a numbered list typed between two others. A nested list whose first item
is empty is written after a blank line, since Markdown would read a bare
marker under the parent's text as a heading underline or as more text; the
blank line goes once the item has text.

**Decision: a blank line beside a block object is visible while editing.**
Three or more source newlines between a protected block object (including a
drawing) and its neighbouring block project as an empty paragraph. This
makes one extra Enter in Source visible in Rendered, where that paragraph
can be typed into, removed and undone. Ordinary prose keeps its existing
four-newline convention. Rendered edits keep their existing canonical
source spacing, and the object's exact source and identity stay unchanged.
Enter on an empty line shows one more, held until text is typed on it, and
Backspace or Delete takes an empty line out. A change among empty lines writes
again only the white space between the two blocks around them
(`blankLinesPatch`), whatever the number of line breaks there; one that adds
blocks only inserts (`insertedBlocksPatch`). A divider at the start of a note
is `***`, since `---` there would open frontmatter.

**Decision: an island moves with the blocks around it, unchanged.** Enter,
Tab, Shift+Tab and joins may move islands, and the serializer writes each from
the app's own copy of its source, relative to its container: its own
indentation, then its lines without the container's prefix. An island's id
hashes that copy, so the island keeps its id wherever it moves, and any change
to what it holds changes the id. A step that moves blocks must keep every
island, in the same order and with the same formatting, and no source change
may cover part of an island's source; anything else is refused ("Selection
crosses a protected object"). There are two exceptions. A step that deletes or
replaces a range takes out the islands that are in it whole
(`takesIslands`); the editor sends one only when each island it loses was in
the selection (`keepsObjects`), so a change the browser makes by itself loses
none.
Formatting goes around islands: bold, italics, strikethrough or a link over text
with an image or another inline island in it goes around both, and code, which
can hold none, goes on the text beside it. A multi-line island in a quote, or in an item
indented with a tab, has no such copy: the list around it may change while it
stays, but an edit that moves it is refused. Text typed or deleted beside an
inline island at a line's edge, such as an image, is written at the island's
source edge, inside its formatting. Backspace or Delete in text right beside an
island selects it, and pressed again deletes it (`removeIsland`), with undo. A
block island leaves the caret on an empty line in its place, in a list or a
quote too; a key held down stops at the selected island. Pasted and dictated text
goes on a line after a selected island or divider, as typed text does. Up on a
selected first block, or Down on a selected last one, opens a line above or
below it.

**Decision: the page reads a paste into the note, and a copy carries its
Markdown.** The frame sends what was pasted (`fluid-paste`: the text, the HTML
and a code editor's language) with the range it goes to, and keeps the keys
typed meanwhile. The page reads it (`src/features/rendered/paste.ts`): as
Markdown when the text says all that the HTML beside it does, otherwise the
HTML's headings, lists, tables, code, links and formatting (`pasteHtml.ts`),
and other text as its lines. With Shift held, or in inline code, only the text
goes in. The note must read back as it was with the blocks of the paste in it
(`pasteMarkdown.ts`). The paste is one undo step, and the frame gets the new
note with the caret after it. When a newer version of the note comes first, the
frame sends the paste again for that one. Pasted links are http, https or
mailto, and a web page's pictures become links, since a note shows only
pictures of its project.

The text of a copy is Markdown (`copyMarkdown.ts`), or from inside one
paragraph the words on screen. In its HTML each drawing, table, component or
code block is what it shows, for other apps, with its source in `data-markdown`,
for a note. Any page can write that, so what would run, such as a component,
comes from it only when this tab has shown the same in a note the person can
edit (`rememberCode`). Otherwise the paste has what the component showed, or its
source as code. A copy names its note by its frame's session, not its path,
which other apps could read. From a note in another folder, the paths of its
pictures are written again as when a note moves.

What is dragged goes the same way: the drop is a paste where the line under the
pointer shows (`prosemirror-dropcursor`), with the range it was dragged from
(`cut`), so a drawing leaves one place and comes to the other as one change and
one undo step, and nothing between the two is written again. An object is dragged
with no click on it first, by its picture or any part that has no use for the
press itself (`letPull`). Once a click or a key has selected it, its code, its
title and its buttons pull it too. A component that runs the note's own code can
have something in it to pull, such as a knob, so that one is always selected
first (`runsOwnCode`). A press that hardly moves still counts as a click
(`pullByPicture`). Text to type in, such as a table's cell, keeps the press for
itself. A picture alone in its paragraph takes that along, as an empty one has no
Markdown in a list or a quote. Dropped on an object, even on the text in it, it
goes beside that object, and dropped on the page around the text it stays where it
was. A word dragged inside a table's cell or a component's text is that field's
own, and dragged out of it, a copy goes in. Cut and paste is the way without a
pointer. What is typed after a press that dragged nothing goes after the object
that was pressed.

**Decision: closing a menu preserves the typing position.** When a mouse
opens File actions while someone is typing, Escape or a second click on
the button returns focus to that editor. A click in a different paragraph
places the caret there. A keyboard-opened menu returns focus to its trigger.
A dialog opened from a menu keeps focus.

**Decision: Tab and Shift+Tab keep the keyboard in the text.** While the
rendered text has focus they move a list item in or out a level where they
can, and otherwise do nothing, so the keys typed next are never lost. Escape,
then Tab or Shift+Tab within two seconds, moves focus on as the browser would
(CodeMirror's convention), so the text is not a keyboard trap; a pointer
press ends that window, and from a control inside an island, such as a
table's scroll region, Tab moves on at once. While the list a typed `<` opens
is showing, Tab chooses from it and Escape only closes it. Mod-Enter in a task item ticks or
unticks its box with the edit a click on the box makes, as Notion's shortcut
does.

**Decision: Shift+Enter makes a line break, and a break at the end of a
paragraph waits for text.** The break takes the place of the selection and of
the spaces after it, which Markdown cannot start a line with; it has no
formatting, and the caret goes after it. Just before a line break typed in
Source, that one becomes a break too, with the caret between them; in a
heading the key does nothing. A break at the end of a paragraph has no
Markdown form, so the frame shows it but sends nothing until text is typed
after it, then sends the break and the text as one step. Backspace, undo, a
key that moves the caret or splits, a click elsewhere or leaving the editor
takes it out again, locally. An edit that leaves a break at the end of
its paragraph, such as deleting the text after it, goes without the break,
which the frame keeps showing while the caret is just after it. That holds for
a line break the source wraps its text with too. Enter right before either
kind of break, or right after it, takes it out and makes two paragraphs of the
two lines (`lineBreakEnter`).

**Decision: Backspace, Delete and Shift+Tab join and lift list items, and a
lift goes as one step.** Delete at the end of an item's text joins the text
after it, as Backspace at the start of that text does, rather than making two
paragraphs of one item. Backspace at the start of a nested list's first item
moves it out a level, as Shift+Tab does, in any kind of list. Backspace on the
empty first line that Enter leaves at the end of an item with a nested list or
code block joins it back into the item above when that item ends in a
paragraph, and otherwise lifts it out of the list. Every key the base keymap
binds to Backspace or Delete (with Shift or Mod, and Ctrl+H or Ctrl+D on
macOS) does the same. Backspace in an empty heading, or at the start of a
heading that is the first block, makes it a paragraph. A lifted item's nested list joins the items after it,
which would otherwise be two lists of one kind side by side. The app checks
each step of an edit on its own, and a lift's first steps can pass through
documents it cannot write, so a lift of more than one step goes as one step
from the document before to the one after (`changeTo` in `nearestForm.ts`).

**Decision: two lists of one kind that an edit leaves side by side become one.**
Markdown reads them as one list, so there is no source for two. A delete, a key
typed over a selection or Enter that would leave them so joins them in the same
step (`listsJoined` in `src/features/rendered/fluidCommands.ts`), and undo brings
both back.

**Decision: keys typed while an edit is being checked wait as one edit.** The
frame sends one edit at a time. It merges the last waiting edit with the next
when `ReplaceStep.merge` makes one step of them, in the same undo group and with
no syntax hint, so a burst of typing costs the app one projection. An edit
already sent never changes. A rendered edit is an undo step of its own when it
inserts no text and changes the block tree (the kinds of blocks and how they
nest, `blockShape` in `src/features/source/renderedHistory.ts`), or has a step
that is not a replace, so list Enter, joins and lifts undo on their own. Undo
and redo asked from Rendered put the code editor's caret where the rendered edit
recorded it was before its group, or after it for redo. Each press counts, also
one made before the note the last one made has rendered: they step through the
note's own history, so the revision the frame shows does not matter. Each has a
number, and a version of the note says which it has (`history`): what is typed
after the last press goes into the version with that one.

**Decision: the rendered view parses a note once per projection.**
`compileProjection` (`src/features/rendered/instrumentation.ts`) runs one
`@mdx-js/mdx` compile. It reads the instrumentation (leaves, component slots,
blocks, boundaries) right after the shared remark plugins, and figure
normalization for `.md`, before any preview transform changes the tree; the
preview transforms, the projection's hooks and the island code then run on
that same tree. A parser or compiler error reads
`Invalid MDX: <message> (line:column)` or `Invalid Markdown: ...`, as Source's
own check (`diagnoseSource`, which keeps its separate compile) gives it, so
Source can underline it. An error from one of the app's own transforms, such
as a note the projection cannot map, keeps its message, unless the compiler
refuses the note too: then the compiler's error comes first. Within one step
of `prepareFluidTransaction`, each text an attempt writes is projected once,
keyed by the text alone. Compiled code is never reused across texts, since it
holds absolute source offsets. A keystroke still parses the whole note (T54).

**Decision: the frame keeps every island an edit did not change.** It renders
the note through one component for its life (`DocumentBody` in
`src/preview/preview-entry.tsx`), which calls the latest compiled content,
and each island carries its id as its React key, so new code keeps the
islands whose source did not change, with their state: a counter's count, a
chart's drawing, an embedded document's frame. Islands with the same source
also carry how many there are in their key, so when that number changes they
all start again rather than take each other's state. The body renders again
only for new code; an island reads its offsets from context, and what changes
per revision (slots, read-only) by subscription. The body starts again when
the note's scope changes (`scopeKey`: its format, workspace modules, imports,
exports and frontmatter), or when the note's own text called a React hook in
its last render. Workspace modules run once per set of module code, so
imported components keep their identity and a module's state lasts while its
code stays the same. A note's own expressions run only when its code changes,
and components a note defines itself are new with each new code, so they
start again on any island edit. A picture keeps its pixels for the frame's
session, and while they are missing it keeps the box they had.

**Decision: after a whole render, the answer to each edit is a small ack.**
While the epoch, runtimeKey and components of the last whole render on a
frame's port still hold, the app answers an edit that is neither a reset nor
a nearest form with `render-ack` (`protocol.ts`): the revision, island
offsets, slots and authoring boundaries, without the document, code,
workspace modules or component catalog, which the frame keeps from that
render. The frame never parses a document from an ack, and asks for the whole
render (`render-request`) when an ack does not follow the render it has.
Everything else goes once and again only when it changes: the appearance and
reading preferences as soon as a frame has its port (the only messages a
frame takes before its first render, still checked by shape), the paths a
note may embed, the comment marks (and again for a new document in the frame:
a reset, a nearest form, a new frame), and the image pixels. The image keys
are kept by runtimeKey and note path, since every image syntax is an island
or a block the projection keeps aside, whose source the runtimeKey hashes
(`imageReferenceKeys.test.ts` checks this edit by edit), so typing prose
parses nothing for images. A whole render carries the size of each picture
whose pixels the workbench has, so a new frame's first paint keeps its box.

**Decision: a new frame's first paint is in the page's colours and the note's
fonts.** Until its appearance has come (`data-scheme` set), the frame's page
is see-through, and the iframe element behind it shows the editor's panel
colour. The element has `color-scheme: normal`: Chromium and Firefox paint an
embedded page opaque, white behind a dark page, when its colour scheme
differs from its element's. The `srcdoc` never depends on the live
appearance, since a new `srcdoc` reloads the frame. The frame asks for its
fonts as its script starts and holds its first render until they have
loaded, for at most 500 ms. An embedded document's frame does the same.

**Decision: notices over the rendered note move nothing.** "Edit not applied"
shows over the bottom of the editor, above controls floating there; it lets
clicks through to the note, keeps its status role and clears on the next
accepted edit. "Loading components" shows over the top, and a note on screen
stays while its components are made again (a newer saved version came, or a
module changed) until its next render takes its place. An embedded
document's editor has no box of its own (`display: contents`), so there both
stay in the flow.

**Decision: a table cell is one line of the note.** Enter and Shift+Enter in
a cell (an island's text that is not a component's) send what was typed and
keep the caret there: it goes back into the cell when the table is made again
for the new text. Pasted text goes in as one line: its line breaks become
spaces, and one at its end, as a spreadsheet copies after a cell, goes. The app
refuses a line break in text that is one line of
the source, so a cell edit can never add rows. When an edit a text sent
itself changes nothing or is refused, the app answers with `edit-settled`,
naming its revision and its range or block, so the text can send again; a
refused one shows the note's own text again unless more was typed. An empty
cell takes text like any other: it has an empty place where Format would start
its text (`openCells` in `src/features/rendered/instrumentation.ts`), and
typing there changes nothing else in the row. A cell that ends in formatted
text has such a place after it. Spaces at a cell's ends stay on screen while the
keyboard is in it and are never written, so a pause after a space changes
nothing. Formatting typed in a cell makes several texts of one: the caret then
goes where it was, counted from the cell's end, with what was typed since. Undo
and redo with nothing unsaved in the cell are the note's.

**Decision: text inside an island and the text around it take turns.** Both
kinds of edit change the note, by different ways. While one made in a cell, a
component or a code block is on its way, the frame holds the edits of the note's
own text (`busy` in `src/preview/fluidEditor.ts`), and maps them onto the note
that comes back. After an edit in a field, a note that holds code prepares its
components again, and the page takes no edit until it has. One sent just then is
left unanswered. If the note is still the same after that, the frame sends an
edit of the note's own text again (`again` in `protocol.ts`), and the page takes
up one of a field itself (`leftField` in `RenderedEditor.tsx`); a task ticked
then is ticked after. A save alone prepares nothing. A component's text on more
than one line is written only as the note still parses, with the tags on their
own lines when it takes that, and a line break left at its end is dropped.

**Decision: a code block's editor opens at the first key and has a way out.** A
letter or paste after a click in the code shown opens the editor at the click;
the code can still be selected and copied. Escape selects the block, Down on
the last line goes to the text under it and Mod-Enter to a new line there. Each
keeps the code: undo takes it back.

**Decision: text being typed in a field is part of the note.** Code goes to the
note at each pause in its typing, and a component's text, title, strings and
numbers when their field is left. Save, a change of view and the comment keys
first send what the field with the keyboard holds, which until then counts as
unsaved (`src/preview/sourceDrafts.ts`). The version of the note made with that
text never takes the field away: while the change is text typed in one of the
note's objects, each object on screen is the one that was in its place, whatever
its source now is (`src/preview/islandKeys.ts`), and a note that is read-only
only until its next version is ready keeps its fields open (`preparing`). What
is typed meanwhile goes on in the new version. All the code typed in one stay in
a block is one step to undo from outside it. When the version was made by
another change and the object is made anew, the keyboard goes back to the same
place in it. Save pressed while a save is on its way saves again after it, in a
drawing and a diagram too.

**Decision: the rendered view takes newer text in one step, and only while
nothing of the person's is under way.** This is for live notes; the app gives
the view no such text yet, and without it nothing below runs. An edit from the
frame is of the exact document it was typed in, so newer text is not a new
revision. The page projects it and sends it to the frame as an offer
(`fluid.over` in `protocol.ts`): a whole render that takes the place of one
epoch and operation. The frame draws it only while it still shows that
document, all at once, so no key comes between looking and showing, and its
`rendered` answer moves the page's authority to it. An edit sent first makes
the offer out of date, and the page makes another. Nothing is refused, because
no edit ever meets a document it was not made in.

What the person has not sent goes along: a line or line break held for text,
the caret and selection, the undo group, the component list with its row, and
text in a cell, code, a component's text, its title or a field, which is merged
letter by letter with what others put in the same text (`besideOthers.ts`,
`sourceDrafts.ts`). A number both changed keeps the person's. Only this waits:

| Waits | At most |
| --- | --- |
| An edit being checked, and those typed behind it | About 2 seconds and the time to project the note twice. The answer to an edit is then held and goes with the offer, and what was typed since goes on in the newer document (`carry` in `fluidEditor.ts`). A held line, or others changing the very same place, waits for the next pause |
| Text typed in a field someone else changed: it is sent first | 2 seconds |
| A paste, undo or insert being answered | Until the answer |
| Composed text, a pressed pointer, an open menu or dialog, a component export | Until it ends |

Others see text in a component when it is saved, as before. Newer text that
does not compile, or whose changed code is not checked yet, leaves the last one
on screen to be edited, and after 3 seconds the view says so and offers Source.
Undo still works there: what it did is offered alone (`undone` in
`incoming.ts`). A hidden view takes newer text without its frame, once
the frame has said that everything typed before was sent (`finish-edits`). `tests/browser/live-rendered.spec.ts` counts every letter of
both sides.

The caret stays with its words, not with their place, because a move is a
deletion and an insertion:

| Someone else | The caret and what is typed next |
| --- | --- |
| Moves the paragraph, list item or row, or puts a component around it | Go along with it (`followWords` in `fluidEditor.ts`, `placeByTyping` in `sourceDrafts.ts`) |
| Formats or links a part of a field's text, or adds to it | Stay in the field, after the same letters |
| Takes a component's tags or a code block's fences away and leaves the text | Go on in that text as the note's own |
| Deletes the paragraph or item | Go on a line of their own where it was, never in the words next to it (`inBlockGone` in `liveView.ts`) |
| Deletes the row, table, component, code or property | The keyboard goes to a line of its own there. What the field had not sent is in the recovery notice, never in a tag (`fieldGone`) |

Undo in a field is ours once someone else has changed the note, by steps its
draft keeps, because the browser forgets them each time the field is made anew.
In WebKit it always is, in every note: its own undo is one list for the whole page, and one
Undo in a cell took back words typed elsewhere before it.

Rejected:

- **Merging newer text into the answer to each edit.** That projects the note
  twice for each key, and keys already waiting in the frame are of a document
  that is gone, so some could not be placed.
- **A Yjs copy of the text for each view.** It needs the same arithmetic to place
  an edit of a document that is behind, and would load Yjs with the editor.
- **Refusing an edit where the same passage changed.** In a live note that is the
  ordinary case, and it is a letter lost.
- **Waiting until a field is left.** Someone who writes code for ten minutes
  would see nobody else's words.

**Decision: undo goes to what it changed.** The caret goes back to where the
edit was made. When that was a drawing, a table or another block that holds no
caret, or a line beside one that is gone again, the block is selected, and
typing goes on after it. With nothing left to undo, the caret stays.

**Decision: a field takes back its own typing, then the note goes on.** The
browser has one undo history for the whole frame and does not say whose step is
next, so past a field's own typing its undo would change text elsewhere, unseen
by the note. In a cell, a component's text or property, or a code block's editor,
undo is the browser's while that field has typing to take back, and the note's
once its text is one it began with or sent. What was typed in the field and taken
back there then goes into the note's history as a step already undone
(`src/features/rendered/takenText.ts`), so redo brings it back too. On a
button or shown code both are always the note's (`src/preview/fieldHistory.ts`).
What the app puts in a field for the person, such as Tab in code or a paste,
goes in as typing does, so undo takes it back.

**Decision: an underscore inside a word is a letter of it.** `MY_ENV_VAR` and
addresses are typed as they are, by the same rule in the note's text and in a
cell (`src/features/document/formattingMarks.ts`): formatting typed as marks
opens only where Markdown would open it, and never inside a web address.

**Decision: typing in a note renders and stores only that note's session.**
Each change the file store reports says what it touched (`fileStore.ts`):
`drafts` when it only replaced the text of drafts that already existed,
`unsaved` when a draft started or ended or a new unsaved file appeared, and
`files` for anything else, every sync included. The file list ignores
`drafts`, and a session's image reload and the component module watcher
follow only `files`. Unsaved text is still written to IndexedDB at every
keystroke the app has, which costs well under a millisecond. A rendered
edit's pending state is a ref, set at once and read by every guard (save,
duplicate, reload, export, format, the view switch, operations, the tree
save, leaving the page), and a shown state that turns on only after 300 ms of
pending, which the menus, the screen reader status and embedded copies
follow; an action chosen while an edit is on its way waits for it. A note
whose text may hold code compiles its components once rendered typing pauses
for 500 ms, Source's compile check runs only while Source shows, and a
session reads a note's images again only when its image references or the
stored files change. The React Compiler skips `WorkspaceSession`,
`WorkspaceWorkbench` and `RenderedEditor` (their dynamic `import()`, a throw
inside try/catch, try/finally), so their props are memoized by hand.

**Decision: the code editor and the rendered note load when they first show.**
Monaco (about 1 MB gzip) loads with the first Source, Split or Code view, and
the rendered note with its frame (about 0.6 MB) with the first Rendered or
Split; pointing at the view switch starts both. Until Monaco loads, the note's
text and undo history live in `src/features/source/sourceBuffer.ts`, grouped
as Monaco groups rendered edits, and Monaco replays them when it mounts, so
Ctrl+Z in Source still undoes an edit made earlier in Rendered. Both stay
precached for offline use. The source editors can also show text whose history
is kept elsewhere, for [live notes](live-notes.md#live-text-in-the-source-editors);
no note does yet.

**Decision: canvases load when a drawing or diagram first opens.** The drawing
and diagram views, with Excalidraw's styles, load with the first file of their
kind; Excalidraw itself when a canvas first shows; D2 and the font it measures
text with (`src/features/structured/native-font-ttf.json`, 220 kB) with the
first compile; and the code that pictures a diagram in a note with the first
such embed. All of it stays precached for offline use.

**Progressive preview preparation (T57, T58):** visible Rendered/Split and
active, expanded embedded sessions request preview assets. Source-only notes defer
them. Ready pixels update resource slots without compiling the document again.
Checked independent MDX prose appears with protected placeholders while
component modules prepare; rendered writes wait for approved source mapping.

## Frontend hosting

**Decision:** Cloudflare Workers with static assets, which Cloudflare now
recommends over Pages for new projects. `wrangler.jsonc` is the config file:
SPA fallback (`not_found_handling = "single-page-application"`), the
`elaborat.ing` custom domain, and headers in `public/_headers`. The Worker
also answers `/.well-known/openai-apps-challenge` with the token in
`OPENAI_APPS_CHALLENGE` (a public value, set in `vars` once OpenAI gives one
for a plugin listing), and with not found while it is unset. The hosted
instance deploys with `wrangler deploy`, using a Cloudflare API token from the
"Edit Cloudflare Workers" template, restricted to one account and the
`elaborat.ing` and `elaboratingusercontent.com` zones. Static asset requests
are free and unlimited.

**Decision: the sandbox domain is a second Worker.** `wrangler.sandbox.jsonc`
deploys `worker/sandbox.ts` with `dist-sandbox/` as its assets on the
`elaboratingusercontent.com` custom domain (Component isolation). Asset rules
match paths, not hosts, so a Worker that answered only frame files on one of
its domains would have to run first for every request on all of them, and
those requests are billed (on the free plan, refused past its limit). As a
Worker of its own it runs first for every request on the sandbox domain only,
and the app's files stay plain static assets. `deploy.yml` deploys it
before the app, so the page the new app names is there when it goes live.

**Decision: the sandbox domain keeps the last five frame versions.** A
Workers deploy serves only the assets it uploads, so a tab still on the
previous app version would find its frame folder gone. The build lists its
folder and files in `dist-sandbox/frame/versions.json`, which the Worker
serves. Before deploying, `scripts/keep-frame-versions.ts`
(`vite-plugins/frame-versions.ts`) reads that list from the live domain and
copies up to four earlier folders back into `dist-sandbox/`, newest first,
each only when its files still hash to its folder's name (they are cached as
never changing), then lists them after this build's. Five versions bound the
assets. A version it cannot copy is left out with a warning, and the deploy
goes ahead: those tabs use the `srcdoc` frame.

The build only needs public values (the Supabase URL and publishable key, and
the sandbox domain's origin).
Self-hosters can deploy the same static build to any host.
`.github/workflows/deploy.yml` deploys it after CI passes on `main`, once the
migrations are applied (the newest commit CI has passed there, as under
Deploys), with
the `SUPABASE_PROJECT_ID` and `SUPABASE_PUBLISHABLE_KEY` repository variables
and the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets.

**Decision: Excalidraw's fonts are served from this site.** Left alone,
Excalidraw fetches fonts from a public CDN. The build copies the pinned
package's fonts to `/excalidraw-assets/` and the app points Excalidraw there at
startup, so drawings work offline and no font request leaves the site. The
font-subset worker starts from the chunk Excalidraw imports for it, and the
page imports the same subsetting code (1.8 MB) for the rest, so everything the
worker imports gets chunks of its own
(`vite-plugins/excalidraw-subset-worker.ts`): one file serves both, and the
worker loads nothing that needs the DOM.

**Decision: chunks follow what loads together, and libraries keep their own.**
`vite.config.ts` declares the app's own modules free of side effects (except
the entry), so a page that imports one thing from a feature's `index.ts` does
not download the rest of that feature. Libraries go in chunks named after
them (react, router, ui, zod on first paint; supabase, monaco, prettier,
prosemirror, mdx and the preview frame later), and the app code every page
starts with goes in `app`, so a deploy that changes only the app's code leaves
those files and their hashes alone and an update downloads only what changed.
A group never moves lazy code into an earlier load: first-paint groups take
only what the entry imports, the others split by what loads them. `bun run
build:visualize` and `bun run report:bundle` show the result.

**Decision: the shell paints before any script runs.** `index.html` holds the
shell: the dotted page and the app's mark, in the saved palette and light or
dark (a few lines of inline script read the saved appearance before the first
paint, and `palettes.css` colours it). `src/main.tsx` renders the app only
once the first route's code has loaded, so the shell gives way to that page,
never to a blank one. Each page's code is a chunk of its own. A link to a page
whose code has not loaded makes the page being left take no input at once,
and if the code takes longer than 100 ms the router's pending component
(`PageLoading`, the shell's dotted page and mark) replaces it for at least
300 ms, so a page whose code has loaded never flashes it. supabase-js loads
after the first paint too: the session check starts it (`loadClient` in
`src/lib/supabase/client.ts`), and code that runs only once someone is signed
in uses `loadedClient`. Settings' sections,
the command palette's list, the comments panel, the members, move and delete
dialogs, a project's download with the zip code, what stands in for a deleted
project, the home page's picture of the app and the style guide's component
sections each load in chunks of their own, behind a loading line or a
placeholder of their size. The app validates with `zod/mini`, which bundles
only the parts of Zod it uses. Code that loads later uses it too: full Zod
anywhere in the app shares Zod's core with the first paint, which then carries
the parts only full Zod uses. Where people see Zod's messages, the code passes
Zod's English messages itself, since `zod/mini` has none of its own.
`bun run check:bundle` fails if full Zod reaches a first paint.

**Useful-content checks (T59):** first-paint budgets remain independent from
the production browser regressions that hold unrelated work and assert readable
content and individually ready assets. Sanitized readiness attachments record
shell, data and useful-content milestones. See
[Progressive loading](progressive-loading.md) for measurement conditions.

**Decision: the app in a chat's panel is `/embed`, framed only by origins
the Worker names.** `/embed`, `/embed/` and `/embed/projects/<anything>` (GET
and HEAD) run the Worker first, which sends the page with
`Content-Security-Policy: frame-ancestors <EMBED_FRAME_ANCESTORS>` in place of
`X-Frame-Options: DENY`, and `X-Robots-Tag: noindex`. Every other path keeps
DENY, including other `/embed/` pages. `EMBED_FRAME_ANCESTORS` (a public
value in `vars`) is origins separated by spaces, or `https://*.` and a domain
of at least two labels, checked as the sandbox domain's `FRAME_ANCESTORS` is
(`worker/frameAncestors.ts`); unset, or with a bare wildcard, a path or
anything else, the policy is `'none'`. frame-ancestors checks every ancestor.
ChatGPT serves each plugin's view from its own subdomain of
`web-sandbox.oaiusercontent.com`, nested in a frame of the same origin inside
`https://chatgpt.com`, so the hosted value includes
`https://*.web-sandbox.oaiusercontent.com https://chatgpt.com`. That lets any
ChatGPT plugin's view frame `/embed`; the pass (below) is what keeps an
account out of every frame but this site's own view, and naming the panel's
exact origin would not cover the case the pass leaves open, a server that gets the panel's
own origin. The panel's view shows its origins when it cannot open, and
reports them to `panel_origins`, so the list can be narrowed or extended for
another host. The service worker
never answers `/embed` (it is in `navigateFallbackDenylist`), and in the
panel none registers.

**Claude showed the panel fallback in a live check on 2026-11-03.**
The hosted value also allows
`https://8f145b39f2855fffeaffba067d24140d.claudemcpcontent.com` and
`https://claude.ai`. Claude's
[documented sandbox origin](https://claude.com/docs/connectors/building/mcp-apps/getting-started#set-uidomain-for-claude)
for the optional `ui.domain` is the first 32 hexadecimal characters of SHA-256
of the full connector URL,
followed by `.claudemcpcontent.com`; the exact URL here is
`https://elaborat.ing/mcp`, without a trailing slash. The exact sandbox
origin and outer Claude origin are allowed, preserving the ChatGPT entries.
The resource currently omits `ui.domain`. In the live check, Claude invoked
`open_panel` for a synthetic project and file and rendered the fallback; its
visible Details listed
`https://8f51e8647d651821b352a5a4dac0d569.claudemcpcontent.com` and
`https://claude.ai`. That default sandbox origin differed from the documented
stable hash above. We have not added this observed default origin to the
allowlist.

[Anthropic's public issue tracker](https://github.com/anthropics/claude-ai-mcp/issues/40)
reports that Claude restricts nested iframes despite declared `frameDomains`.
The fallback branch was later identified by reading only two iframe DOM
booleans: `iframe#app` had no `src` attribute and was hidden. `load()` assigns
`src` to a replacement iframe before starting the ten-second readiness timer,
and the fallback does not remove it. This establishes that this instance
stopped at the view's check of the host's `sandbox.csp.frameDomains`, before
loading the iframe. The actual host capability array was not captured.
Our Worker allowlist cannot override the host's
`frame-src` policy. Setting `ui.domain` stabilizes an origin; it does not
establish that nested frames are permitted. Commit `d7c40fc` deployed neutral
tool-result and fallback wording with `panel-v7.html`; a live protocol check
confirmed that text and resource metadata. Functioning Claude panel rendering
remains unverified.

**Decision: the app in a panel also needs a pass only this site's server
issues.** `frame-ancestors` is the first line of defence. It trusts the
panel's origin, which comes from the widget domain the server declares.
Inside a chat, the browser keeps this site's storage under the chat's site,
so a session made in the panel is there for any frame of `/embed` under that
site. So the app shows nothing of an account until it has a pass, the second
line. The pass holds off another server that gets the panel's origin only
while no view of this site is open in the same tab: a page on the view's
origin can script a live view, take the pass in its result or ask
`panel_pass` for one, and frame `/embed` with it. That case is the same
whether `EMBED_FRAME_ANCESTORS` names the exact origin or the host's sandbox
domain, so it rests on the host keeping each plugin's view origin to that
plugin, as ChatGPT documents. The MCP server mints a pass with the
person's own token (`mint_panel_pass`, `supabase/schemas/panel_passes.sql`):
32 random bytes, kept only as a SHA-256 hash, good for 5 minutes and one use,
at most 10 per person (minting drops expired and used ones, and the oldest
past 10). The app reads `#pass=` when it starts and removes it from the
address at once (`src/features/embed/mode.ts`). Signed in, it redeems the
pass (`redeem_panel_pass`) before it reads any project: the database says
true only for a pass that exists, has not expired or been used, and belongs
to the caller, and only for the person's own session, not an agent's token,
and marks it used; every other case is the same false. Without a pass that
works, the panel shows only "Open this from elaborat.ing in your ChatGPT
sidebar." with Open in elaborat.ing, never the projects or a workbench, and
asks the view, once, for a new pass. Signed out, it shows the sign-in form
(what is typed there never reaches the page around it) and redeems the pass
right after sign-in. A pass is good for one page load: reloaded without one,
the page shows the placeholder, and the view mints a new one when it shows
the page again. Minting needs the person's token for this site, and a pass
goes only to this server's own view, in `_meta`. A pass is for the account
the chat connected, so a panel signed in to another account shows the
placeholder. Any of the person's own sessions or connected agents can mint a
pass for them, which opens nothing they cannot already read. Offline, a pass
cannot be redeemed, so the panel shows no saved projects there.

In the app, embed mode is decided once at start (`src/features/embed/mode.ts`):
opened on its own, `/embed/...` goes to the same page on the site; framed,
the router runs with `basepath: "/embed"`, so routes, links and project URLs
are the same as on the site. Only the projects and a project's workbench show;
any other page offers Open in elaborat.ing. The embed's chrome, sign-in and
messages to the view load in a chunk of their own (`EmbedRoot`): a compact
top bar with back to Projects, Open in elaborat.ing (sent to the view as
`elaborating-embed:open`, which opens it through the host, as it does a web
link tapped in a note) and Sign out; no
Settings, no legal footer, and project management (members, transfer,
archive, delete, leave, download, import) and Copy path left to the site.
Sign-in in the panel is the emailed code or a password (passkeys and GitHub
or Google need permissions or top-level redirects a frame does not get).
Light or dark comes from `?theme=` before the first paint and then from the
view's `elaborating-embed:theme` messages, and is not saved; the interface
uses the device's fonts (`html[data-embed]`). Questions before losing work go
through `confirmAction`, which shows the library's dialog in the panel, where
the frame may block `window.confirm`. Notes render in the `srcdoc` frame from
the start there, since the sandbox domain lets only the app's own site frame
its page.

**Decision: the panel follows the agent.** The panel is there to watch the
agent work, so when one of the person's agents saves a note, drawing or
diagram other than the one on screen, the workbench opens it, or brings its
tab forward, once the save has synced. After each change signal the project
page lists the project's agent changes (`AgentFollow`,
`src/features/agent-changes/follow.ts`) and takes the newest save made after
its first look by an agent of this person's: their own saves are never agent
changes, and another person's agent in a shared project is not followed.
Several saves in a row: the latest. It does not switch while the person is
in the middle of something in the panel: unsaved edits, or an edit still
finishing, in the file on screen; a key, press or wheel there in the last
3 s (the note's frame reports its own, as the page cannot see input in it);
a menu or dialog open; a comment being written or attached; a new file being
named. Nothing else shows then: the Agent changes count and the files panel
already show the save. A note or drawing opened this way starts empty, and
once its view shows that (the editors and the canvas load on first use; 10 s
at most) it takes its saved version as a newer one, so it is sketched in or
writes in by the paths above, all at once with reduced motion. That empty
start is never kept as a draft, and a file with edits kept on the device, or
a sync conflict, opens as it is. The site's own tab never follows. In the
panel a note or drawing takes a newer saved version only while it is on
screen, and once its views there have shown what they hold, so one behind
another tab sketches or writes in what an agent saved when it comes forward,
whoever brings it forward. Until then its older text, untouched, is never
kept as a draft, which would undo the save.

**Decision: the page never zooms on phones and tablets.** Page zoom is off on
purpose in the editor app (`maximum-scale=1`, `touch-action: manipulation`,
16px text controls on touch screens and iOS pinch gestures cancelled, in the
app and the preview frame), so the browser specs turn off axe's
`meta-viewport` rule; the drawing and diagram canvases keep their own pinch
zoom, and text size is adjustable in Settings > Reading, and in Display on a
shared file's page.

## Offline start

**Decision: once the build is precached and a project has completed offline
preparation, the app and that project start again with no network**: a reload,
a new tab or a browser restart. A partial opening preserves only files and
drafts already kept; it does not promise unavailable bytes or uncached code.
A service worker from
[vite-plugin-pwa](https://vite-pwa-org.netlify.app/), using Workbox's
generated worker (`generateSW`), configured in `vite.config.ts`:

**Progressive offline preparation (T56, T59):** a selected file can be read
while the project is only partly downloaded. The complete revision advances
only after validated bytes arrive. Interrupted preparation resumes from the
previous checkpoint. The whole-build precache below remains intentional
background work; registration after load alone does not establish absence of
contention on every network. Its inventory and offline guarantee are unchanged.

- **It precaches every file the build writes** except Cloudflare's `_headers`,
  Excalidraw's CJK drawing font, and Excalidraw's translations other than
  English (the app never sets its language, so they never load): every chunk
  including lazy ones, styles, workers, the fonts of the app's own interface
  and of drawings (Excalifont, the default for new text, among them), the
  preview frame (a chunk of its own, the `srcdoc` fallback: the sandbox
  domain's page is another origin's, which the worker never sees), the D2
  compiler, `.wasm` files and the license texts. That is about 44 MB, about 13 MB over the network. The worker registers once the page
  has loaded and reuses files already in the browser's cache. T59 verifies that
  requested text becomes usable while optional precache engines are blocked.
  Contention on representative production networks still needs post-deployment
  measurement. The largest chunks are over Workbox's 2 MiB default, so
  `maximumFileSizeToCacheInBytes` is 32 MiB, and `tests/browser/offline.spec.ts`
  fails if any other shipped file is missing from the precache list.
  Navigations fall back to the cached `index.html`.
- **Excalidraw's CJK drawing font is cached when first used.** Xiaolai is
  about 13 MB in 209 subsets, which few drawings need. A cache-first route
  keeps each same-origin font file the first time it loads, so CJK text works
  offline in the subsets this device has already shown; other characters fall
  back to a system font until the next visit online.
- **No other runtime caching.** Requests to Supabase, or to any other origin,
  never pass through a cache, so no credentialed response is stored.
- **Monaco's TypeScript, CSS and HTML language services are left out of the
  build** (`vite-plugins/monaco-language-services.ts`). Monaco's entry
  registers them, and their workers (about 8 MB) are built even though the
  editors, which use Markdown, MDX, JSON, plain text and D2, never start them.
  The plugin removes their imports from the entry, as the `features` option of
  Monaco's webpack plugin does, and stops the build if the entry changes shape.
- **Updates wait for the person** (`registerType: "prompt"`). A new version
  installs in the background and `src/features/updates/UpdateReady.tsx` shows
  "Update ready". The tab where it is chosen reloads into the new version;
  other tabs keep running until it is chosen there too, so the app never
  reloads by itself. While a page stays open it looks for a new version about
  once an hour, when it is in front and online
  (`src/features/updates/watchForUpdates.ts`), since the browser looks by itself
  only as a page loads. Workbox removes the old version's files from the cache
  only once the new worker activates. The first version takes over the page
  that installed it (`clientsClaim`), so lazy chunks come from the cache if the
  connection drops later in that visit.
- `public/_headers` serves `/sw.js` and `/manifest.webmanifest` with
  `Cache-Control: no-cache`, and the hashed files under `/assets/` as
  `immutable` for a year.

**Decision: Babel stays on 7.** Workbox bundles its generated worker with
`@rollup/plugin-babel`, which works only with Babel 7. The React Compiler's
Babel plugin is built on Babel 7 too: under Babel 8 it skipped every component
with a default in its destructured props, silently.

Browser tests block service workers (`playwright.config.ts`) except in
`offline.spec.ts` and the explicit precache journey in `progressive-project.spec.ts`,
because `page.route` does not see requests a worker answers and each test would
otherwise download the whole app. The harness's rendered
specs allow them: Playwright's blocking script throws inside the sandboxed
preview frame, and the harness registers no worker.

For concurrent worktrees, `ELABORATING_BROWSER_TEST_PORT_OFFSET=100 npx
playwright test` uses 4273, 4274 and 4275 for the app, harness and sandbox.
The default remains 4173 through 4175. A nonzero offset starts its own strict
servers instead of reusing another checkout's preview build.

## Packages

Versions are exact, and `bun audit` lists the known problems. Where a package
pins a version with one, `overrides` in `package.json` replaces it. Remove an
override once the package itself asks for a fixed version:

- `lodash-es`: pinned by Chevrotain, which Mermaid uses.
- `nanoid`: pinned by Excalidraw and by its Mermaid import.
- `dompurify` for Mermaid, which would otherwise share the version Monaco pins.
- `postcss-selector-parser`: pinned by the Tailwind typography plugin.
- `ws`: pinned by Miniflare, the local Worker.

What `bun audit` still lists (checked 31 December 2026):

- **DOMPurify 3.4.8:** Monaco has its own copy inside its build, which an
  override does not reach. The problems are in options Monaco 0.56 does not
  use (`IN_PLACE`, `SAFE_FOR_TEMPLATES`, `CUSTOM_ELEMENT_HANDLING`,
  `setConfig`). Check again when Monaco is updated.
- **glob and minimatch:** Workbox reads our own build folder with them when it
  writes the service worker. Nothing a visitor sends reaches them.
- **KaTeX:** Mermaid draws formulas with it. The problem needs a page that
  another fault has already changed, and Mermaid 11 does not take the fixed
  version.

## Manual steps

Steps outside automatic deployment. Some settings have no file-based home;
runtime secret provisioning also stays manual to preserve the narrow deploy
token. The [self-host guide](self-host.md) walks through the steps a new copy
needs. Repeat credential provisioning when rotating a secret.
(SMTP and SMS providers are not on this list: they go in `config.toml`, with
secrets supplied through `env()` from GitHub secrets.)

- **Access tokens:** create the two scoped tokens described under Deploys, for
  this project only. Scoped tokens expire after at most a year, so recreate
  them before then.
- **Optional agent preview runtime secrets:** before enabling the service,
  supply the separate `AGENT_PREVIEW_SECRET`, `SUPABASE_PROJECT_ID` and fixed
  HTTPS `AGENT_PREVIEW_ENDPOINT` to
  `bun scripts/configure-agent-preview.ts supabase` under a local Supabase CLI
  identity with `edge_functions_secrets_write` permission. Store the same
  secret in GitHub for the Cloudflare app job. CI does not write Supabase
  runtime secrets, and its deploy token must not gain that permission. The
  background `drawing-previews` function uses these values; MCP reads do not
  contact the renderer. Database dispatch reuses the existing Vault embed key.
  The stored pipeline is deployed and its credential is provisioned. Hosted
  saves and replacement are verified in the [scope](agent-visual-previews.md).
  The setup command is in the
  [self-host guide](self-host.md#optional-visual-previews-for-agents).
- **Secret API key for the database:** create one (the hosted project names it
  `embed_worker`) for the embed pipeline; event delivery (`send-events`)
  uses the same one. The `drawing-previews` dispatcher also reuses it.
  The platform creates keys; the CLI can only list them.
- **Email provider:** an account with a verified sending domain and SMTP
  credentials. The hosted instance uses AWS SES, which sends only to verified
  addresses until AWS grants production access.
- **JWT signing keys:** the project must sign with an asymmetric key. New
  projects already do (the hosted project publishes an ES256 key); older
  projects switch in the dashboard.
- **Passkey and WebAuthn settings:** `config push` doesn't send them yet.
  Turn passkeys on in the dashboard (Authentication, Passkeys) with the
  relying party values from `[auth.passkey]` and `[auth.webauthn]`.
- **Custom OIDC providers:** dashboard or Auth Admin API only.
- **Cloudflare API token:** create one from the "Edit Cloudflare Workers"
  template, limited to your account and zone. The deploy build needs
  `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` in its environment;
  they are public, but supplying them at deploy time rather than committing
  them keeps forks from building against the hosted project.

## Testing

**Useful-content coverage (T59):** bundle budgets and readable-content checks
cover different milestones. Controlled delayed, failed and out-of-order work
proves requested text and ready assets remain usable. Source-only and hidden
previews defer unseen work. Cold, cached and offline opens, public revocation,
navigation, stale work and complete-package invariants have browser and unit
regressions. [Progressive loading](progressive-loading.md) records sanitized
measurements, test evidence and the limits of local and hosted baselines.

**Decision:** unit tests cover pure logic (the editor, anchoring, sync) and
run with `bun run test`. Edge Function tests run on Deno with `deno test` in
each function's folder, against a fake Supabase client; the MCP server's tools
are called through a real MCP client, so input validation is tested too.

**Decision:** database tests use pgTAP, Supabase's documented approach, in
`supabase/tests/`. They set the role and JWT claims to act as different users,
and prove grants, isolation between users, the save protocol and the agent
rules. They run on a throwaway local stack built from the migrations:
`supabase db start`, then `supabase test db`. CI runs them on every pull request
against a database upgraded from each shipped migration history
(`scripts/check-migration-upgrade.sh`).

**Decision:** browser tests use Playwright with axe, in Chromium and Firefox,
against production builds: the app, and a test-only harness page
(`tests/browser/harness/`) that mounts real components built with the app's
plugins. Each accessibility check has a positive control that plants a known
violation, so a check that can no longer fail is caught. CI runs them on every
pull request.

Every spec takes `test` and `expect` from `tests/browser/fixtures.ts`, so a
test fails when the app shows an error it did not expect, even one gone by the
time the test ends: an uncaught exception in any page or frame, or an alert or
a failed save or sync status on screen. What the browser or Playwright reports
by itself does not count (`notTheApps` there). A test that shows an error on
purpose says so with `appErrors.expect("<part of its text>")`. Console errors
are not checked: failed requests log them, and offline journeys make those on
purpose.

Database changes are verified on that throwaway stack, then auth and function
changes on the hosted project after they deploy.
