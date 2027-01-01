# Web and mobile feature parity

Use one implementation for each project operation. A person opening the same
saved file on a phone and a desktop should see the same source, permissions,
revision and available operations. The layout and input method can differ.
Local projects and unsynced drafts belong to the device that holds them.

## iOS review for build 6

Use the [C6.3 implementation record](apple-c6.md) for the Swift development
branch, including screen identifiers, acceptance evidence and outstanding
device and service checks. See the [build 6 upload](apple-delivery.md#swift-build-6-for-internal-testing)
and the [web integration handoff](web-handoff.md).

## Why the iPhone app shares the workbench

**Decision.** Build the iPhone and iPad shell in Swift. Continue supporting
the existing Expo clients and Android through the same versioned workbench
operations. Track the replacement in the [Apple acceptance record](apple-delivery.md).
Keep one implementation of what an edit
means, who may make it and how it becomes a saved revision. A native text
field can give someone the iPhone keyboard immediately. Rebuilding rich MDX
editing would also mean reproducing how an edit beside a custom component
maps back to Markdown, how undo restores it and where a comment stays
anchored. Each new editor feature would have to preserve those rules twice.

### Cross-platform return and editing behaviour

| Surface | Behaviour to preserve | Regression coverage |
|---|---|---|
| Swift | Projects opens a file list. A document pushes once. Changing Source or Rendered stays in place. Back can keep a local draft after persistence succeeds. | `apple/UITests/Journeys.swift` |
| Compact web and Android workbench | Back from a file selected in Files returns there. Another Back leaves the project. Forward or reselecting the note restores the editor and its draft. Search and document links keep their own return destinations. | `tests/mobile/workbench.spec.ts`, `chrome.spec.ts`, `accessibility.spec.ts`, `polish.spec.ts` and [Android system Back](../mobile/README.md#android-system-back) |
| Desktop | Writing in Rendered keeps Focus active. A plain link click shows choices. Command-click or Control-click follows it directly. | `tests/browser/focus.spec.ts` |
| Shared conflict handling | List retained paths only when a copy exists. Saved versions sync with the project. Unsaved edits remain local. | `tests/browser/conflicts.spec.ts` and `sync.test.ts` |
| Native comments | A preflight refusal leaves text editable. An uncertain submission keeps its identity and text for retry. | `mobileComments.test.ts` and the native comment journeys |

Browser coverage checks the shared workbench. Run host-specific gestures,
keyboard and upgrade checks separately on Android and iOS.

On a Pixel 7 emulator running Android 17, a local release build passed
both edge swipes from a guest note to Files and out of the project.
Opening the project again showed Files. The document arrow and system
Back followed the same route. A link reached the note both after a cold
launch and while the app was running. In fullscreen the first Back restored
the controls. Leaving the guest start screen returned to the launcher.
These checks used a local workbench and did not exercise a signed-in account.

For example, the iPhone presents the comment sheet and keyboard. The shared
editor identifies the selected passage and saved revision, and the shared
comment operation checks access when the person posts. For a Google Docs
export, the shared exporter creates the editable DOCX. iOS hands those
bytes to Files or the share sheet. Both are places where a native control
can improve the experience without changing the document.

The workbench owns the offline save queue. The previous iPhone host used SQLite
to protect unacknowledged native typing. The Swift host checks for these
records when a matching file opens. The [simulator recovery test](../apple/README.md#interrupted-source-edits-on-upgrade)
covers an unconfirmed edit, a newer local edit, deferral and relaunch.
New typing uses the workbench draft store. A change to the rich editor can
reach both clients through the web update flow. A new iOS capability ships
in a binary, with the shared workflow available to older supported builds.
The [release procedure](#how-a-change-ships) and [validation record](../mobile/README.md#validation-record)
explain how to check both paths. The [Mac proposal](macos-plan.md) uses the same ownership rule.

## Architecture choice

| Approach | What it buys | Ongoing cost |
| --- | --- | --- |
| Build a native renderer for every editor | Full control over accessibility, keyboard, selection and touch | Document rules and sync can still be shared. Each renderer needs its own implementation and fidelity tests for Markdown, embedded files, custom MDX, source editing, drawings and diagrams. |
| Ship only the responsive website or PWA | One application and immediate access to deployed web features | OS link routing, document handoff and installed-app navigation depend on the browser. |
| Share the workbench and use native controls for device interactions | One editor and sync implementation, with native links, navigation, search and file sharing | Every web-engine or OS boundary needs its own acceptance tests. Platform capability changes can require a new signed binary. |
| Move selected screens to native and share the document operations | Native typing, accessibility and offline navigation can improve independently while both apps use the same product rules | Each native screen needs compatibility tests against the web release. Moving storage also requires a migration for unsynced device data. |

The mobile app currently shares the workbench. Its persistent system WebView loads
the workbench from the configured origin. The router, Supabase session, file
permissions, IndexedDB drafts, conflict handling, sandboxed previews and
service-worker update prompt belong to that workbench. Desktop and phone see
the same deployed web feature once each client accepts the web update. A
client using a cached offline release catches up after reconnecting. The
native app has its own on-device web storage, separate from Safari or Chrome.

Incoming document updates use the same workbench on every surface. The
automated `concurrent-updates.spec.ts` journeys check incoming edits above,
within and below the reading viewport, a caret left outside the viewport,
and read-only collaborators. These journeys run through the phone Chromium
and WebKit parity checks. `save-continuity.spec.ts` checks the desktop sidebar,
tabs and preview during local saves and background sync; the library's unit
checks also cover another browser tab updating the shared local database.

In the Swift app, [the scene delegate](../apple/App/App.swift) checks
incoming links at launch before considering a restored project path.
Each window owns a navigation stack. A link to a project open in another
window goes to [that window](../apple/App/ProjectWindows.swift).
A running workbench receives the link through the shared router and its
departure checks. Account callbacks are excluded from scene restoration.

In the older Expo iPhone app, the shell subscribes to incoming URLs before reading both the
cold launch URL and the one Expo retained while JavaScript was starting.
A newer live link takes precedence. The trusted destination can replace
the first loading page, and callbacks from the replaced web view are
ignored. [Incoming link handling](../mobile/src/incomingLinks.ts)

Native code owns incoming links, hardware back, the workspace tools sheet,
the system browser and share sheets. A native file search draws from the
active workbench's file list and returns selections to its guarded router.
Exports use the bytes produced by the existing web exporter. The app hands
those bytes to the OS in a temporary file. Only the top-level trusted
document can use these adapters. A custom MDX component keeps the web
sandbox's existing permissions.

[Live notes](live-notes.md) are in the shared editor, on desktop and mobile, where
live editing is on. It is off, so notes keep their drafts on the device until Save
on both. The shared version history names versions that were typed live, on both.
Phone browser profiles check going live, an earlier draft, offline and back
(`tests/browser/live-editor.spec.ts`), who is in a note, what changed and how it
is saved (`tests/browser/live-modes.spec.ts`), restoring a version and undoing an
agent's change while others type (`tests/browser/live-history.spec.ts`), a picture
chosen on a phone (`tests/mobile/live-images.spec.ts`), and the app's own source
editor typing beside others, with an offline Save
(`tests/mobile/sync-conflicts.spec.ts`). The phone app
opens what changed and how a note is saved from "Saving and updates" in the file's
actions, because the header is its own. Its source editor
reads the text again when others changed it, and its edits are placed in the
newest text (`mobileSource.ts`). Installed devices still need their own checks of
composition, dictation, backgrounding and recovery.

### iOS and Android comment sheet

In a saved project note, selecting text and choosing Comment opens the
[SwiftUI discussion sheet](../apple/App/Comments.swift) in the Swift app.
UIKit hosts the sheet and the [text field](../apple/App/CommentField.swift).
The Expo clients use the [React Native sheet](../mobile/src/CommentSheet.tsx).
The browser keeps its web panel. Each native sheet can post, reply,
receive changes to the thread and reveal the passage in the existing editor.
The editor keeps the anchor and saved file revision. It checks the active
account, route and permissions when it receives a command. The phone reuses
the same submission ID and text after an uncertain send. Both composers
use the same Unicode length rule.
[Shared contract](../shared/commentContract.ts) · [Workbench adapter](../src/features/comments/mobileComments.ts)

More actions opens the full comments panel. The full panel also handles the
discussion list, link discussions, resolved threads, discussions already
over the transfer limit when opened, and editors outside project notes. If
replies push an open thread over the limit, the phone keeps the draft and
shows the newest complete messages that fit. An incoming project link waits
until the discussion closes. If a thread disappears with an unconfirmed
reply, Swift cancels that link. Copy reply and Close still work locally.
Reopening the same thread in the same scene and account can resume the
original submission. Capability detection keeps the web composer
working with older installed apps and current Android builds. This change
ships as a compatible web release and an iPhone binary. The [validation
record](../mobile/README.md#validation-record) tracks the separate browser,
installed-app and physical-device results.

### iPhone and iPad library, source and sync

The native project library reads the same account's project list as Home. It
shows categories and filters titles. The Swift app pages through results. The
first unfiltered page groups pending invitations and deleted projects into
one row. It opens the same management page as the Projects menu, where a
person can accept invitations, download unsaved changes or dismiss a deletion
notice. The row disappears when both counts reach zero. Manage projects also
provides access to members and account settings. Global search matches
project titles, file names and document contents through the existing
access-controlled services. Offline search uses cached titles and
file names. File search and deep links enter the same guarded router.
Returning from a search result restores its query and scroll position. Query
changes replace the search entry without adding back destinations.

Inline search stays in the Projects or folder list. Swift filters loaded
project titles locally. Clearing the field or cancelling restores the
unfiltered rows. Show known matches while reading the rest of the list.
An incomplete read needs a loading notice or an error with retry. Only
a complete search can report no matches. All files runs asynchronously.
When the user switches scopes or repeats a query, only the current
operation can update the results. Both lists accept 200 Unicode scalars, matching the
shared search commands. A longer query stays editable and replaces the
rows with a length notice until the query is shortened or cleared.
[Search checks](../apple/UITests/Journeys.swift) cover all three actions.
For the same query, keep previous hits during refresh only while they
remain accessible. Otherwise show Searching until the new answer arrives.
Visible Swift windows sharing the same browsing history refresh favourites
when another window adds or removes one.

Changing access requires a fresh member list after a lost response,
including a server failure after recording an invitation. A role change
requires the member, previous role and original invitation time. Missing
or empty times require a fresh decision.
See [membership and recovery checks](apple-review-78.md).

In the Swift file browser, Back from a search result keeps the filter
visible for both a file and a folder. Resetting search returns to the
same visible row, including on later pages. If a name changed during
search, reload through the previous page before restoring the position.
The [large simulator guest](../apple/README.md) includes 150 notes for
this check.

UIKit owns the Projects navigation stack, bar, menus and interactive
back gesture. The Swift project folder uses the native Add menu and Files picker.
A long press on a writable entry offers rename, move, duplicate for files,
and a deletion review. A folder change keeps the list visible while a new
or duplicated file opens in its editor. The shared store performs the write.
The persistent workbench remains mounted behind Projects so its
bridge and pending edits survive a native transition. Actual navigation-bar
bounds and safe-area insets reach the workbench through a scoped bridge.
Full screen hides the bar while keeping its exit available. Native menus
reject stale document scopes and disabled actions. Older shells retain the
web controls. Android continues to use the shared compact workbench.
The Swift host disables WebKit history gestures. UIKit commits a return
after the pop completes and restores the search entry when applicable.
Dirty documents disable interactive Back and offer Save and close.
The Expo client still switches gesture ownership between WebKit and UIKit.

Source opens in place using a lazy CodeMirror view on touch devices. Syntax
highlighting, wrapping, selection, undo, redo and saves share the existing
source buffer. Tap writable text to start editing. Hide keyboard blurs the
editor, and More source tools transfers text and selection to Monaco.
D2 Save preserves the layout. Regenerate explicitly rebuilds it.
Remote saves preserve the visible source line independently of an old caret.

While touch Source has focus, Markdown and MDX use Command on Apple
devices and Control on Android with B for bold, I for italic and the
backtick key for inline code. The toolbar and keyboard apply the same
patch. Repeating the command on the selected words removes just that
format. The explorer and panel shortcuts must leave this selection alone.
Code views for drawing JSON, D2 and plain text omit Markdown formatting.
Tests in `tests/mobile/c5-documents.spec.ts` check the saved source and
shared undo. `tests/mobile/c5-canvas.spec.ts` checks that diagram and
drawing source remain unchanged.

Earlier iOS source sheets used a native multiline input and SQLite recovery
for unacknowledged edits. Those recovery records remain supported: a pending
journal opens that recovery flow before inline source. Current inline editing
uses the workbench's IndexedDB draft and sync queue, like rendered editing.
Deleting an account clears its recovery records; signing out preserves its
local work for the next sign-in. Physical dictation, marked text and mail-app
link handling still require device acceptance beyond simulator checks.

On the shared search page, Back from a result restores the search and the
place in its results. Typing changes the search's own history entry.

Backgrounding the app requests a draft flush. Returning to the app rechecks
project access, open files and discussions because a sleeping phone can miss
Realtime messages. A previously prepared offline workspace can run in its
existing WebKit store. First-time setup requires a connection.
[Library](../src/features/projects/mobileLibrary.ts) · [Source operations](../src/features/workbench/mobileSource.ts) · [Native recovery](../mobile/src/sourceJournal.ts)

## Android WebView compatibility

Android can call `shouldOverrideUrlLoading` for an iframe. In
`react-native-webview@14.0.1`, the Android client drops the frame indicator
before handing the URL to React Native, which labels the event as a top-level
navigation. Opening a rendered note can then send its sandbox URL to the
system browser. [Android WebViewClient](https://developer.android.com/reference/android/webkit/WebViewClient#shouldOverrideUrlLoading(android.webkit.WebView,%20android.webkit.WebResourceRequest))

The mobile package pins a Bun patch to this dependency version. The Android
client checks `isForMainFrame()` before delegating. WebView handles subframe
loads in place, under the workbench's existing sandbox policy, and the native
shell routes top-level links. When upgrading the dependency, check its Android
callback and exercise a rendered note and an external link on a device.
[Android WebResourceRequest](https://developer.android.com/reference/android/webkit/WebResourceRequest#isForMainFrame()) · [Bun dependency patches](https://bun.com/docs/pm/cli/patch)

The patch also tracks main page loads separately from history changes.
Otherwise, a preview frame loading during Back can leave the running
app waiting for a page that has already loaded. Repeat the
[cold and warm link checks](../mobile/README.md#android-system-back)
when updating WebView.

The same patch connects the Android WebView to Credential Manager for the
workbench's passkey actions. It includes AndroidX Credentials 1.6.0 and its
Play Services provider, and enables app-scoped WebAuthn when the installed
WebView advertises support. Passkey acceptance requires the site's Digital
Asset Links association, the signed app's origin in the relying party
configuration and a registration and sign-in on a supported Android device.
[Android WebView authentication](https://developer.android.com/identity/sign-in/credential-manager-webview) · [AndroidX Credentials releases](https://developer.android.com/jetpack/androidx/releases/credentials#1.6.0)

## How a change ships

1. **Implement product behavior once.** Add ordinary features to the shared
   workbench. For a phone-specific control, connect it to the existing
   controller or operation. Make it possible to reach the shared workflow on
   older supported binaries. Give a new bridge capability its own version.
2. **Map the behavior to a check.** The inventory covers routes and feature
   directories. Each entry names its shared tests and, where appropriate, a
   device action. New routes need an entry. A same-named feature and browser
   suite are picked up automatically. Tag a representative shared Playwright
   test `@mobile-parity` or list a dedicated `tests/mobile/` spec for the
   feature. CI reads the finished test report and requires a passing check
   from that feature’s list on both phone engines. Skipped tests do not
   count. A change inside an existing feature
   should extend that feature's tests. MCP chat cards require a chat host,
   and the local development assistant requires its local service. The
   inventory records those product boundaries explicitly. [Feature inventory](../mobile/parity.json)
3. **Exercise the web change before deployment.** The mobile job in the same
   CI workflow that gates web deployment checks the inventory, type-checks
   the shell, runs its tests and exports both native JS bundles. It runs
   phone-sized touch Chromium and WebKit against the candidate production
   web build. The desktop and server jobs continue to exercise the broader
   shared feature suites. The Swift job checks formatting, decodes sample
   responses from the web adapter, tests WorkspaceKit in Debug and Release
   and builds for the simulator and device without signing. Installed
   journeys and [signed export checks](../apple/README.md) run separately.
   Changes to the Expo app or its shared contracts also trigger an unsigned
   physical iPhone Release archive and an arm64 Android Release compilation. CI retains its development-signed APK for
   testing for seven days. [CI](../.github/workflows/ci.yml) · [Phone journeys](../tests/mobile/workbench.spec.ts)
4. **Exercise native changes on installed builds.** For changes to auth,
   navigation, storage, file handling, editors or accessibility, test the
   affected journeys on iOS and Android before calling the feature verified.
   Use an HTTPS staging copy of the candidate web revision. Run the candidate
   shell and the oldest shell version still supported against it. For each
   distributed iPhone build, add its public build number and exact source commit
   to [supported builds](../mobile/supported-iphone-builds.json). TestFlight
   0.1.0 (1) was built from `6c820cb7dbcd4a6de9c8313aef6ddfe12c941dd7`.
   The two 0.2.0 TestFlight releases were build 3 at `6551049` and
   build 4 at `323a657`. Build 2 was a direct development installation.
   [Swift 0.3.0 (5)](apple-delivery.md#swift-build-5-for-internal-testing)
   shipped to internal testers from `66b01716`. Build 6 was uploaded from
   `7f515ccb`. Its compatibility run uses the test changes through
   `9521eb03` with the original bridge. Each Swift WebKit suite loads the
   shipped `apple/App/Workspace.js` with a simulated native receiver. Test
   the signed app separately for the upgrade, system gestures and sign-in.
   The build 3 and 4 test copies open More tools to reach Fit after leaving
   fullscreen. They also wait for the library and search requests to
   settle before a full navigation tears down their WebKit pages. Their
   bridges and zoom assertions stay unchanged. Every test copy takes the
   stand-in backend and the error check (`tests/browser/fixtures.ts`) from
   the candidate web revision, because both belong to the web build.
   CI runs each recorded revision’s bridge controllers and iPhone WebKit
   journeys against the candidate web assets and mock backend. Build 1’s
   test checkout adds the module marker Playwright needs for the bridge
   imports. Its save-and-reopen journey waits for the pending review request
   before reloading. Installed checks include a cold launch, warm link with
   an open draft, session switch, interrupted save and offline restart for
   changes that affect those paths.
5. **Coordinate releases across the store boundary.** Web-only changes use
   the existing web release and update flow. A new native dependency,
   entitlement, intent filter or bridge previously absent from a binary ships
   in a new native build. Ship the compatible web fallback first and
   capability-detect the enhancement. If a feature cannot work on supported
   shells, gate its rollout on both platforms until compatible builds are
   available. Record the web commit, native build, OS, device, test and result
   in the release record.

### Database rollout for private comment handoffs

The integration keeps the original migration IDs for the three private
handoff migrations dated November 10, 2026. A database that already applied
the November 16 preview migrations can have an earlier gap in its migration
history. The local upgrade started from all 40 main migrations, added the
three handoff migrations, and passed all 1,332 database assertions. A prior
Ask retained its revision cursor and generated no duplicate notification.
Deployments use the pinned CLI to compare local and applied migration IDs,
reject unknown historical gaps, and dry-run the push before applying it.
Only the three handoff migrations and the three November 16 preview migrations
may fill earlier gaps on the two established deployment histories. Fresh
installations apply the normal ordered history. CI replays both histories
against disposable databases and runs the complete database test suite.
[Supabase CLI migration options](https://supabase.com/docs/reference/cli/supabase-db-push)

## When to move a screen to native

### Current iPhone and iPad implementation

The Swift candidate uses UIKit for Projects, folder lists, search,
navigation, menus and system presentation. SwiftUI hosts the discussion
and reading controls. The workbench in WKWebView owns Source, Rendered,
drawings, diagrams, draft persistence and sync. Switching editor mode
keeps the same native controller. The [Apple delivery record](apple-delivery.md)
tracks the current build and which checks still require hardware.
Moving the sync engine to native storage is a separate decision once a full
workspace must run independently of WebKit. Web releases can reach the current workbench
through its existing update flow. A new native screen has its own release
cycle, so its capability and compatibility tests become part of shipping the
corresponding web feature.

| Area | Keep one implementation of | Where iPhone can use native UI or storage |
| --- | --- | --- |
| Project library and sync | Account partitions, version checks, idempotent saves, retries and conflict resolution | [UIKit Projects](../apple/App/Projects.swift) displays the shared library. The [sync engine](../src/features/project-storage/sync.ts) still uses the web store. Swift reads the previous SQLite journal for upgrade recovery. |
| Comments | Permissions, threading, replies and the mapping from selected text to a saved source revision | Display the thread in a native sheet. The existing controller coordinates selection and reveal. The comment store reads threads and sends mutations. [Controller](../src/features/comments/controller.ts) · [Store](../src/features/comments/store.ts) |
| Source and rendered editing | Original Markdown/MDX, source ranges, edit transactions, one undo history, embedded-file sessions and custom-code isolation | [The native editor controller](../apple/App/Editor.swift) owns chrome, safe areas and keyboard clearance. The workbench edits the [source buffer](../src/features/source/sourceBuffer.ts) in place. |
| Google Docs export | One validated document snapshot, asset graph and [DOCX exporter](../src/features/exports/googleDocsExport.ts) | Use Files and the system share sheet for delivery. Keep DOM-dependent component rendering in its isolated renderer. Direct publishing to a Google account and simultaneous document editing are separate features. |

Google described sharing business logic in Docs for web, Android and iOS
using Kotlin Multiplatform. Notion described gradually adopting native Home,
Search and persistent data access while continuing to render pages with web
technology. These precedents support choosing a boundary per feature.
The shared TypeScript runs in the workbench on all three platforms.
[Google engineering](https://android-developers.googleblog.com/2024/05/android-support-for-kotlin-multiplatform-to-share-business-logic-across-mobile-web-server-desktop.html)
· [Notion engineering](https://www.notion.com/blog/notion-on-android-is-now-more-than-twice-as-fast-to-launch)

### Original implementation sequence

This sequence records the earlier Expo work and the criteria for each step.
The December 2 iPhone build included the native library, source field and
comment sheet. A physical iPhone launched the signed Release build and
opened the sign-in form and the guest welcome note through incoming links.
iOS also opened a production HTTPS project link in the app, where a native
source edit survived a cold restart. The
[device record](../mobile/README.md#december-2-production-iphone-acceptance) lists
the remaining checks. Moving the workbench’s full offline store to SQLite
is conditional on the need described in step 4.

**1. Establish the reference on a physical iPhone.** Use a signed Release
build and the corresponding web revision. Open a project link from Messages,
edit a saved note, see the change on desktop, then edit it offline and
reopen it after quitting the app. Record time from tapping the link to
readable text and to the first accepted edit. Include a slow unrelated asset.
The signed build installed in place on the physical phone. On a cold HTTPS open, its saved guest note was readable within 1.510 seconds and its next native edit appeared within 4.713 seconds. A Messages tap, cross-device sync and offline editing with a slow unrelated asset still need physical verification. [Delivery record](../mobile/README.md#december-2-production-iphone-acceptance)

**2. Make comments the first native feature that writes shared data.** Keep
the current workbench in charge of authentication and document saves. Give
the phone sheet small, versioned operations for reading visible threads,
posting a reply and revealing an anchor. The active editor supplies the
stable file ID, saved version, selected quote, context and UTF-16 source
offsets. The sheet uses the same role-filtered data as the web panel.
Invalidate the sheet's session on an account or project switch. Keep the
shared panel reachable for actions the sheet does not yet implement.
[Comment selection](../src/features/comments/useNoteComments.ts) · [Anchors](../src/features/comments/anchoring.ts) · [Visibility and write rules](../src/features/comments/context.tsx)

The first deliverable is one round trip. Select a sentence next to an emoji
on iPhone, post a comment, reveal the same sentence on desktop and reply.
Open the reply on iPhone. Repeat after renaming the file and after deleting
the quoted text. Check a commenter who cannot edit the document, a viewer
who can only read, and a disconnect during submission. Comment writes
require a connection today. A retry with the original thread ID must produce
one thread.

**3. Separate document operations as each native feature needs them.** Start
with the modules already used by the web app. Extract browser-independent
TypeScript into a shared module when the iPhone needs to import it. Both
builds then consume the same source and run the same input/output fixtures.
Keep DOM selection, navigation, file pickers and database access behind
platform-specific interfaces. Validate messages between runtimes, scope
them to the current session and return explicit results for stale edits.
Only the trusted editor host may call project operations. Rendered MDX and
custom components keep their existing sandbox.
[Native file finder example](../src/features/workbench/mobileFiles.ts) · [Source transaction checks](../src/features/rendered/sourceTransaction.ts)

For source mode, trial an iOS text view against the shared buffer. Keep
keystrokes, selection and in-progress keyboard composition in the active
editor. Send bounded text changes, and group them into the same undo steps
as other edits. Verify dictation, marked text, VoiceOver, paste, undo,
MDX/D2 completions and a remote change during composition on an iPhone.
Monaco's maintainers list mobile as unsupported. Keep the desktop editor
and use the phone results to select the mobile input implementation.
[Source buffer](../src/features/source/sourceBuffer.ts) · [Completion provider](../src/features/source/completions.ts) · [Monaco FAQ](https://github.com/microsoft/monaco-editor#faq)

For rich editing, keep the ProseMirror view with its Markdown/MDX source
mapping in a shared editor surface. Exercise the same edit in each host,
including a list beside a custom MDX component and an inline embedded file.
Compare the resulting source and the effect of undo. A native rich editor
would need to pass these same cases before replacing that surface.
[Rendered edit mapping](../src/features/rendered/fluidProjection.ts) · [Embedded documents](embedded-documents.md)

**4. Revisit sync ownership only if native screens need independent
offline access.** This is a future option. A replacement store must
implement the existing transaction interface. Have one owner
per installation for refreshing the session and draining pending saves.
On reconnect or return to the foreground, recheck access and the server
revision. A sleeping phone can miss change notifications.
[Account partitions](../src/features/projects/account.ts) · [Project changes](../src/features/project-storage/changes.ts)

For an existing installation, stop accepting new edits, flush open drafts to
the existing store and suspend sync. Copy and verify each partition, then
durably record which store owns it before editing and sync resume.
Include the device-local project, base revisions, staged image bytes and
pending mutation IDs. Test interruption before and after switching stores,
and after the server saves a change but before the phone receives its
acknowledgment. After switching, any fallback web editor on that iPhone
must also write through the SQLite owner. Pin a compatible editor host for
recovery until a new one is verified. Other devices can migrate independently.
[Storage interface](../src/features/project-storage/database.ts) · [Retry tests](../src/features/project-storage/imageSyncRetry.test.ts)

At that point a native project library and file search can open cached
content without starting the web workbench. A deep link should prioritize
the requested file, load the editor it needs and continue indexing other
files in the background. Verify a cold offline open of a previously cached
note and an online open after the account lost access while the phone slept.
[Loading requirements](progressive-loading.md)

**5. Apply the parity rule to every feature release.** Use the same fixture,
actions and expected outcome for desktop and the supported iPhone builds.
For example, compare the text, headings, tables and images imported into
Google Docs from both exports, then verify iOS Files and sharing separately.
Exercise the candidate web release with the oldest supported iPhone build
and the candidate iPhone build. Where a new control needs an updated binary,
provide the existing web workflow on older phones or release the feature on
both platforms once the required build is available. Record real-device
results for OS behavior, including an in-place update with an offline draft.
[Release procedure](#how-a-change-ships) · [Google Docs export](google-docs-export.md)

### Deciding when to replace a renderer

Choose a concrete phone problem and measure it on a device. File finding,
photo capture, keyboard behavior or accessibility focus are good candidates
when an OS control improves the task. Share the data contract and acceptance
fixtures first. Run the same user journey against both interfaces, including
read-only accounts, archived projects, stale revisions and pending drafts
where applicable. Retain the shared route until the native version passes.
For the rich editors, the high-value tests are source fidelity, touch
selection, undo, diagram edits and retained drafts after interruption.

The inventory can detect a missing mapping or test file. Evidence of
behavior comes from running the journeys. Phone-sized browser tests cover web
engines. Installed-device checks cover OS keyboards, file providers,
verified links, passkeys, screen readers and storage eviction. Release status
and run instructions live in the [mobile app README](../mobile/README.md).
