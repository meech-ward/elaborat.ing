# Native Apple application

The Swift iPhone and iPad target replaces the React Native host in stages.
It shares the web editors, account, permissions, document history and sync.
The existing mobile client remains available for Android, older iOS builds
and upgrade comparisons. Swift Lab is an isolated guest experiment.

See the [C6.3 implementation record](apple-c6.md) for the screen-by-screen
review and the [web handoff](web-handoff.md) for integration with main.

## Swift build 7 for internal testing

On 31 December 2026 at 05:12 UTC, App Store Connect accepted **0.3.0 (7)**
for internal TestFlight. At 15:25 UTC, App Store Connect showed **Testing**
for the **Personal devices** internal group. No build 7 install was recorded
at that check.

| Component | Released source or result |
| --- | --- |
| Swift app, bundled bridge and [mobile preview](https://mobile-preview.elaborat.ing) | `94cb21bc23e3108efad27211b51692acc01f1505`, Xcode 27.3, `ing.elaborat.mobile` |
| Signing | Verified archive, IPA, provisioning, entitlements and symbols. Matching arm64 UUID `7E5B534E-C829-3B10-9629-B01C6E927085`. Xcode uploaded symbols with the binary. |
| Shared database | `20261231002014` and `20261231032222` applied. All 57 migration identifiers matched. Verified the invitation and conditional role functions and grants. |
| Shared edge function | `share` version 222, JWT verification enabled. Unauthenticated POST returned 401 and OPTIONS returned 200. |
| Mobile preview | Worker version `7d349d93-f0a5-4b81-a7e2-c25b2afe60e2` replaced build 6's preview. All 483 hosted checks matched after propagation. |

Release order was database, share function, mobile preview, then internal
upload. The shared backend also serves the website. The production website
bundle and hosted staging were left unchanged. See the [web handoff](web-handoff.md)
before deploying either branch.

### Verification for build 7

- 2,179 database assertions and 13 share handler tests passed locally.
  Rehearsing the staging history first passed all 44 membership assertions.
  Rehearsing the reverse order on a disposable database passed all 2,194
  assertions. The local staging integration passed 17 handler tests and four
  migration script tests. No actual invitations were sent.
- WebKit compatibility passed for builds 1, 3, 4, 5 and 6 with 22, 41, 41,
  74 and 77 checks. The build 7 workbench passed 32 checks. Two guest
  upgrade checks exercised the previous editor cache. The app association
  files were checked at both origins and Apple's CDN.
- On an iOS 27.3 iPhone 18 Pro Max simulator, Release build 6 created an
  unsaved local draft against the previous preview. After the preview
  update, installing Release build 7 over it preserved the exact Markdown.
  The draft saved, survived relaunch and rendered its link with no pending
  Save action. For the preparation step only, the build 5 test's older
  button labels were replaced with `enter()` and
  `createItem("New note", name: upgradeDraft)`. The recovery test ran
  unchanged. The simulator can move its data directory during an install.
  Verify the content instead of comparing container paths.

An actual TestFlight update over build 6 with unsynced account edits, real
mail, authentication, two-account access changes and the remaining
[hardware checks](#remaining-release-checks) are still outstanding.

## Swift build 6 for internal testing

On 29 December 2026 UTC, Xcode uploaded 0.3.0 (6) for **internal TestFlight
only**. App Store Connect confirmed **Testing** for the existing internal
group. The build's What to Test instructions were saved. That confirms
availability. The checks below used a simulator for the installed upgrade.

| Component | Released source or result |
| --- | --- |
| Swift host and bundled bridge | `7f515ccbf6ff3a4e7614ea80d0f8fd94c007fc30`, Xcode 27.3, `ing.elaborat.mobile` |
| [Mobile preview](https://mobile-preview.elaborat.ing) | `8ac31916b07445f685bf37f22a8ae387a0ca8d4b`, worker version `fa4e5d5d-47cd-4ea4-bcf0-0711e079720e` |
| Previous preview | `81075c9e`, worker version `b5b33c20-d904-496d-b78a-d66de104538b` |
| Archive, exported IPA and symbols | Matching arm64 UUID `5A0E7E11-1D5A-3778-9C9B-D4F336374405`. Signatures, provisioning, entitlements, origin, version and bridge verified. |

Only the mobile preview changed. Production web, the database and external
distribution were untouched. Older clients also use this origin. Recheck
the supported builds before changing it again. Rolling the editor back
would leave build 6 using older capabilities.

### What passed

- After propagation, 239 of 239 hosted checks matched the staged release.
  Both origins and Apple's CDN served the expected association files.
  A previous-cache upgrade preserved a local edit through save and offline
  reload in two browser runs.
- All 216 mobile browser tests passed across Chromium and WebKit. WebKit
  compatibility runs passed for builds 1, 3, 4, 5 and 6 (22, 41, 41, 74
  and 77 checks respectively). Build 6 uses the shipped controller with
  the test updates through `9521eb03`. The updates exercise explicit transfer,
  the native drawing palette and the last wrapped line of a long note.
  The targeted Chromium and Firefox desktop run passed 80 checks.
- Seven native checks passed on an iOS 27.3 iPhone 18 Pro Max simulator.
  The [upgrade procedure](../apple/README.md) installed Release build 6
  over Release build 5 without erasing storage, across the preview change.
  The unsaved Markdown survived termination, reopened with Save available
  and rendered the expected link after saving and relaunching. The clean
  welcome screen offered passkey and email entry. Tests also covered
  drawing tools and recovery after a refused sign-in link. One attempt
  opened Safari during association setup. The interrupted-edit and routing
  checks both passed on the same installation after the association loaded.

### Still to verify on devices

Use the [remaining release checks](#remaining-release-checks) with build 5
as the starting installation for the 5 to 6 path. Keep the separate 4 to
Swift path where a build 4 installation still exists. Verify an actual
TestFlight update with pending local and account edits, a real passkey,
a fresh email link and OAuth, two-account sync and access revocation.
Retest physical keyboard shortcuts on iPad, assistive input and real Duo
postures. [C6.3](apple-c6.md) records the exact screen and service limits.

## Build 5 acceptance history

Build 5 was tested with the editor from `81075c9e`. The [Swift candidate](#returning-from-a-filtered-folder)
includes [clearing project search](#clearing-project-search),
[long comments on iPhone](#rendering-a-long-comment-on-iphone),
[comment draft recovery](#comment-drafts-when-posting-is-unavailable),
[embedded drawings and Escape](#embedded-drawings-and-accessibility-escape),
the [Duo changes](#duo-display-changes), the
[previous fixes](#candidate-f447b0b7), the
[review follow-up](#local-review-follow-up) and
[persistent iPad browser](#persistent-ipad-browsing). Older iOS clients
share this web origin. Their native controls change only with a new binary.

The editor includes [keyboard formatting in Source](#keyboard-formatting-in-source),
[returning to a linked draft](#back-from-a-link-inside-a-note),
[stable controls at the end of a note](#scrolling-to-the-end-of-a-note),
[stable version rows](#version-history-and-removed-passages),
the [landscape caret fix](#rendered-text-with-the-keyboard-in-landscape),
[accessible line numbers and stable reading positions](#source-line-numbers-and-remote-saves),
the [keyboard rotation fix](#keeping-source-controls-above-the-keyboard),
[aligned Source line numbers](#source-line-numbers-in-fullscreen),
the sign-in corrections, native block picker
support, the [Source tap fix](#source-taps-during-menu-changes) and
[drawing menus that stay on the active pane](#drawing-tools-on-a-folded-screen).
The [guest update check](#updating-a-guest-workspace-and-reopening-it-offline)
covers the web cache.
[Swift 0.3.0 (5)](#swift-build-5-for-internal-testing) from `66b01716`
was released to internal TestFlight. The upgrade starts on React Native 0.2.0 (4).
Build 5 includes [named actions on short toolbars](#named-actions-on-short-toolbars).
The [remaining checks](#remaining-release-checks) distinguish a simulator
upgrade from the distributed app.

- [x] Restore pending edits from both generations of the old native Source journal.
  [Verify recovery during an animated push](#interrupted-source-edit-during-an-upgrade).
- [x] Upgrade in place from build 4 source on the simulator. Check a guest
  note, an account, offline edits, restart, a single sync and a conflict.
- [x] Verify that App Store Connect lists build 5 as Testing for the existing internal group.
- [ ] Repeat the upgrade from TestFlight with the real signed identity.
- [x] Give each window a native navigation history. Check folder anchors across
  pagination, global search, external links, reordered lists and interactive Back.
- [x] Verify project selection, categories, inline filtering, live row reordering
  and replacing a synthetic account while search is active. Test
  [clearing the project filter](#clearing-project-search), the search limit
  and [returning from a filtered folder](#returning-from-a-filtered-folder).
- [x] Surface [project invitations and deletion notices](#invitations-and-deleted-projects)
  and verify recovery ZIP contents using a synthetic service.
- [ ] Verify creation and account changes with a hosted test account.
- [x] Distinguish [a missing provider association from Cancel](#handling-provider-errors-and-cancellation).
- [x] Check [HTTPS links through the system](#universal-links-on-the-installed-simulator-app)
  on iPhone and iPad with the public preview and a disposable guest.
- [ ] Exercise sign-in, passkeys, magic links, OAuth and sign-out with a real account.
- [x] Exercise reading and editing, [comments with test accounts](#native-comments-and-permission-changes),
  the share sheet, [Files import](#file-operations-and-archive), [export](#save-to-files-on-ios-186)
  and [recovery after WebKit stops](#recovery-after-webkit-stops).
- [x] Check [drawing controls](#canvas-tools-on-the-air), diagrams, fullscreen,
  safe areas and [the software keyboard](#compact-landscape-and-insert)
  on phones and tablets. See [Duo results](#duo-on-the-updated-mobile-preview)
  for the separate rotation failure.
- [x] Check [window independence](#independent-ipad-windows),
  [Stage Manager resizing](#stage-manager-and-the-navigation-bar), phone landscape,
  [file accessibility](#file-list-accessibility),
  [accessibility text](#ipad-accessibility-text-and-fullscreen) and
  [dark appearance with increased contrast](#returning-to-a-comment-draft).
- [ ] Finish the account, hardware, fold and multitasking checks in the
  [transition table](#transition-handoff) and [release checklist](#remaining-release-checks).
- [x] Run compatibility, formatting, build, regression and release checks.
  Record any remaining hardware or account-dependent verification separately.

## Transition handoff

Use the C5 transition identifiers when comparing the candidate with the
storyboard. The later Projects and fullscreen corrections take precedence.

| Journey | Owner and return behavior | Evidence still needed |
| --- | --- | --- |
| T1, project navigation | UIKit pushes project, folder and document destinations. A cancelled pop keeps the editor. A completed pop restores the opening list. | Repeat the two-project window test against a hosted account |
| T2 and T2S, typing and Source | A tap in the content starts editing. The same controller changes editor mode. Scrolling keeps the keyboard closed and the bottom controls stationary. | Physical dictation and marked text |
| T3, comments | A SwiftUI form in a native sheet retains a draft by discussion. Reuse an interrupted post's ID and content on retry. | Real account delivery |
| T4, formatting | The editor owns text selection, [formatting commands and undo](#keyboard-formatting-in-source). The host owns keyboard clearance. | Hardware keyboard shortcuts on a physical iPad |
| T5, handoff | Share a copy invokes the current document exporter, then the system share sheet. Share link uses a sanitized workspace URL for supported files. Cancelling leaves the editor open. | External share extensions |
| T6, T6D and T6E, drawings and diagrams | Standalone files use the document stack. The shared drawing engine owns tools, pan, zoom and Fit. An expanded embedded diagram returns to its parent note. | Multi-touch and Pencil operation on physical iPad |
| T7 and T7R, fullscreen | UIKit requests hidden system bars and deferred bottom gestures. Only exit remains at the entry location. Ordinary document scrolling only collapses the upper bar. | Physical device system gestures during rotation |
| T8, search | The magnifier filters the current list. Search all files is a separate action. Switching Source never adds a Back step. | Repeat the account fixture with a hosted account |
| T9, resizing | The iPad split view keeps its editor in the secondary column. The sidebar hides in narrow windows, at accessibility text sizes, on canvases and in fullscreen. | [Stage Manager passed](#stage-manager-and-the-navigation-bar) on two simulators. Repeat with a hardware keyboard on iPad. |
| T10, read-only | The workbench supplies account permissions and the available commands. | Real viewer, commenter and revoked access |
| T11, failed saves | Dirty text blocks interactive departure. Save and close waits for a clean document. The web store owns queued saves, conflicts and retry. | Conflicts across an in-place TestFlight upgrade |
| T12, compare changes | [Compare](#conflict-resolution-on-ios-186) shows the local and remote revisions together. Keep both retains the other revision as a separate file. | Repeat with a second hosted editor and a signed upgrade |
| T13, editable links | Tapping a link exposes Open and Edit. Opening a note in the same project creates a native visit. Only a completed Back gesture returns to the original editor. | Repeat the gesture on hardware |
| T14, removed passage | Comments keeps the detached discussion, quotation and replies. The reader selects replacement text and confirms the move. The native discussion can reveal the new range. | Repeat with a second account editing the passage |

## December 20, 2026

The Swift target and verification commands live in [apple](../apple/README.md).
The device suite targets a separately installed guest application on hardware.

### What ran

- Debug and Release Swift package tests passed for the SQLite journal, UTF-16
  ranges, stale acknowledgements, account scoping, routes, sharing and filenames.
  Three bridge tests passed. The mobile suite ran 60 tests with zero failures.
- On a disposable iOS 18.6 Pro Max simulator, the old React Native build opened
  the localhost guest workspace, inserted “Native gesture draft.” in
  `welcome.mdx`, blocked a dirty swipe, saved and reopened it. After an
  in-place install over that bundle, Swift opened the same file with the added
  sentence. The first candidate had a black screen on upgrade. Restoring
  `Default Configuration` and `elaborating.SceneDelegate` fixed it without
  deleting data. Keep both names in the upgrade regression check.
- `testScrollingKeepsKeyboardClosedAndControlsFixed` verified real movement
  in Source and Rendered, bar collapse and reveal, stable controls and no
  keyboard activation. Both orientation focus tests and the landscape control
  test passed on that simulator. Older iOS status material and button contrast
  were adjusted after screenshot review. Repeat the visual checks.
- A reopened file and a newly created note could wait indefinitely for
  controls. The workbench can publish before the router commits the file
  path. Probing the header again at route commit fixed the reopened-file
  test, including cancelled, completed and dirty back gestures.
- A separate signed QA build installed and launched on the iPhone Air.
  The first hardware test timed out enabling XCTest UI Automation. No
  hardware interaction or account test passed in that run.
- The iOS 27 simulator could not reliably start the test runner under heavy
  host load. The working simulator run used iOS 18.6. Repeat on current iOS.

### Limits of the first pass

The guest upgrade checked a saved local edit. The recovery test used
synthetic receipts in a disposable guest container. The December 21 run
below also exercised account sync with a local service. A real interrupted
native journal write during a TestFlight upgrade remains open.

### Second pass

- Both SQLite formats restored a marker into the corresponding file and
  survived a process restart. The test checked the conflicting draft
  separately. The app withheld Restore and kept the record on Decide later.
  Read-only counts afterward showed zero delta records and one legacy record.
- The installed simulator passed project menu and hierarchy, empty folder
  creation, typing and saving its first note, reopening in Rendered, and
  returning to the folder. UIKit identifies a chevron by the previous
  title on some releases. The shared test now accepts that native label.
- Search returned to the original query after a cancelled and a completed
  edge swipe. The appearance test sampled the title area in Dark, Light
  and System, including after relaunch. The first accessibility audit found
  a separate filename and missing save status. A single accessible title
  fixed the audit. That rerun and both portrait and landscape focus cycles
  passed after the local HTTPS server stopped.
- On the iPhone Air, XCTest subsequently started. The deployed preview
  opened the first document immediately and exposed extra web controls.
  All three journeys therefore failed at project selection. The preview's
  workbench predated native project browsing and edge controls.
- The web build now advertises Swift workbench compatibility. Cached older
  builds retain their own UI until updated. The bridge has a regression
  test for this case. The host-only release check verified both domain
  associations and rejected the pre-update preview. No preview was deployed.
- The web production build, typecheck and lint passed. Several web tests
  timed out under heavy concurrent load, including exports and syntax
  highlighting. The run was interrupted to reduce memory pressure. Repeat
  the suite under normal conditions.

### Installed iPhone Air guest

The matching local web build launched under a separate QA bundle on
iOS 27.0.1. Four tests passed with zero failures on the physical phone.

- Project selection showed the file list. Switching Source and Rendered
  kept one document destination. Back returned to the project and then
  Projects, where the system menu opened.
- Both editors passed four alternating scroll gestures with the keyboard
  closed, fixed controls and navigation bar collapse and reveal.
- Drawing and document focus each passed in portrait and both landscapes.
  The app controls disappeared and the exit target stayed within two
  points of the entry target. iOS can still show its home indicator
  transiently after a touch or rotation.
- Dark appearance and Markdown colors are visible in the hardware
  captures. The three-box drawing was cropped in portrait. In landscape
  the Insert button nearly touched the heading. The touch opening scale
  and a reserved control gutter were changed afterward. All 19 viewport
  tests passed. Check both changes again in a new installed build.

The Swift package passed 13 tests in both Debug and Release, including
the two-page folder refresh, inventory shrinkage and incomplete replies.

## December 21, 2026

The Air passed ten journeys across two runs in the separate development
app. Data was local, including synthetic account and comment fixtures.

- Repeated document and drawing fullscreen cycles in three orientations.
  All three drawing nodes were visible in portrait. In landscape, Insert
  and the mode button occupied the left gutter beside the reading column.
  Rendered and Source scrolling kept the keyboard closed and controls fixed.
- Selected a project, changed document modes and returned to its file list
  and Projects. Filtered the synthetic account by text and category in place.
  Cancelled the New Project prompt. The native Display & Reading sheet
  persisted a mode across launch and restored the previous setting.
- Entered a global search query and opened the matching note. Back restored
  the query and matching result, then returned to Projects. The sign-in
  page displayed an email field. No sign-in request was sent.
- Closed and reopened a comment draft containing a selected Unicode quote.
  Retried one interrupted reply. Exactly one copy appeared.
- Switched a D2 diagram to Code, back to Canvas and regenerated it. WebKit
  grouped the confirmation with the save and element counts. The first
  exact-label assertion failed. The test passed when it checked the full
  confirmation inside the announcement. The announcements now include
  sentence breaks.

The iPad Pro simulator on iOS 18.6 passed project search and filtering,
comment interruption and retry, share cancellation, sidebar visibility,
fullscreen and rotation. The share test used the system activity list
and dismissed its popover without choosing a recipient. The search test
passed after opening the sample project first. Selecting
a different file in the sidebar and using Back in the detail column
returned to its containing folder.

On a 150-file list, Back from note 100 shifted the visible range by more
than twenty rows. UIKit estimated 60 points for rows that measured about
44.5. Those errors accumulated above the selected file on a width change.
The list now estimates from the preferred font and remembers measured
heights. The revised run kept the row within six points of its original
position and opened the same note again. Screenshots showed the same
first and last rows on return.

On the Air, Markdown and D2 line numbers started several lines below the
text. CodeMirror already accounts for the document's top inset. Removing
the duplicated gutter padding aligned both editors. The Air passed the
navigation, scrolling and D2 tests again. WebKit and Chromium checked
the first line within two CSS pixels at both tested text sizes.

The web suite passed 1,977 tests with 13 skipped. Third-party notices
timed out under load, then passed in isolation using the same assertions
with a larger local time allowance. Repeat the normal suite after changes.

### File operations and archive

- The physical phone created a folder and a note through the native Add
  menu. The first rename reopened the parked document. A tab reconciliation
  can change an active path even while the user is looking at its folder.
  The shared reducer now preserves that destination for folder operations.
  The next installed run renamed the note, moved it into the new folder,
  cancelled a delete and duplicated the note. Both copies appeared in
  the destination. The captured picker prompted removal of the redundant
  Cancel action alongside Back within a subfolder.
- The built-in Files picker accepts UTF-8 notes, text, D2 and Excalidraw
  files up to 2 MiB. Unit checks cover name collisions, byte limits,
  permissions, stale inventory, moves, drafts and one-time confirmations.
  A later iOS 18.6 iPad simulator run imported a sample Markdown document
  through the system Files picker from On My iPad. It opened in Source,
  appeared in the project list on Back and preserved the Unicode text
  after the editor updated and relaunched. Selecting the same file from the
  provider again preserved the original. The first alert incorrectly called
  this a workspace outage. File errors now identify the failed operation.
  The iPad rerun verified both “Couldn’t import file” and the instruction to
  rename the conflicting file. The workspace outage title applies only to
  a load failure.
- The revised sign-in screen exposed one title and an email field on
  the Air. The web typecheck and ESLint passed, as did mobile typechecking,
  lint, 62 unit tests and all 23 parity inventory entries. A later web run
  passed 1,980 tests and skipped 13. One syntax test exceeded its 15-second
  timeout. All 82 tests in that file passed in isolation.
- A local Release archive built for the existing application ID. The
  archive checks verified signing, upgrade origins, entitlements and
  resources. The verifier confirmed both hosted associations and stopped
  on the missing Swift workbench marker. This was a development signing
  check. It did not verify a distributed IPA or submit a build.

### Compatibility

Twenty mobile browser tests passed with the previous shell adapters in
iPhone WebKit and Android Chromium. They exercised scoped commands,
fullscreen, simulated device size changes, native library handoff, guarded
file actions, sync conflicts and deferred file arrival. The release bundle
budget passed on every measured page without changing the limits. These
tests do not constitute native Android or dual-screen hardware acceptance.

### Mobile preview, December 21

Only the mobile preview changed. TestFlight 0.2.0 (4) still has its
React Native host. It receives the shared web editor at the same origin.
The production site, sandbox, backend, Apple build and distribution
settings were unchanged.

- All 88 mobile browser checks passed across iPhone WebKit and Android
  Chromium. Two Android checks initially failed with `ERR_NETWORK_CHANGED`
  loading local assets. Native library and search return both passed on
  rerun with unchanged assertions. These tests include the Swift import
  and preferences bridge, the previous clients, text scaling, keyboard
  clearance, offline drafts, conflicts and access revocation.
- The final web suite passed 1,982 tests with 13 skips and zero failures.
  Typecheck, lint, Swift formatting, seven Swift host and release checks,
  the mobile parity inventory and the preview dry run passed.
- The preview deployment used commit `8d0b65f`, the existing public
  account configuration and the isolated `wrangler.mobile-preview.jsonc`.
  Worker `elaborating-mobile-preview` moved from the build 4 version
  `6add4c4f-5627-4b9d-a810-899a30192796` to
  `dd0f846b-b776-44df-84a0-e7f047ce24e0` before the drawing menu check.
- The hosted home, project file, sign-in and update-password pages
  returned the new marker and entry script. The hosted script and service
  worker matched the build byte for byte. The signed local 0.3.0 (5)
  Release archive passed the combined archive and host verifier, including
  both credential associations and the universal link paths. The archive
  uses a development signature. No IPA was distributed.
- A fresh Chromium guest profile loaded the former preview and saved a
  Unicode edit. After a restart, selecting Update ready loaded the new
  workbench. An offline reload showed the same text. This exercises the
  web cache upgrade separately from the native application upgrade.
- The iPhone Air QA installation started on the former hosted home. Tapping
  Update ready changed the web home to native Projects. The app identifier
  and storage were separate from TestFlight throughout. All six additional
  hosted guest journeys passed on the Air. They covered drawing focus, D2
  Code and regeneration, document focus, project hierarchy, scrolling
  with fixed controls and no keyboard, and opening and closing the
  sign-in page without submitting a request.

### Canvas tools on the Air

The full-screen canvas passed its main focus cycle, but opening More tools
placed Fit at y = 12 points. The menu measured the full viewport and the
native app treated a temporary absence of commands as a document view.
Opening the menu therefore revealed the document title and status bar
over the first actions. WebKit still reported the covered button as
hittable. A WebKit test reproduced the same y coordinate.

The touch menu now uses the workbench's top inset when placing and sizing
its scrollable list. Swift keeps the last reported surface when a modal
menu temporarily withdraws commands. The iPhone Air tapped Fit in portrait
and landscape, checked its position below the corner controls, and verified
the document navigation bar stayed hidden. In an embedded drawing it
zoomed, entered and exited fullscreen at the same position, tapped Fit,
closed the viewer and returned to the parent document.

After commit `545d8b3`, all 24 targeted WebKit and Chromium checks
passed. One Chromium embedded drawing test needed a repeat after the
local network changed during loading. Typecheck and targeted lint passed.
The follow-up preview deployment serves version
`fd621b58-ac14-4741-a91a-c6f7fca75f22` at 100 percent. The index,
project and authentication routes, service worker, entry script and both
Apple associations passed verification again.

The final signed local archive passed the combined verification against
this preview. The Air QA app then accepted Update ready from an open
sample document and returned to its file list. Four separate installed
tests passed against that deployment. They exercised canvas focus in
three orientations, Fit in both sizes, the embedded viewer, and creation,
rename, move, cancelled deletion and duplication in a guest folder. Both
copies appeared in the destination. The move sheet kept a single Back
control in the subfolder. No real account data was involved.

The same Chromium guest profile updated a second time. Offline reload
verified the final entry script and the original Unicode edit together.
The final bundle check passed all page budgets, with no heavy library
in a first paint. The project page used 344.9 kB of JavaScript and
31.9 kB of CSS after gzip compression.

### Slow startup on iOS 18.6

A delayed initial page could present Workspace unavailable over Projects.
If the route had arrived first, the same 12-second timer could open Manage
projects without a tap. A late project list now replaces an inline notice
and retry row. The compatibility fallback for an older cached editor remains
separate. On a simulated iPhone 16 Pro Max, `testLateLibraryStaysOnProjects`
delayed the list by 18 seconds. The hint appeared, Projects stayed visible,
and the list replaced the hint without a modal or a navigation change.

### Signed-in offline replay on iOS 18.6

A local HTTPS copy of the browser-test build used the repository's fake
account service on a separate loopback port. The app used its normal WebKit
store and email code form on a disposable iPhone 16 Pro Max simulator.
No email was sent. The native Projects list showed one owned project and
one shared project. Opening Workshop.md returned the seeded first revision.

While the service refused all account and data requests, the app reopened
the cached file, accepted the edit `Paper boat` in Source and showed Waiting
to sync. After termination and relaunch it displayed the exact edit again.
The server still held `Initial draft` with its original newline at revision 1.
After reconnecting, opening the file and backgrounding and resuming the app,
the service recorded one successful save, revision 2 and exactly `Paper boat`.
This checks the Swift host and web sync together with an isolated test
account. Hosted authentication and an upgrade with an existing signed-in
TestFlight session remain separate checks.

### Membership changes while the app is backgrounded

The simulator opened Survey.md as a member of a shared project. A local
second account removed that membership while the app was in the background.
On return the workbench left the private channel. The previous file header
still said Synced because it treated a historical server version as evidence
that the file was current. A failed review request appeared under the bar.
The original test expected the file to disappear, which would conflict with
the existing policy of keeping work on the device.

The shared header now distinguishes a retained copy from a synced file.
Draft and conflict warnings take priority. The compact editor displays the
access notice below the resting bar, hides unavailable discussion actions,
and keeps the existing copy readable. The Swift project status follows
the current project across folder changes. Refreshing the folder clears
only list errors. The iPad sidebar reads the same status.

Four targeted browser checks passed across iPhone WebKit and Android
Chromium. They checked the membership change during backgrounding with
no live signal, the exit from the project channel, the visible cached
heading, the Swift header status, the removed Comments action and the
warning's position below a 108-point inset. Both configurations of
WorkspaceKit passed 13 tests, including project identity across routes.

The installed Swift build passed the same scenario on an iOS 18.6 iPhone
16 Pro Max simulator. A second test account removed membership after the
app went to the Home Screen. On return the app left the channel and
reported On device only. The warning cleared the navigation bar, both
Source and Rendered showed the original text, and the menu omitted Comments.
Back returned to the folder with its warning still visible. In WebKit and
Chromium a follow-up test restored editor access and checked the new status.

The next simulator run tested a different path. A former editor returned
with viewer access. The app retrieved the latest server text, but the list
still reported lost access. The previous sync logic only cleared the stop
when write access returned. A clean project can now resume reading as a
viewer or commenter. The check for pending saves, title changes and local
file or folder changes runs in the same transaction as the status update.
A test with an unsent edit verified that it stayed local as a viewer and
reached the server only after editor access returned.

The installed simulator repeated revocation, then received viewer access
and a newer revision. In-place search found Field notes with Viewer and
Synced. The folder had no Add button. Both views showed Updated shoreline
and View only. Tapping the source showed neither the keyboard nor formatting
tools. The earlier focus handler had mistaken read-only selection for typing.

### Conflict resolution on iOS 18.6

In a second offline edit, the service retained the first revision while
the app reopened the saved text after process termination. Another author
saved a different revision before the device reconnected. Compare displayed
the two texts and Keep both preserved them independently.

The first installed run succeeded functionally, but the screenshots exposed
a hidden warning and a clipped comparison title. The Swift shell's rule
for edge-to-edge content overrode the banner inset. The dialog rendered
outside the workbench and centered itself on the entire screen. A WebKit
test reproduced the warning at 5 points with a bar ending at 114 points.

The compact banner now clears the bar once and separates the choices'
touch targets. The portal centers dialogs in the available space, including
the side insets for the comparison in landscape. The copy prompt clears
only after opening succeeds. A new test measures the warning, title and
dialog bounds and rotates with the comparison open.

The final installed test measured Compare and the title against the
actual navigation bar and opened the retained copy from Source. After
reconnection the service held exactly two files at project revision 3.
Workshop.md contained `Second author revision\n`, including the newline.
Workshop (my copy).md contained `Local revision` with no trailing newline.
No write from the phone reached the service while it was offline. WebKit
and Chromium passed the rotation check and the read-only Source check.

### Save to Files on iOS 18.6

From Rendered, Share a copy opened the system share sheet. The simulator
saved Workshop.md in On My iPhone and returned to the editor. Reading
the local file provider's copy independently confirmed its filename and
all 14 bytes, including the final newline. No cloud provider was used.

### Selection and rotation with the software keyboard

On the iOS 18.6 iPhone 16 Pro Max simulator, the installed build created
an empty note, typed Pineapple, selected the word by double tap and invoked
Bold. The test checked the exact Markdown after formatting, undo and redo,
then in landscape left, landscape right and portrait. In all three positions
the toolbar remained reachable above the software keyboard. Rendered showed
the word. After termination and relaunch, Source still had both pairs of
asterisks. The assertion reads the highlighted text runs because WebKit
exposes only the first run as the text view's value.

The same run passed project hierarchy and the 18-second library fixture.
This evidence covers the software keyboard. It does not exercise dictation
or a physical keyboard.

The iPad Pro simulator also passed the same test on iOS 18.6. The
834 × 1210 portrait and 1210 × 834 landscape windows kept the project
sidebar as well as the editor. Both landscape rotations and the return
to portrait preserved the selected word and its formatting. The editing
toolbar stayed above the docked software keyboard. After save, Rendered
showed the bold word and a new launch reopened the original Markdown.
The run did not resize an independent Stage Manager window.

### Compatibility after the access and conflict corrections

The candidate passed 47 mobile journeys each in iPhone WebKit and Android
Chromium. The archived iPhone suites passed 22 checks for build 1 and 41
each for builds 3 and 4. These use the clients' original controllers with
a simulated transport. They do not exercise TestFlight signing.

Two WebKit checks sometimes navigated away from the page while the test
service was responding. They now wait for the Projects list and pending
file searches before leaving. All four targeted reruns on the current
clients passed, as did both full 0.2.0 suites. The fixtures keep the
original error checks. The older canvas tests also open More tools before
invoking Fit. The manifest and test adaptations live under
[mobile](../mobile/supported-iphone-builds.json).

### Mobile preview after the compatibility checks

The conflict styles moved from the project page to the editor's existing
lazy bundle. Project CSS dropped from 32.1 to 31.9 kB gzip against the
32 kB limit. JavaScript was 345.2 kB against 356 kB. All page budgets
passed. The final editor build passed all 94 current and 104 archived
browser checks.

The full web unit run passed 1,983 tests and skipped 13 opt-in D2 cases.
The bundled notices test hit its one-minute limit. The same unmodified
test passed on its own in 42 seconds. A separate run with the pinned D2
compiler passed all 14 tests across its four files, including all 13
skipped cases. Swift formatting, the parity inventory, type checking and
lint on the affected files passed.

The preview uses source `e13bc31`, including the application corrections
in `34ca7e3`. Cloudflare reported version
`2749f986-9c1e-4c00-97aa-72bbf46112a9` at 100 percent on the mobile
preview domain. The entry script and service worker matched the local
build byte for byte. Home, project, sign-in and password reset routes all
loaded the new entry. The signed Swift archive passed the hosted check
for universal links and credential associations. The existing Chromium
guest chose Update ready and the original Unicode edit survived an offline
reload. No production site, account service or TestFlight binary changed.

### Signed-in in-place upgrade from build 4 source

On an iOS 18.6 iPhone 16 Pro Max simulator, the archived React Native client
from `323a6575` used a Release simulator build. The Swift 0.3.0 (5) simulator
app installed over it without uninstalling. Both used `ing.elaborat.mobile`,
the same HTTPS loopback origins and a synthetic account. The editor was
available during the outage. Only requests to the account and data service
failed.

1. Build 4 signed in by email code, opened Workshop.md and received
   `Initial draft` with a final newline at revision 1.
2. With the service unavailable, Source saved `Kept from build four` on
   the device. The test terminated the app before installing Swift.
3. The application container path changed. Swift still showed the project,
   the exact local text and Waiting to sync. The service recorded 11 refused
   requests, zero successful edits and the original revision.
4. After reconnecting and resuming, the header read Synced. The service
   received exactly one successful file save and held the local text at
   revision 2. There was one code request and one verification across both
   installations. All four UI tests passed.

This covers the handoff of the WebKit session and pending edit between
simulator builds. A real TestFlight upgrade also depends on distribution
signing, the hosted origins and the installed account.

### Offline suggestions and an upgrade with a newer remote revision

The first upgrade exposed an unrelated warning in both clients. Every
signed-in note checks for suggestions. A failed background read showed
save and export instructions even when there was no review, and Retry
could announce a save. The follow-up puts Retry loading suggestions
in the file menu when the service cannot be reached and no review is open.
An open review keeps its own status. A failed save retains its draft and
recovery actions during further read failures. The preview version above
predates this follow-up.

All 84 suggestions tests and 14 focused WebKit and Chromium journeys
passed. The phone test verifies that the retry invokes a read, makes no
review write and announces no save.

A fresh iOS 18.6 simulator repeated the build 4 upgrade with this editor.
Each offline capture showed Waiting to sync and the first line of Source
below the navigation bar. The server held revision 1 when build 4 quit.
While the service was unavailable to the device, a second writer advanced
the original file to revision 2. Swift reopened the local edit offline.
On reconnect, Compare showed both changes. Keep both produced revision 3
with exactly these files, checked against the service and reopened in Swift.

| File | Text |
| --- | --- |
| `Workshop.md` | `Second author revision` with a final newline |
| `Workshop (my copy).md` | `Kept from build four` without a final newline |

All four installed UI checks passed. This run used synthetic data and the
same loopback setup as the first upgrade.

### Updated project lists during a search

The historical test reordered projects in the web fixture. The current
Swift app filters titles locally. [The account-switch test](../apple/UITests/Journeys.swift)
selects Garden plans by name with both matching rows present. The
[fixture](../mobile/.maestro/fixtures/c5-library-change.html) switches
accounts before replying to the open command. Only Sunny coast should
remain. Check the search field and prior account controls disappear and
the old command’s delayed error stays offscreen. This no longer exercises
a server reorder.

### iPad accessibility text and fullscreen

The first screenshot at Accessibility Extra Large exposed three problems.
The file column split short filenames across several lines, some symbols
were wider than their buttons and the built-in callout kept its small type.
The iPad now gives the document the full window at accessibility sizes.
Back returns to the complete file list. The 48-point buttons use bounded
symbols and opt into UIKit's large content viewer. Callouts use the root
type size, with the existing touch editing minimum for their body.

With dark appearance, Increase Contrast and Accessibility Extra Large,
the installed simulator passed Projects to file, Source, Rendered, Back
to the list and Projects, and the project menu. A separate run verified
the absence of a sidebar in landscape, fullscreen rotation and return to
the full-width document. The first rotation assertion sampled the old
frame immediately after rotation. The test now waits up to six seconds
for the portrait window to contain the entire hittable exit button, then
taps it. Repeating this journey with standard text restored the sidebar
in both orientations and hid it in fullscreen.

All ten focused mobile accessibility and navigation checks passed across
WebKit and Chromium. At double text size the callout title and body both
measured 30 CSS pixels. At the normal size the title was 15 and the
editable body 16. The iPad's refreshed editor also showed the larger
callout in portrait and landscape. The subsequent preview update includes the shared editor change.

A fresh Release archive of Swift 0.3.0 (5) passed the combined archive
and hosted association checks after the iPad changes. The simulator's
appearance, contrast and text size were restored. Physical testing of the
large content viewer and assistive technologies is still outstanding.

### Returning to a document from another app

The Pro Max simulator created a folder and a note, both with spaces in
their names. Opening the installed app’s content link after termination
showed the note. Back went to its containing folder, then the project’s
files. Opening the link while reading welcome.mdx showed the same note.
Back returned through the two file lists to Projects. A second run using
the simulator’s URL dispatcher confirmed the same process was running
before and after both links. These were local scheme links in one window.
The hosted QA app now uses its registered scheme. The archive check rejects
a QA scheme in the shipping bundle.

The shared web client previously missed a provider return when only the
fragment of the open sign-in page changed. Its session initialization
never ran again. The mobile handler now checks for pending edits and
replaces that entry before reloading. An unsuccessful provider return
clears the response and offers a retry without displaying external text.
The emailed link keeps its existing single-verification path.

The first tests reproduced the missed provider return in WebKit and Chromium.
Both engines passed the corrected flows from a cold start and an open
sign-in form for email and provider sign-in. The tests checked the target
note’s title and rendered heading after the callback. Both also reproduced
and then passed the declined sign-in case. The account service was simulated.
The desktop authentication, passkey and password suites passed 58 tests.
Two virtual passkey tests are Chromium-only and skipped under Firefox.

### Rendered editing with the keyboard open

Reading the keyboard guide once during view layout left the lower controls
behind the keyboard. The controls now follow an Auto Layout constraint.
The editor converts the keyboard frame into the current view’s coordinates
and accounts for the part of WebKit’s input toolbar above the guide.
On the iOS 18.6 Pro Max simulator the guide began at 221 points in landscape
while the Done row began at 177. The difference varies with the layout.

The first check looked only at Insert and the keys. Screenshot review caught
the other two controls behind the Done row. The stricter test failed before
the correction and passed afterward. It checks all three controls through
portrait, landscape left, landscape right and portrait. Dismissing the
keyboard restores the control positions and Share a copy.

The iPad Pro simulator repeated the test with its file sidebar visible.
The first test tapped iPadOS’s own Hide keyboard key, leaving the accessory
row open. The repeat tapped the app’s navigation button and confirmed the
keyboard, accessory row and dismiss button all went away. The sidebar
disappeared in fullscreen and returned after rotation and exit. The phone
also passed document and canvas fullscreen, scrolling without accidental
editing, Source formatting, undo, redo, rotation and recovery after relaunch.

### Mobile preview with the sign-in correction

The web app from `bc67a33` passed 53 mobile cases in each of iPhone WebKit
and Android Chromium, 41 each with the build 4 and 3 iPhone controllers,
and 22 with build 1. All 210 passed. There were 117 passing targeted unit
tests and 15 WorkspaceKit tests in each of Debug and Release. Type checking,
changed-file lint, Swift formatting and the bundle size checks passed.
The Release archive from `5504698` passed its local signature, resource,
origin and associated domain checks.

Cloudflare reported version `659e4652-1c0d-4aa3-ba18-2d443707b16d` at
100 percent on the mobile preview. The password reset route briefly served
the previous entry while the change propagated. A repeat confirmed the new
entry on all four routes. The live entry script, sign-in script and service
worker matched the verified build byte for byte. The signed archive passed
the live association checks. After accepting Update ready, the existing
Chromium guest kept its local project and reopened the exact Unicode edit
offline. Production, account services and the TestFlight binary stayed
unchanged.

A fresh iPhone 16 Pro Max simulator running iOS 18.6 installed the Release
build with the default preview host and bundle identifier. It opened the
live guest project, switched between Source and Rendered, navigated Back
through the file list and Projects, and opened the project menu. Nested
document links also passed on the live preview after termination and with
another note open. The sign-in form offered a passkey and an email link.
The test returned to Projects without submitting an account.

The first run showed the system typing tutorial over the keys. The UI
tests now wait for a hittable key. On the repeat, Rendered cleared the
keyboard and its accessory row in both orientations. Source retained
`**Pineapple**` through selection and formatting, undo and redo, both
landscape rotations, save, termination and reopening. No app binary
change was necessary for the test correction.

### Keeping a draft when a document link opens

A Release installation on the Pro Max simulator created a note, entered
Clementine in Source and opened a link to welcome.mdx with the keyboard
still visible. The destination had no Save button. Back returned to the
file list. The original note showed Clementine and Unsaved. After saving,
terminating and reopening, it showed the same text and Saved locally.

### Independent iPad windows

New Window opens Projects in its own UIKit scene. Each has a navigation
stack, WebKit view and keyboard geometry. The shared store has one draft
per file. Opening an already open project therefore goes to its window.
Only document paths are passed between windows. A project selection
without a document preserves the current editor.

On the 11-inch iPad Pro simulator, opening a second window resized the
first from 834 points to 504 and left 320 for Projects. Asking iPadOS to
activate a scene that was already beside the new window sent the pair
to the Home Screen. Visible scenes now receive focus in place.

The interrupted run exposed another issue. Rebuilding the sidebar in
compact width replaced the stack containing the editor. Sidebar updates
now wait for the expanded layout. The same note reopened via a cold link
in the restored pair, with Tangerine and Unsaved still present. A second
run kept the two windows on screen when selecting the project, saved the
note, followed a document link, returned to the file list and reopened
the saved text. The guest project exercises duplicate selection and
routing. Freeform Stage Manager resizing still needs a separate check.

A separate iPadOS 18.6 test used a local HTTPS copy of the editor with a
synthetic account and the same Release simulator executable configured
for loopback. It opened Workshop.md from an owned project and Survey.md
from a shared project in two windows. With Survey.md active, an incoming
link to Index.md replaced Workshop.md in the first window. Survey.md
kept its position and contents. Both files showed Synced. Back in the
first window returned to its two files while Survey.md remained open.
Back in the second returned to its own file list. This exercised the
installed app scheme and a local account service. It did not send email
or use a hosted account.

In compact width, setting a custom backAction produced a second unlabeled
button beside Back. Waiting for the window to appear made no difference.
Clean files now use UIKit’s Back button. A dirty file temporarily replaces
it with a native bar item that offers Keep editing and Save and close.
With a 320-point editor beside Projects, the test counted three navigation
buttons, verified Keep editing, saved the note and followed the link.
The signed archive check also verifies the persisted scene name, delegate
class and multiple window setting.

### Duo drawing controls and reserved regions

On the Duo simulator, the Swift host originally sent no camera or hinge
geometry to the shared editor. The full-width navigation inset also moved
the lower Full screen button over More tools. On iOS 27.1 the host now
reads UIKit’s reserved regions during layout and constraint updates.
Swift and the shared editor use the same frames. A document stays on
the larger side of a division. Controls move clear of a camera when their
touch targets intersect it. On the canvas, each lower control uses its
own corner margin beside the tool strip.

The iOS 27.1 simulator opened the preview in a 466 by 678 point window.
The Release drawing test checked that More tools and Full screen had
separate hit targets, opened More tools and tapped Fit drawing. In
fullscreen only Exit full screen remained, within two points of its
starting position. Exiting restored the tools.

On one relaunch WebKit timed out before Projects loaded. Its networking
process reported zero registered service worker origins. The next launch
reached the editor. The test then looked for Back inside the navigation
bar, but UIKit exposed the title there and the buttons in a side toolbar.
The updated test found both native Back buttons, returned from Rendered
to the file list and then Projects, and opened the menu. On the same
Release installation, four scrolls in each of Rendered and Source hid
and restored File actions without moving a bottom control or opening the
keyboard. The successful rerun does not resolve the earlier startup timeout.

A separate simulator build requested each landscape direction through
UIKit. The app, root controller and editor all reported both landscape
directions as supported. The active scene rejected each request as
portrait-only. The 466 by 678 window never rotated. UIKit reported two
occlusions and no division in that pose. The test now measures window
dimensions before accepting a rotation. The orientation requests and
diagnostic logging were confined to the test copy. The original Release
executable was restored and compared byte for byte. Follow
[Apple’s Duo testing guidance](https://developer.apple.com/videos/play/tech-talks/111461/)
to check the outer and inner displays and folds in DeviceHub or on hardware.

### Release checks for the adaptive layout changes

The simulator and the signed archive were built from `3ad5f63`.
All 19 WorkspaceKit tests passed in both configurations, including encoded
document links between scenes, project isolation and preserving a draft
during a conflicting save. The three archive verification tests passed.
Swift formatting, the verification scripts’ type checks and lint passed.
The development-signed archive passed the signature, resources, upgrade
identity, scene, host and credential association checks on the final copy.

The iOS 18.6 Pro Max simulator passed six journeys against the live guest
preview. They covered the project hierarchy and menus, reading gestures,
document and drawing fullscreen, More tools and Fit, and a new document
link during an edit. Selecting Save and close returned to the list before
termination. On relaunch, the text was present and the Save button was
gone. Both fullscreen tests now check the window’s dimensions after a
rotation request.

Two further Pro Max tests passed on the same installation. A cancelled
swipe preserved the editor. A completed swipe returned to the file list.
A dirty note blocked the gesture until saved. Source and Rendered shared
one Back step. In both landscape directions the controls occupied the
side gutters and fullscreen exit kept its original position.

After adding side toolbar support to the test helper, the Pro Max
simulator passed the navigation, cross-project search, sign-in entry
and rendered keyboard tests. The latter checked the controls against the
keyboard and its accessory row in portrait and both landscape directions.

On a fresh iPad Pro simulator the same build kept the sidebar visible in
landscape, hid it during fullscreen, rotated to portrait and restored it
on exit. The second test resized the editing window from 834 to 504
points while opening Projects beside it. The unsaved text stayed visible,
the duplicate project selection left one editor, and Keep editing, Save,
the external link and the return to the original note all passed.

### Recovering a failed launch

The initial connection error cancelled the delayed library notice. Closing
the alert left a spinner and no retry. Trying again from the alert could
also lose a document link because WebKit had no current URL yet. When the
server returned an HTML maintenance page with HTTP 503, the app treated
it as a legacy editor, hid the navigation bar and left no way back.

The fix in `f4c0cac` keeps a retry row in Projects. The validated target
stays in memory in that window until the first document commits. A new
link replaces it. A main frame server error leaves the retry row in place.
The follow-up cancellation from WebKit cannot replace the explanation with
a technical error. Existing pages and embedded frames keep their own
response handling.

An iOS 18.6 Pro Max simulator used the Release configuration with a local
HTTPS editor. With the server stopped and the offline cache unavailable,
the old retry opened the home page. With the fix the same link reopened
welcome.mdx when the server returned. Back restored the local file list.
Two successive 503 responses kept the retry available. The next tap
loaded Projects and the welcome note opened. In the separate QA app,
`testWorkspaceStartupRetry` checked the exact message and required the
two project names served only by the linked fixture. It passed alongside
the late library and project controls tests.

After the service worker prepared the guest editor, the local HTTPS
server was stopped and a separate request confirmed it was unreachable.
With the server still down, a cold document link worked. A new Source
draft containing Clementine survived another link, reopening, Save and
close, termination and relaunch. The drawing tools, Fit and fullscreen
test passed offline too. This checks access after caching. A first launch
with no available editor still requires connectivity.

A separate DNS lookup for the preview from the Mac timed out. The next
request succeeded and the hosted checks passed. This does not establish
why the earlier Duo request timed out. On the iOS 27.1 Duo simulator,
the Release build passed both the drawing controls test and the document
hierarchy test on the live preview, including a restart between them.
These were portrait checks. The rotation and fold checks remain open.

The 19 WorkspaceKit tests passed in Debug and Release, as did the three
archive checker tests, Swift formatting and the simulator Release build.
The development-signed archive of 0.3.0 (5) from `f4c0cac` passed the
archive and host checks both before and after copying to the local
archives directory. The preview, production site, physical phones and
TestFlight builds were unchanged during this pass.

### Native comments and permission changes

The Swift sheet displayed a grabber while blocking interactive dismissal.
Allowing a drag exposed a second problem on iOS 18.6. The medium sheet
could expand for typing and then snap back after a drag. UIKit now has
one large detent during entry and both heights for reading. Only a pending
command blocks dismissal. A swipe uses the same draft handoff as Done.
If the editor rejects a close after the drag, the sheet can restore the
current discussion and report the error.

Swift also kept its own draft after More actions transferred the text to
the full discussion. Cancelling there could bring the discarded text back
in the native composer. An accepted handoff now releases the matching copy.
The C5 reply row uses a native multiline field with an adjacent Send button.
The passage uses the accent color. The author initials yield space to the
text at accessibility sizes.

On an iOS 18.6 Pro Max simulator the Release app used the shared editor
with synthetic accounts and a local HTTPS service. The commenter selected
“shore” in “North shore survey”, closed and reopened the draft, and posted
it. The stored anchor started at offset 6 and ended just before offset 11.
The service stored a reply but returned HTTP 503. Retry returned success.
The thread in the service and the visible discussion each had one copy.

A system Open prompt delivered a link to a file in the other project
during a reply. One Back tap led to its file list. The next led to Projects.
The original discussion still had the unsent reply. This checks a running
app in one window. The draft is held in memory. It does not establish
recovery after termination.

From More actions, cancelling in the full discussion left an empty native
field on return. Posting there left a single copy of the message and an
empty field. Changing the commenter to a viewer while the app was in the
background left a readable discussion without a composer, post action or
suggestion action. The service received no new reply from that transition.

The isolated comment fixture checks swipe dismissal, retry, handoff and
discard. A separate keyboard test rotates a three-line comment through
both landscape directions and portrait. It checks the actual window,
input and Send position and reopens the same draft. Both tests passed
on the iPhone 16 Pro Max and 11-inch iPad Pro simulators on 18.6.
The phone also passed a dark appearance rotation run. The first iPadOS
27.0 run stopped during compilation under heavy Mac load. Reusing the
built simulator runner with Xcode’s test-without-building action passed
both tests on the 11-inch M5 iPad Pro simulator. Screenshots showed the
multiline field and Send above the keyboard in each orientation.

The 19 WorkspaceKit tests passed in both configurations. Swift formatting
and three release checker tests passed. The development-signed 0.3.0 (5)
archive from `81842f4` passed the host and archive checks before and after
copying to the local archives directory. This pass used no physical devices
and changed neither the hosted editor nor TestFlight.

### Recovery after WebKit stops

Stopping WebKit during an edit used to leave a blank editor behind an
alert. A sheet could hide the alert entirely. UIKit now closes disconnected
controls, clears callbacks and shows Recovery. Try again reopens the last
committed file path without query parameters or fragments. Account routes
go to Projects. A request still waiting for its first commit can retry
the original destination. Open Projects lets the user leave a failed file.

[The simulator interruption tests](../apple/QA/test-recovery.sh) passed
on a fresh iOS 18.6 iPhone 16 Pro Max simulator. Each stopped the guest
app's web content process while keeping its native window open.

- An edited note returned with the unsaved word “Juniper”. Save and close
  followed by reopening the note showed the word and a clean document.
- A drawing in fullscreen reopened with its artwork and tools.
- An interrupted comment offered Copy unfinished comment. The user can
  copy it before leaving Recovery even if the selected passage is gone.
  Open Projects returned to the guest library.

Recovery depends on the editor's local writes. The last keystrokes, undo
history and zoom may be lost. An unposted comment stays in memory only.
These checks do not simulate termination of the entire app.

The same guest build passed five regression tests covering startup retry,
a delayed project list, inline search and filtering, a link opened with
unsaved edits and retrying a comment without duplicating it.

All 20 WorkspaceKit tests passed in Debug and Release. Swift formatting
and the three release checker tests passed. The development-signed archive
from `848e836` passed the host and archive checks in both the staging
and local archive directories.

### Returning to a comment draft

The sheet restored the draft string but lost the selection when dismissed.
A test typed “Check the map.”, moved left one character and typed “s”.
Typing “ again” after reopening used to give “Check the maps. again”.
The field now preserves the native text view's UTF-16 range with each draft.
The same sequence produced “Check the maps again.”. Selecting the last “n”,
closing the sheet and replacing the selection with “n soon” produced
“Check the maps again soon.”. Posting cleared the draft and selection.

The field limits its visible lines according to the available height and
Dynamic Type. It scrolls internally, with a minimum height of 44 points.
A short window at an accessibility size shows one editable line so that
the passage remains visible above the keyboard. Done uses the checkmark
at the upper right. Only the arrow in the composer posts a message.

The accessibility audit originally flagged the quote's small touch area
and the Done label's scaling. The quoted passage now has a separate
accessibility label and value. Tests verify the original accented text
and emoji, and check the quote, field and Send button against one another
and the keyboard after rotation. A test also checks that the user can
type another reply after retrying an interrupted send.

The iOS 18.6 Pro Max passed the selection, retry, rotation and full
accessibility checks. The last two also passed in Dark with Increase
Contrast and Accessibility Extra Large. An earlier screenshot showed
the quote hidden behind the field despite a successful keyboard check.
The revised check includes the quote. Review of the new screenshots
found both the quote and the active line visible in both landscapes.

The 11-inch iPad Pro simulator on 18.6 passed the typing, selection,
retry, swipe and rotation cases. Hiding the iPad keyboard before Done
also preserved the insertion point. The first accessibility audit
reported an unlabeled blank suggestion in the system keyboard's Typing
Predictions row. One diagnostic rerun and two consecutive unmodified
audits passed. No audit findings were filtered. The iPadOS 27.0 run
was stopped under heavy system load before a test case began. The earlier
tablet results on that version predate this change.

The three interruption tests passed on a new simulator with this field.
All 20 package tests passed in Debug and Release, as did Swift formatting,
the three release checker tests and the hosted editor checks.
The development-signed archive from `bc1ecd3` passed verification both
before and after copying to the local archives directory.

### Compact landscape and Insert

The iPhone SE simulator exposed two problems. The old keyboard check
verified the buttons against the keyboard but missed the plus button
covering the heading. The controls measured their available height
after the keyboard had shortened the view. The Swift host now uses
the full reading pane to determine orientation. If there is too little
room to stack the controls in the gutter, Insert moves into the native
navigation bar. The test requires exactly one Insert control and checks
it against the heading in portrait and both landscape directions.

The old Insert form focused a select as soon as it opened. WebKit
opened a second menu over it. One tap on Cancel dismissed only that menu.
The new Swift app presents a native form. A tap on Insert captures the
selection before hiding the keyboard. A new position, block type or file
changes only the pending choice. The workbench validates the choice again
on confirmation and applies it through the same edit path as the browser.
A change to the note or available files invalidates the choice.

The picker requires both the updated app and editor. A cached prior
editor still showed the old dropdown with Update ready on the SE.
After relaunching, the native sheet showed After block 1 for the heading
and Cancel returned to the note in one tap. Another run created a note,
inserted a divider, saved it and confirmed the exact Markdown after a
cold launch. Older apps using the updated editor still get the shared
form. It focuses the dialog so the user can pick a field or cancel.

The sample MDX note offers 67 block types. Long lists have native search.
The test found Drawing by typing “draw” and verified that Insert stayed
disabled until a file was selected. Source showed `sketch.excalidraw`.
With increased contrast and Accessibility Extra Large, the medium sheet
hid the required file row beneath the fold. The sheet now opens at the
large detent for accessibility sizes and stacks labels above values.
The same drawing test passed in dark appearance at that size. It requires
the file selector to be hittable before attempting a tap.

The iOS 18.6 SE also passed the project hierarchy, document and drawing
fullscreen, scrolling, Source history, keyboard rotation and comment
layout checks. As on iPad, the initial comment accessibility audit
flagged an empty system keyboard suggestion. Two unmodified repeats
passed. No audit findings were filtered.

### Insert compatibility and release checks

The workbench from `cf04362` passed 106 current phone browser tests
across iPhone WebKit and Android Chromium. The archived bridge suites
passed 41 tests for build 4, 41 for build 3 and 22 for build 1. The
initial build 3 run was interrupted during simulator load and restarted
from the beginning. The current bridge test opens and cancels the
fallback form before changing views. On desktop, 28 Chromium and Firefox
checks covered native choices, pending and stale edits, existing files,
custom components, the context menu and the original keyboard focus.

The first web unit run timed out on the export asset limit test. That
case passed unchanged in isolation and on the complete rerun. With the
three D2 switches enabled, all 2,001 tests passed with no skips. All
page budgets passed. The project used 345.4 kB of JavaScript and 31.9 kB
of CSS compressed with gzip. The release build regenerated the tracked
renderer manifest, leaving the checkout clean.

The mobile suite passed 63 unit tests. Type checks, lint on affected web
files, mobile lint, the 23-area inventory, Swift formatting, 20 package
tests in each configuration and three release verifier tests passed.
Cloudflare reported version `b651f6d2-fa66-4926-aa70-f132e1c43616` at
100 percent on the mobile preview. The root, project, sign-in and password
routes served the new entry. The entry, service worker, editor, preview
frame and sign-in scripts matched the local files byte for byte. The
archive passed validation against the deployed host and its Apple domain
associations. The production site and distributed binary stayed unchanged.

The Release simulator app used that preview on a fresh 11-inch iPad Pro
running iPadOS 18.6. All eight checks passed. They covered the project
hierarchy, both fullscreen presentations in three orientations, keyboard
clearance, Insert while typing, a saved divider after restart, a drawing
chosen by name and reaching the sign-in form. Screenshots confirmed that
the label and chosen file were visible together, that cancelling returned
to the original heading and that the sidebar disappeared in fullscreen.
The system home indicator and multitasking control can appear after touch.

### Duo on the updated mobile preview

On the closed iOS 27.1 simulator, the Release app passed the drawing
picker test, including the required file and the path in Source. The
document and canvas each entered fullscreen, kept the exit control
within two points of the entry position and restored File actions.
Those two tests then failed when XCTest reported Landscape Left while
the window stayed 466 × 678. The rotation assertions remain in place.

The keyboard tests selected the first key, which on this version of
iOS was a zero-size padding element. The test now waits for a hittable
space bar. On a short side toolbar UIKit can move the app's actions
into More. The separate fixed-pose test uses the Done button in the
keyboard accessory row instead. It passed with the closed Duo. Done
dismissed the keyboard, tapping the heading again brought it back, the
picker showed “After block 1” and Cancel restored the same heading.

Two runs waited twice for a minute for UIKit's menu animation signal
on this simulator. Projects also loaded slowly. A Mac request took
nearly eight seconds to resolve the preview host and a deployment
status check timed out once. The next verification confirmed the same
deployment, matching assets and signed archive. There is no evidence
that these delays share a cause.

A second boot for a manual check in Device Hub reported “Data Migration
Failed” before the simulator appeared as booted. Rotate Right turned
the outer frame. The inner display remained black after Open, including
while Device Hub exposed the Home Screen and the app icon. A direct
app launch did not return in eight minutes. Partially Open did not yield
a visible editor either. This does not establish why the earlier
rotation failed. Repeat on a working Duo before signing off on rotation
or changing the layout to work around this simulator.

### Pro Max on the updated mobile preview

The Release build used a fresh iPhone 16 Pro Max simulator on iOS 18.6.
The first runner stalled before a test started. On retry, the drawing
fullscreen test passed and the app timed out during relaunch for the
document test. All three keyboard tests passed in the same run. The
document test then passed unchanged in isolation.

In portrait and both landscape directions, the document and drawing
tests measured the window, tapped Full screen, verified that Exit stayed
within two points of the original button and returned to File actions.
In the screenshots, Insert sits above the view selector in landscape,
clear of the active line. With the keyboard open, Done dismissed it
in one tap. Insert retained the heading's position after tapping it
again and after rotation. The drawing tools occupied one bottom row.
The system home indicator was visible in some frames after touch.

### Archive, export and account associations

Seven locally signed archives carried version 0.3.0 (5). The old check
accepted `bc1ecd3` despite its older bridge. Only `cf04362` contained the
current `Workspace.js`. The updated [release verifier](../apple/README.md#release-verification)
accepted that archive and rejected the older bridge. Both domains and
Apple's cached copies served the app ID for credentials. The preview
also included the two content routes and both account callbacks.

A manual debugging export failed because the profile is Xcode managed.
Xcode then exported a development IPA using its cached signing assets.
The package and the archive had the same arm64 build identifier.
The distribution check rejected the IPA because it permits debugging.
All seven verifier tests and four association tests passed, along with
strict TypeScript and lint for the verifier.

The Mac had an unexpired App Store profile for this app, and one valid
local signing identity for development. No local distribution identity
was available. An App Store export remains unverified. No new credentials
were requested and no build was uploaded.

### Source taps during menu changes

When the shared editor finished checking suggestions, it rebuilt the menu
and invalidated the entire document's commands. A Source tap that was
already on its way from UIKit could disappear. This happened while reopening
a guest draft and reproduced reliably by holding a Source command across
a suggestions retry. The new editor keeps the document controls valid
and versions the positions in the file menu separately. A stale Retry
cannot start a review after Suggest changes takes its place.

The failing WebKit case passed after the change. Both phone browsers
also edited a guest note, backgrounded it and returned through a synthetic
email link. The account received the saved original. The draft appeared
in Rendered and Source, stayed local until Save and survived a synced
reload. The fixture saw one verification request and one new project.
This tests the app's callback handling after delivery. It cannot exercise
Mail or a system passkey prompt.

### Invitations and deleted projects

The project list already received both totals. Swift decoded them but
omitted them from the list, so the management page was the only way to
discover a pending invitation or a deletion with potential local edits.
The first unfiltered page now shows one native disclosure row when either
count is positive. Both actions use the shared management page and its
existing confirmation before removing changes.

On a disposable iPhone 16 Pro simulator with iOS 18.6, the first test
build targeted the standard app and stopped before testing any behavior.
With `GUEST_FIXTURE` on the runner, all three tests passed. The fixture
published two invitations and one deletion. The row opened Manage projects
and showed just the deletion on return. It disappeared after dismissal.
The other tests exercised search, category filters and a change of account
before a previous request completed. The simulator was removed afterward.

The browser checks used a synthetic service and the real project store.
An owner deleted a shared project with a local draft. Both mobile browsers
downloaded the recovery ZIP, checked its only file and exact text, cancelled
removal, then confirmed it and accepted an invitation as a viewer. The
counts and visible projects followed each step.

Two more phone tests signed in through a simulated email link and signed out
from the account menu in Manage projects. Both browsers cleared the library,
rejected an old project selection, sent one logout request and reopened as a
guest. No real account or installed app was changed by these checks.

### Release candidate from `3b5740d`

- 112 current mobile browser checks passed, including the four recovery ZIP
  and sign-out checks run separately. The archived bridge suites passed 41 tests for
  build 4, 41 for build 3 and 22 for build 1.
- All 2,001 web tests and 63 mobile unit tests passed. The parity inventory
  covered 23 areas. Type checks, affected web lint, mobile lint and bundle
  checks passed. Initial project scripts used 345.2 kB and styles used
  31.9 kB after gzip compression.
- Swift formatting and all 20 package tests in each of Debug and Release
  passed. All 11 release verifier and association tests passed.
  The signed archive contains the new Projects copy and the checked bridge.
  Its arm64 executable UUID is `03E853CB-335B-3710-B65B-5F2A9287C4A0`.
- Cloudflare reported `19a2b4d0-d091-4f71-9e9b-a0e4e5bda3a9` at
  100 percent on the mobile preview. The root, project, sign-in and password
  routes served the new build. The entry, workbench, preview frame, sign-in
  script and service worker matched the local files byte for byte. The
  archive passed the hosted association and signing checks. The production
  site and TestFlight were unchanged.

Fresh, isolated guest sessions opened the hosted welcome note with the
archived Swift bridge in mobile WebKit and Chromium. In both engines the
menu had two revisions within one document scope. Source, entering and leaving
fullscreen, returning to Rendered and reloading passed. Playwright's
service worker blocker raised sandbox errors in its own startup script.
With normal browser settings the settled runs reported no uncaught errors.

A separate WebKit stress check deliberately reloaded the whole page during
an Excalifont fetch. The departing page logged three failed fetches from
Excalidraw after the request was cancelled. The next page rendered the note
and fetched its fonts from the preview with HTTP 200. Rapid view switching
alone did not reproduce those errors. This cancellation remains visible
in diagnostics.

### Drawing tools on a folded screen

The shared editor positioned the drawing inside the usable pane but measured
its More tools menu against the entire window. The menu renders separately
from the canvas, so it missed the fold margins. With a drawing in the
lower pane starting at y = 476, Fit drawing appeared between y = 136 and
176. In the upper pane ending at y = 475, Fit drawing straddled the hinge.

The menu now uses the same four margins as the editor. In the 669 × 951
test window, its vertical bounds moved to 60–402 for the upper pane and
536–878 for the lower pane. Fit drawing worked on both sides of a vertical
division and after unfolding. The open menu followed the drawing when
the active pane changed. Both browsers scrolled to the last item, returned
to the first and tapped Fit drawing on the hosted preview. A separate
check kept the original Source editor mounted and dirty through all four
positions and unfolding. The added text survived Save and reload.

These checks use WebKit and Chromium with the Swift bridge, a guest workspace
and synthetic UIKit geometry. They cover the shared editor and its menu.
They cannot settle the [Duo simulator rotation failure](#duo-on-the-updated-mobile-preview)
or prove the position of native buttons in a physically folded window.

### Updating a guest workspace and reopening it offline

In isolated guest profiles on the hosted preview, WebKit and Chromium
kept `index-DfiF0K4K.js` until the user chose Update ready. Each then
loaded `index-DnY-xtjZ.js`. The added line with emoji, Chinese and accented
Latin text was visible before and after the update. Chromium also
reopened the note offline on each version. The hosted check compared
visible lines. CodeMirror renders only part of a long file, so that
comparison cannot establish that every line survived.

WebKit's simulated offline reload returned an internal error. A minimal
page with only a service worker reproduced the error. Blocking requests
in Web Inspector also blocked the navigation itself. These attempts
did not establish whether the hosted page could reopen offline in WebKit.

With a local copy of the release files, stopping the app server let both
browsers reopen the note, edit and save it with the server unreachable.
Both engines passed the visual check at first. A second run in fresh
pages reported a missing line at the bottom of the viewport. CodeMirror
had mounted a different number of lines after the first edit.

The [mobile regression](../tests/mobile/apple-workbench.spec.ts) now asks
the Swift draft recovery interface for the complete document. It
compares the text of each save against the previous document plus the
exact insertion, including newlines. A fresh page must restore the same
text with no pending edits. The test stops its own [server](../tests/browser/offlineBuild.ts)
before the first reopen and keeps it down for the second edit and reopen.
It covers web storage and the editor commands. Testing the installed
app's identity and its native draft journal requires a separate run.

A local replay used the same entry and workbench filenames as both
deployments. The Swift bridge returned the entire document, including
the paragraph below the tabs. In both engines the initial 992 UTF-16
units became 1,020 after the first save. The whole string matched before
and after Update ready. The server then stopped and an independent
request failed. Both browsers restored the text, saved a second edit
and returned all 1,037 units exactly on reload. No page errors occurred.
The test used equality on the complete strings, including line breaks.

All 34 Swift bridge browser cases passed on the final run, including the
two new offline checks. All 18 desktop offline cases passed in Chromium
and Firefox, including the service worker update.

### Preview verification for `716dff7`

- The 116 phone browser checks passed before deployment. The archived
  bridges passed 41 checks each for builds 4 and 3 and 22 for build 1.
  Two additional checks changed the active pane with the drawing menu open.
- All 2,001 web tests passed with the optional D2 cases enabled. The
  notices check timed out at 60 seconds during concurrent builds and
  took 22 seconds on the unchanged full rerun. The 63 mobile unit tests,
  11 release and association tests, 23-area inventory, type checks,
  affected lint and bundle checks passed.
- Cloudflare served `03ef8ada-6a07-485c-88ce-c48e2019d68f` at
  100 percent on the mobile preview. The root, project, sign-in and
  password routes passed. The entry, workbench, preview frame, sign-in
  script and service worker matched the local files byte for byte.
  The archive passed its signature, bridge and public domain checks.
  The Swift sources and archive remain at `3b5740d`. The production
  site and TestFlight binary are unchanged.

### Source line numbers in fullscreen

Changing only the editor’s top inset left the CodeMirror gutter at its
previous position. On a short note the first line moved from 102 to 48
points in fullscreen while its number stayed at 102. The same problem
occurred after reducing the inset without resizing the window. The
[Source editor](../src/features/source/TouchSourceEditor.tsx) now requests
a measurement when the inset changes. It keeps the existing editor,
selection and undo history.

The [regression](../tests/mobile/apple-workbench.spec.ts) uses a 375 × 772
viewport and verifies that the note stays clean. All 120 phone browser
checks passed. The earlier bridges passed 41 checks each for builds 4
and 3 and 22 for build 1. All 2,001 web tests, 63 mobile unit tests, 10
release and association tests, type checks, lint and bundle checks passed.

The mobile preview served `e0c2e49` as version
`b0782a8f-2971-4e8c-acb6-8f66ddda5328` at 100 percent. The host and
signed archive checks passed. The entry, service worker, workbench and
Source scripts matched the build. A live guest edit in iPhone WebKit and
Pixel Chromium put the line and its number at 102, 48, 102 and 69 CSS
pixels through entry, fullscreen, exit and a separate inset change.
Neither browser reported a page error.

### Stage Manager and the navigation bar

The editor can move between two native navigation bars when UIKit
collapses the split view. We kept the document and its controls in
memory, so an unchanged document skipped the work of attaching the
buttons to the new bar. Expanding a dirty Source note left the title
visible without Save or Back. Shrinking a drawing could bring a second
navigation bar back over the canvas.

The [split view](../apple/App/WorkspaceSplit.swift) now asks the
[editor](../apple/App/Editor.swift) to restore its bar on both transitions.
It keeps the open document and draft. In floating iPad windows the canvas
leaves one button position for the system window controls. This offset
does not apply to a full-size iPad window or a phone.

On 11-inch iPad Pro simulators with iPadOS 26.1 and 27.0, the
[Stage Manager journey](../apple/UITests/Journeys.swift) used the real
resize handle to go from 1210 × 834 to 375 × 486 and back. The sidebar
hid at compact width. The unsaved line remained visible in fullscreen
and the exit control occupied the same frame. After expansion the test
used Save and Back, reopened the note and found the line. It then
resized a drawing, checked for one File actions button and no navigation
bar, and used the unobstructed Back button to return to the list.

### Keeping Source controls above the keyboard

On the iPhone 18 Pro Max simulator with iOS 27.0, 11 of 12 journeys
passed on the first run. The Source formatting run selected a word,
applied Bold, undid it and redid it. On the first landscape turn the
Undo button moved to y = −385 and stayed there for six seconds. The
keyboard had already changed size while WebKit was still laying out a
956-point portrait page. The final page height was 440 points.

[Workbench geometry](../src/features/workbench/WorkbenchPresentation.tsx)
now observes the workbench itself as well as the visual viewport. The
[regression](../tests/mobile/apple-workbench.spec.ts) independently changes
the two heights in that order. It failed on the previous editor and passed
after the change in WebKit and Chromium. The corrected editor in the Swift
simulator guest passed both landscape orientations and the return to portrait.
The reopened note contained the exact formatted source.

The mobile preview serves `7f72036` at 100 percent as
`3f72b97f-cd21-4ffd-a2e5-79785ac7d119`. The deployed entry, service worker
and editor assets matched the release build. The live guest check in
both browsers placed Undo from y = 131 to 179 with the keyboard starting
at 192. All 122 mobile browser checks, 104 checks with archived bridges,
2,001 web tests, 10 release and association tests, type checks, lint and
bundle budgets passed.

On iOS 18.6 the Swift app passed Source formatting and rotation, the
rendered keyboard and both fullscreen journeys. Stopping the guest
WebKit process during a note, a comment and a drawing passed the three
recovery tests. A fresh Duo simulator passed drawing insertion after
the first simulator failed to initialize. This does not establish
rotation or physical fold behavior. The iOS device target compiled
without signing. The development archive from `3b5740d` predates the
native iPad changes.

The Release app also passed against the live preview on a fresh iPhone
18 Pro Max simulator running iOS 27.0. The test selected a word, applied
Bold, undid and redid it, turned both ways with the keyboard open and
returned to portrait. Undo remained reachable in all three orientations.
After termination and relaunch the note still contained `**Pineapple**`.

### File list accessibility

The first accessibility audit on the iPhone 18 Pro Max simulator flagged
the three starter filenames as unreadable. Projects and both views of
the welcome note passed. Each row now announces the full filename and
the type represented by its icon. Search results expose the containing
folder as a separate value. The visible names and paths are unchanged.

The [workspace and file management tests](../apple/UITests/Journeys.swift)
check the labels, move a note, cancel deletion, duplicate the note and
find the original with inline search. The iPhone SE with iOS 18.6 and the
iPhone 18 Pro Max with iOS 27.0 passed both tests. On the 11-inch iPad
Pro with iPadOS 26.1 the file workflow passed. The last audit, in Source,
found a separate issue.

### Source line numbers and remote saves

The iPad audit reported potentially inaccessible text without identifying
an element. WebKit exposed the Markdown runs. Hiding just the line numbers
in a disposable diagnostic build cleared the warning. The editor now
exposes the gutter as a single graphic with the current line and total.
The [browser test](../tests/mobile/apple-workbench.spec.ts) failed in
both engines before the change. It checks the label on open, after moving
the caret, adding a newline and undoing it. The iPad audit passed with
the numbers visible. No accessibility findings were filtered.

Four [reading position tests](../tests/browser/source-update-continuity.spec.ts)
also showed a jump when someone saved a change above the visible line.
With a 76-point inset, the first visible paragraph moved from 16.375 to
92.75 points. The scroll calculation counted the covered area twice.
The [touch editor](../src/features/source/TouchSourceEditor.tsx) now
measures from the same edge as CodeMirror. The four positions and both
selection tests passed on WebKit and Chromium.

The preview serves `085a3e1` at 100 percent as
`f3ebe867-8733-46d6-9e91-fc2c7b17fcb1`. The entry page, service worker,
application script and Source editor matched the build. All 184 browser
checks passed, including the shared mobile cases. The archived bridges
passed 104 checks. Build 3 timed out once returning to Projects. Repeating
its full suite separately passed all 41 cases with unchanged timeouts.
The web suite ran 2,001 tests with 13 skips and zero failures. Type checks,
lint, bundle budgets and hosted association checks passed.

### File actions with a collapsed iPad keyboard

The iPadOS keyboard key can collapse the keyboard to its shortcut bar.
Opening File actions then changes the keyboard frame. Swift replaced the
presenting button as it restored Share, dismissing the menu before the
user could select Rendered. The [editor](../apple/App/Editor.swift)
now leaves Source navigation items in place when only the keyboard changes.
Rendered still follows the keyboard and moves Insert in short windows.
The new regression failed on a fresh iPad simulator before the change
and passed afterward. The formatting test uses the editor’s own dismiss
control so both dismissal paths have independent coverage.

The Release app then passed the formatting, collapsed keyboard,
sidebar and four accessibility audits against the live preview on an
11-inch iPad Pro simulator running iPadOS 26.1. The same Source formatting
and accessibility checks passed on an iPhone 18 Pro Max with iOS 27.0.

### Rendered text with the keyboard in landscape

Two runs on the Pro Max showed the first heading behind the file title.
The Insert button was already in the correct position. In a separate
diagnostic build, rotating with the caret in that heading moved the
outer WebKit scroll view up 58 points. The document already has its own
scroller. Adding another top inset moved the heading farther out of view.

The Swift editor now ends the rendered web view at the top of a
full-width docked keyboard. It keeps the full window for a floating
keyboard, Source and drawings. The scrolling document still extends
under the top bar. The rotation test checks the heading against the
bar, Insert and the keyboard accessory row.

The second heading exposed a different error. After rotation the keyboard
covered the caret, which was still 295 points down a 148-point visible area.
The [isolated frame](../src/preview/preview-entry.tsx) now checks the
active insertion point after a resize or inset change. It moves only its
own scroller and only if the caret falls outside the visible text area.
Selection, deliberate reading scrolls and inactive documents keep their
positions. The [browser test](../tests/mobile/apple-workbench.spec.ts)
failed in both engines before this change.

The iPhone SE also showed that WebKit can report a large scroll before
UIKit finishes resizing. One run reported 221 points with no drag.
After pressing Hide keyboard, Share and File actions were gone. Swift
now reports when the rendered keyboard is present. The workbench clears
a pending bar collapse when the frame arrives, even if the scroll came
first. A subsequent drag still hides and restores the bar. The SE passed
the same test with fresh storage. A separate sign-out test now waits for
the signed-in menu before reading state from the new page after redirect.

The mobile preview serves `1b6c289` at 100 percent as
`19c3ec62-5544-49be-8abf-f4ba88363316`. The page, service worker and
five editor assets matched the uploaded files. The four entry routes
and app associations passed. The production site and TestFlight binary
were unchanged. The 188 browser checks and 104 archived bridge checks
passed. The web suite ran 2,001 tests with 13 skips and zero failures.
Type checks, lint and bundle budgets passed. The Swift Release build
passed on the simulator and for an unsigned iOS device target with
warnings treated as errors. All 20 Swift package tests passed.

### Release simulator checks on the updated preview

The development-signed archive at `1d1477f` passed the local signature,
entitlement, editor bridge and live association checks before and after
copying it into Xcode Archives. The M2 Max built the app and ran the
simulators. Only the original Mac held a development signing identity.
No distribution export or TestFlight upload was made.

The 12 checks below passed against the mobile preview. The two existing
phones each needed one repeat. Their first launch showed **Update ready**
and the cached editor still lost the later heading. After reopening the
same installations with the new editor, both kept the caret visible and
restored Share. The reruns preserved the local notes. An open editor is
never forcibly reloaded to activate a new version.

| Simulator | Checks passed |
| --- | --- |
| iPhone SE, iOS 18.6 | First heading, later heading, reading gestures |
| iPhone 18 Pro Max, iOS 27.0 | Both headings, reading gestures, Source formatting and persistence, accessibility audits |
| 11-inch iPad Pro, iPadOS 26.1 | Both headings, File actions after collapsing the keyboard |
| Closed iPhone Duo, iOS 27.1 | Dismiss and reopen the keyboard, open Insert at block 1 and cancel in the same position |

The Duo check kept the device closed throughout. The folded, partially
open and open transitions remain unverified.

### Interrupted Source edit during an upgrade

On an iPhone 18 Pro Max simulator running iOS 27.0, Swift missed a
recoverable edit on two opens. WebKit sent the file identity while UIKit
was pushing the editor. A queued route returned from `didShow` before
the recovery check. Moving the check alone also failed because UIKit
still supplied a transition coordinator inside that callback.

Navigation now remembers the controller that finished appearing. It
rechecks that editor after applying a queued route. Before presenting,
Swift confirms the editor is still visible and still owns the open file.
Switching files during a read must never offer the previous file’s draft.

The React Native simulator build from `323a6575` created a guest workspace
on a loopback HTTPS site. A separate process ran that revision’s Source
session and SQLite journal writer with the same guest key. It stopped
with one edit submitted and a newer one pending, before checkpointing.
Installing Swift over the app changed the data container and preserved
the write-ahead log byte for byte. This exercise simulates the earlier
native writer. The inline web editor ordinarily keeps its drafts in WebKit.

| Action | Observed |
| --- | --- |
| Decide later | The original document and the pending receipt both remained. |
| Restore on the next launch | The newer local text appeared. Swift removed the old receipt after the editor confirmed persistence. |
| Quit before Save and reopen | The newer text was still unsaved. No duplicate alert appeared. Save succeeded. |
| Seed another receipt against the old base | The alert offered a separate copy and omitted Restore. Deferring preserved the saved document and the other draft. |

The [repeatable simulator test](../apple/README.md#interrupted-source-edits-on-upgrade)
passed on an iPhone 16 Pro Max with iOS 18.6 and an iPhone Duo with
iOS 27.1. Each run created a new guest, wrote a matching receipt with
the legacy writer and verified deferral, restoration, unsaved relaunch
and Save. It did not change the Duo’s fold state. The interrupted writer
and the in-place simulator install above were separate checks.

The M2 Max built the simulator and unsigned device Release targets with
warnings treated as errors. All 20 WorkspaceKit tests passed in Debug and
Release. The seven archive verifier tests, Swift formatting, lint and
type checks for the runner passed. The original
Mac signed the development archive from `ec60f30`. Its signature, entitlements,
bundled bridge and live domain checks passed both before and after copying
it into Xcode Archives. This change requires a new binary. The mobile
preview, production site and distributed TestFlight build are unchanged.

Against the hosted mobile preview, an iPhone 18 Pro Max simulator on
iOS 27.0 passed five additional journeys with the new binary. These
covered fullscreen, opening another document over an unsaved edit,
Projects and the file list, nested links on cold and warm launches,
and scroll gestures in both Rendered and Source. Back returned to the
containing folder after either link. Scrolling kept bottom controls in
place and left the keyboard closed.

### Opening a link while deciding whether to save

On iOS 18.6 the alert from an unsaved note remained visible over a
different, saved document for the entire 12-second check. The old
button sent Save to whichever file happened to be active. The pending
Back action also treated any clean document as proof the save had
finished. The test observed the stale alert. It did not demonstrate a
write to the wrong file.

A route change now cancels the close request. A change of editor scope
does the same, including when UIKit reuses the current controller. The
alert can send Save only to the original, visible document while Save
is still enabled. The incoming link keeps the original draft available.

The new `testDocumentLinkWhileConfirmingClose` failed before this
change on iPhone 16 Pro Max with iOS 18.6. The Release simulator build
then passed on that phone and on an 11-inch iPad Pro with iPadOS 26.1
against the hosted editor. The linked note opened without an alert.
Returning showed the original typed word as unsaved. Save and close
returned to the list. After termination, the same note reopened with
the word intact and no pending Save action.

Swift formatting passed. The development archive at `31be48b` passed
signature, entitlement, bridge and host checks before and after copying
to Xcode Archives. The tests exercised guest files. No signed-in data,
new preview deployment or TestFlight delivery was involved.

### Handling provider errors and cancellation

The iOS 18.6 simulator rejected the isolated guest’s localhost HTTPS
callback because the guest has no associated domain. Authentication
Services reported `canceledLogin` with a failure reason. A real tap on
Cancel produced the same code without a reason. Treating both as a
silent cancellation left the person looking at an idle sign-in form
after the system rejected the request. This reproduced in the local
test. It does not show that the signed app has a domain problem.

The host now keeps a plain cancellation quiet. If the system supplies a
failure reason, the app suggests retrying or using an email link.
It does not show or compare the system’s error text. Only a successful
response on the configured HTTPS origin and sign-in path is accepted.

On iPhone 16 Pro Max with iOS 18.6 and iPhone 18 Pro Max with iOS 27.0,
the [isolated guest](../apple/README.md#isolated-on-device-editor)
showed the new message on two consecutive attempts and allowed dismissal
each time. The control used a temporary copy of the guest with a local
test callback scheme so the system would present its real consent
dialog. On both simulators, cancelling twice returned to the same screen
without a message. No provider received credentials. The temporary
scheme was excluded from both the app and the committed test fixture.

The update passed Swift formatting, the simulator Release build and a
development archive from `df357d3`. The archive passed signature, host,
entitlement and bridge checks. Neither the synthetic rejection nor the
control proves a real OAuth callback. Existing passkeys, fresh email
links and hosted provider sign-in still need account-owner verification.

## December 22, 2026

### Back from a link inside a note

Opening a link inside a note could replace the file, so Back returned to
the file list and skipped the original note. Swift now keeps the original
navigation entry with its list or search underneath. Choosing from the
sidebar replaces the detail. Switching editor modes stays on the same
controller.

Each window has one live WebKit view. Swift captures the original note
after the link menu closes for the interactive transition. Cancelling the
swipe leaves the linked file open. When UIKit commits the pop, the
original controller takes the web view back and asks the workspace to open
the retained draft. The preview image is excluded from accessibility and
cleared on memory pressure and account removal. The new workbench also
prevents a stale tap highlight from appearing where the menu used to be.

### Scrolling to the end of a note

On an 11-inch iPad the last line was close enough for one swipe to reach
the end. A recording showed the bar disappear, then immediately reappear
as WebKit settled. The editor had counted the spring back from beyond the
last line as a reverse swipe. Rendered and Source now report positions
inside the scrollable range. The content still bounces.

The same iPad test failed with the old editor and passed on both the
updated loopback guest and the hosted Release app. Two forward and reverse
pairs in each mode hid and restored File actions, kept the keyboard closed
and left each bottom control within two points of its starting position.
The hosted build also returned to an unsaved linked note and hid the
sidebar for fullscreen, rotated to portrait and restored the file list.

### Version history and removed passages

The daily comparison previously loaded above the individual saves and
moved the selected row away from a finger. On a phone the saves now appear
first. A browser test delays the comparison and checks that the same save
stays under the tap. Wide screens still show the comparison first.

A separate browser case deletes an entire section with a discussion.
Comments still shows the original quote and reply. The test selects
replacement text, confirms the reattachment, checks the thread sent to
Swift, then uses Reveal to check the highlight and the stored range.
It uses a simulated service in WebKit and Chromium. This covers the
bridge and storage contract. It does not exercise two hosted accounts.

### Mobile preview update and guest data

The mobile preview runs `8e09c2b` at version
`520966bf-239c-45ea-b9c9-4b573154658e`. The previous version was
`19c3ec62-5544-49be-8abf-f4ba88363316`. The M2 Max built the editor
and the Mac with release credentials published only the mobile preview.
The worker code, production site, account services and TestFlight binary
did not change.

The edge initially returned the old entry and HTML for some new scripts.
After propagation all 33 changed files matched the candidate byte for
byte on their ordinary URLs. The entry, Projects, sign-in and guest note
routes all selected `index-D7wPnuIa.js`. The service worker and hosted
app associations passed verification.

An iPhone 16 Pro Max simulator running iOS 18.6 already had a saved note
with an internal link from the old preview. The Release app accepted
Update ready from that note, displayed the original link, then reopened
the same note after termination. The link actions still worked. A short
edge swipe in a second, unsaved note kept the linked destination open.
A completed swipe showed the draft again and Save and close succeeded.
The recording showed the original page during the swipe without the
dismissed menu or the tap highlight.

The [guest storage test](../apple/README.md) now accepts the previous
preview build as input. With the exact previous and candidate assets on
one local origin, both WebKit and Chromium retained a Unicode edit through
the update. WebKit could report an activating worker even after rendering
the new module. The test shuts down the server, opens a fresh page,
checks the active worker and the new module, compares the full Source,
edits offline and reopens the saved text. It passed twice in each browser.

### Pro Max in dark mode after the update

The same upgraded simulator passed the document and Excalidraw fullscreen
journeys in portrait and both landscape directions. Each exit control
stayed within two points of its entry position. Back, File actions, the
view controls and Insert or drawing tools were absent in fullscreen.
The iOS home indicator can remain visible during a system gesture. UIKit
controls when it fades.

Rendered and Source passed eight alternating reading drags without
showing the keyboard or moving the bottom controls. Editing the title
then brought up the software keyboard. The controls stayed above it
through both landscape directions and back to portrait. Dismissal
restored the original Insert position. In the dark appearance captures,
the upper material was dark and the landscape buttons were outside the
text column.

### Duo after the macOS update

On a fresh iPhone Duo simulator running iOS 27.1, the outer window
measured 466 by 678 points. The hosted build kept Fit and Full screen
separate and returned from fullscreen in the same spot. The Insert test
dismissed and reopened the software keyboard, opened Insert at the first
heading and cancelled. Rendered and Source passed the reading gestures.

On a separate fresh boot, both fullscreen journeys passed their portrait
checks. The device reported Landscape Left but the app window remained
portrait. Both rotation assertions failed. The Mac UI test runner timed
out trying to enable automation before it could operate Device Hub.
This does not establish whether the cause is the device model, simulator
or application. Keep [rotation and folding](#duo-on-the-updated-mobile-preview)
open until the actual window changes size and the controls can be tested
on both displays and in a partial fold.

### Named actions on short toolbars

The Duo link test tried to find Save after typing with the keyboard up.
In that pose UIKit had moved Save and File actions into More. Opening it
revealed a separate problem. The rows were blank except for their icons.
The checkmark was exposed to accessibility as “selected”.

Icon buttons in Projects and the editor now give UIKit a titled
`menuRepresentation`. It uses the same action, scope and availability
as the button, or the same submenu commands. The toolbar stays icon-only.
The same note could be saved from the labeled menu with the keyboard up.
The title changed from Unsaved to Saved locally.

The same Release build saved with the Source keyboard up on the Pro Max,
iPad and closed Duo. After a cold launch each rendered the saved link.
The direct toolbar stayed icon-only on iPhone and iPad. The Duo repeated
both link gestures after dismissing the keyboard. The iPad test for the
collapsed keyboard initially searched for a heading as one accessibility
element in highlighted Markdown. Tapping the whole text view also missed the visible text. The test now
uses a point in the visible editor before checking that File actions
stays open long enough to select Rendered.
Cancelling the iPad share sheet returned to the editor.

An isolated guest with a synthetic account exercised the Projects toolbar
on iOS 18.6. Search opened in place and Cancel restored both rows. Filtering
by category and opening New project worked. Replacing the account during
search removed results from the previous account.

### Candidate checks on the M2 Max

After the restart, macOS 27.3.1 and Xcode 27.1 built Release targets
for iOS and the simulator. The native link changes are in `0fd7927` and
the menu correction is in `d9f4562`. The preview editor did not need to
change for the native menu correction.
The Mac with the signing identity archived Swift 0.3.0 (5) and verified
its signature, entitlements, bridge and live associations after deployment.
The archive uses development signing. Distribution signing remains open.

| Check | Result |
| --- | --- |
| WorkspaceKit | 20 passed in Debug and 20 in Release |
| Release verification tests | 7 passed |
| Final toolbar and navigation checks | 16 simulator cases passed across three devices, including the corrected iPad test |
| Web tests | 1,990 passed, 13 skipped |
| Mobile browser journeys | 194 passed in WebKit and Chromium |
| Archived iPhone controllers | 22 passed on build 1, 41 on build 3, 41 on build 4 |
| Desktop History, links, focus and touch | 35 passed, 3 skipped |
| Swift formatting, TypeScript, lint and initial bundle budgets | Passed |

The archived tests used the controllers and tests from each shipped
revision with the candidate's installed Playwright dependencies. They
check the web contract. Only an in-place signed upgrade can verify the
distributed app's storage and identity.

### Keyboard formatting in Source

In the iPad app, Command-B opened the web project browser over an
existing native sidebar. The workbench caught the key before CodeMirror.
On both mobile browsers a second tap on Bold added a second pair of
asterisks. The command checked for punctuation inside the selection
but left only the words selected.

Touch Source now handles formatting before the workbench can open its
panels. Keyboard and selection-menu actions use the same Markdown patches
as the toolbar. The editor checks the parsed span before removing a pair
of markers. This keeps other emphasis, independent spans, escapes and
fences intact. An empty pair can still be removed before typing. The
commands are limited to Markdown and MDX. Command-S in the editor stops
before the document's second save handler.

- Eight focused cases passed across WebKit and Chromium. The Android
  shortcut test explicitly sets the emulated platform to Linux because
  Chromium on the build Mac reports MacIntel even for its Pixel profile.
  It sends Control instead of Command. The cases include exact saved
  source, selection-menu input, shared undo in Rendered and unchanged
  drawing JSON and D2.
- The complete mobile run passed 200 cases. All 104 archived controller
  checks and eight desktop checks passed. The unit run passed 1,995 with
  13 skipped. Swift formatting, TypeScript, ESLint and first-paint budgets
  passed.
- Two upgrade runs per browser switched from the exact previous mobile
  preview to the candidate. Each stopped the app server, opened a fresh
  page, read the multilingual note and saved another edit offline.
- On disposable guests, Command-A, B twice, I, Z, Shift-Z and S passed
  through iPadOS 18.6 on the 11-inch Pro and 27.0 on the 13-inch Pro.
  Source reported the expected Markdown at every step. The title changed
  from Unsaved to Saved locally. The same italic word was present in the
  source after relaunching the app.
- On the 11-inch iPadOS 27 simulator the software keyboard stayed open
  through repeated toolbar toggles, undo, redo, both landscape rotations
  and the return to portrait. After a cold launch the note still contained
  the expected bold word.
- Hardware-key simulation was intermittent. Some runs missed Select All
  or a formatting or history command. A separate instrumented guest
  showed ordinary keystrokes reaching WebKit without the Command keys.
  One 11-inch iPadOS 27 run timed out waiting for two animation notifications
  after text selection. This remains open for physical iPad acceptance.
  The passing runs above used regular QA builds without instrumentation.

The [mobile preview](https://mobile-preview.elaborat.ing) now serves
`ae1bdc4`, Cloudflare version `117368f1-f3e4-481f-b284-d4293fec3121`.
All 25 changed files matched the candidate byte for byte, including the
entry page and service worker. The hosted editor, app associations and
development archive `Elaborating-d9f4562.xcarchive` passed verification.
On the 11-inch iPadOS 27 simulator the installed Release app kept the
original unsaved word and its Unsaved status through Update ready and
a cold restart. The same app had opened the duplicate web file browser
on the earlier preview. The update affected only the mobile preview.
The Swift binary, production site and TestFlight distribution stayed
unchanged.

On the 13-inch iPadOS 27 simulator, the Release app passed the toolbar,
undo, redo, rotation, Rendered and reopen checks against the live editor.
The full shortcut test remained unreliable against the live build. One
attempt applied bold but missed the second Command-B. XCTest waited for
four one-minute animation timeouts. A fresh installation missed a shortcut
too. As a control, a separate test typed `Pineapple` in the native New
note field, pressed Command-A and typed `Apple`. UIKit showed
`PineappleApple`. This reproduces lost key input outside the editor.
It cannot establish whether every key reaches Source on a physical iPad.
Keep the live hardware-key test open until that check passes.

### Local review follow-up

The shared editor changes beginning at `32b80f9` add scoped file opening,
local draft acknowledgements, editable comment refusals and explicit
return destinations. Keep the installed editor compatible during rollout.
An older cached workbench still uses its boolean open acknowledgement
and does not advertise Leave and keep draft.

Local verification on iPhone 16 Pro Max, iOS 18.6, used a synthetic guest
in a separate simulator. These are the checks to repeat for a release.

| Scenario | Observed result |
|---|---|
| Stop WebKit on a drawing or a backgrounded clean reader | Reopened the file with working controls. A deterministic package test checks the one-minute restart limit. |
| Stop WebKit during an edit or comment | The note retained its recovery and save path. Unfinished comment text remained available to copy. |
| Leave a draft and terminate the app | Reopening showed the entered text and enabled Save. |
| Follow a link | Button Back and swipe Back returned to the original note. View switching used one tap and kept the folder underneath. |
| Post comments | Selection and caret survived dismissal, rotation worked, and an uncertain reply retried once. A rejected comment accepted replacement text and posted it. |
| Manage project files | The file-management journey and the Projects to files to note hierarchy passed with the typed UIKit list. Search returned to its results. |
| Share a copy | Before cleanup, an interrupted export remained after relaunch. The new tests observed populated exports and verified removal after cancellation and interrupted relaunch. They never selected a destination. |

The 11-inch iPad Pro simulator on iPadOS 27.0 passed comment rotation,
one-tap view switching, search and return, share cancellation and sidebar
Focus. The first screenshot showed the Source and Insert circles touching
the translucent sidebar. The control area now uses the visible detail pane.
The repeat journey measures the gap and checks Focus through rotation.
The keyboard journey also checked the active heading and controls in
portrait and both landscape orientations.

The separate public host is for outgoing content links and for paths pasted
into Open workspace link. The existing installed host continues to own
account callbacks and local storage. The unsigned archive check verifies
the app identifier, both hosts, embedded bridge and absence of the guest
bundle. It does not prove distribution signing or Universal Link delivery.

The minimum deployment version is still iOS 16.4. Provider sign-in on this
host requires iOS 17.4. Earlier versions offer email or password sign-in.
The oldest runtime verified here is 18.6. Exercise the older fallback on
a supported device before claiming coverage. Also check window restoration
after system eviction, real share destinations and keyboard clearance on
short windows. See [local verification](../apple/README.md#local-verification).

### Persistent iPad browsing

On the iPad mini simulator running iPadOS 18.6, the portrait window is
744 points wide. Landscape is 1,133 points wide. This exercises both
layouts in one scene without requiring the user to enable Stage Manager.
The same filtered list stayed in the primary column from selection to
Back. A second journey entered a line of Source in portrait, verified the
unsaved line and selected row in landscape, saved in portrait and read
the line again after returning through Projects. The native Projects
search, whole-workspace search and folder query have separate owners.

Moving the search controller to another navigation bar can finish
dismissing it after the list has appeared in the new column. The browser
keeps the query and editing state through that dismissal. The mini checks
rotated both the Projects filter and the filtered folder list in both
directions. Cancel restored the unfiltered list. Switching accounts cleared
the previous search.

On the 11-inch iPad Pro with iPadOS 27 the new window opened full
screen. The prior window remained in the accessibility tree. The test
now checks which actions can actually receive taps before deciding
whether both windows are visible. Selecting the same project brought
back the unsaved editor. The leave confirmation, save, deep link and
reopen all passed.

In Stage Manager the real resize handle collapsed the sidebar and
restored it. The note kept its unsaved line, the Focus exit stayed at
the same coordinates and the saved text reopened. The narrow drawing
kept one File actions button and a Back button clear of window controls.
This run used Return for the alert's preferred action and checked that
the editor received the typed line. A floating window can have keyboard
focus without a software keyboard on screen.

In the loopback guest, all windows share one read-only asset server.
Selecting an already open project from a second window returned to the
first editor with its unsaved text. That run checked the leave alert,
save, a file link and the saved text after reopening.

In two fresh iPad mini Split View runs, the runner typed into
`Scenes/Inside.mdx` without saving and opened Projects alongside it.
After Home and a controlled termination, both windows returned. The
original had the exact unsaved line and an enabled Save button. An
incoming link to `welcome.mdx` reused the project window while Projects
stayed interactive. There was only one editor. Returning to the nested
note showed the same draft. Save and Back returned to the correct folder.
The second run reopened the note after Save and checked the line and
Saved locally status. Run [test-scenes.sh](../apple/QA/test-scenes.sh)
to repeat the journey. Real memory pressure and changing accounts during
restoration are separate release checks.

The Insert sheet can use short text from the editor's parsed blocks to
identify a position. It falls back to block numbers for older workbenches,
nontext blocks and distant positions in very long files. The existing
selection protocol still validates indices against the current revision.
On the mini, the keyboard test uses the navigation bar's Hide keyboard
action. On a short phone toolbar the test uses WebKit's Done button.
The external article check uses a reserved test domain to verify that
closing the in-app Safari sheet returns to the same workspace.

For a narrow native window, Source stops above the floating controls
when reading. Rendered keeps room for the controls above a docked
keyboard. A short landscape phone uses the side margins instead. The
Duo simulator passed Insert with the keyboard open, view switching and
reading gestures. Excalidraw-specific styles load with drawings and
diagrams so the project page stays within its existing CSS budget.

The browser keeps the same fullscreen button mounted when a window
crosses the compact threshold. Settings keeps its hit target at the
right edge of a phone while the session resolves. In Source a keyboard
resize can reveal the caret. Focus alone no longer scrolls the document
between taps of a word selection.

The drawing, diagram and image placeholders keep Back available. File
actions wait for the editor to supply the actual menu. The optional
loading field lets Swift disable the button during that interval. Older
workbenches omit the field and keep their previous behavior. Native
document menus keep their presenting button through save status changes,
including when the button moves into the system overflow menu.

### A callback during a background save

The background event flushes drafts through the same project guard
that protects navigation. A fast email return could arrive before that
guard released the project. Both calls then tried to hold the guard and
the second one was refused. This reproduced with a simulated account
and an unsaved guest edit. The mobile navigation adapter now waits for
the pending flush, then checks the current draft again before replacing
the document. A fresh refusal keeps the current document open.

The [navigation tests](../src/lib/mobileNavigation.test.ts) hold the first
save open until after the callback is dispatched. They check both successful
navigation and a second check that refuses to leave. The browser journey
also checks the draft remains local until explicit Save. This verifies
the callback inside the workbench. Delivery by the OS still needs the
signed application.

### Local verification after the browser changes

The rebuilt browser fixture passed all 208 mobile cases in a single
run, including the guest draft return in WebKit and Chromium. The 24
repeated callback cases and nine navigation and guard tests also
passed. TypeScript, lint and the existing first-paint budgets passed.
The project page measured 346.0 kB JavaScript and 31.8 kB CSS compressed.

During the same review, 22 targeted desktop cases and 104 compatibility
checks against the controllers from shipped builds 1, 3 and 4 passed.
The compatibility run preceded the final navigation change. The iPhone
16 Pro Max simulator passed all six final control and accessibility
journeys. A clean Duo simulator passed the short-window Insert and view
switch journeys. The Swift package passed 24 tests in both configurations.
Both the simulator build and the unsigned device archive passed the
local checks. These results do not cover a new deployment or signing.

### Candidate f447b0b7

**Opening files.** An unfinished read disabled the Back gesture. A completed
swipe now cancels just that read. Cancelling the swipe keeps it active. An
error that arrives during the push waits until UIKit finishes the transition
and appears only on the surviving screen. The iPhone simulator checked both
swipes, Keep waiting, an error and a successful retry against a delayed
IndexedDB result. Linked-note Back, draft retention and the workspace
accessibility audit also passed.

**Text size.** The Source gutter remained at 12 pixels when the text doubled.
Line numbers now scale with the editor. WebKit and Chromium measured 24 pixels
beside 32-pixel text, with rows aligned after switching fullscreen and back.
The iPhone simulator also showed the pending save status at Accessibility
Extra Large in portrait and landscape.

**In-place upgrade.** On an iOS 18.6 Pro Max simulator, the React Native client
from `323a6575` signed into a local HTTPS test service. Its simulator metadata
reports build 1 even though the code is from build 4. Swift replaced the app
without clearing the container. The pending note and session survived the
outage. Reconnecting produced one write with the expected text and no
second sign-in. A separate conflict preserved the remote note and the local
copy. Revoking membership while backgrounded left a visible local-only
warning and removed Comments. Viewers received fresh text without editable
controls. These tests used simulated accounts.

**Restoration.** Terminating the foreground process immediately after Back
could reopen the last backgrounded document. After going Home, terminating
and relaunching, the app returned to the expected folder or Projects.
The system saves a scene during backgrounding. The restoration checks do
not promise that the latest navigation survives a foreground crash.

**Checks before publishing.** The mobile suite passed 208 cases. The
compatibility run passed 104 cases against the older controllers. Four
browser runs switched from the previous preview cache to this build,
then reopened, edited and saved a multilingual note offline. The web
tests passed 2,001 cases with 13 skips on rerun after one timeout building
third-party notices. Lint, type checking, bundle budgets, strict Swift
formatting, the bridge check, seven release-verifier tests and 24 Swift
package tests in each configuration passed.

**Preview and archive.** Only the mobile preview changed. All 178 changed
responses, including the entry page and service worker, matched the candidate
byte for byte. Its app association and the archive passed the release check.
The arm64 executable and crash symbols have the same UUID. Local export of
the preceding candidate found no matching distribution identity and private
key on this Mac. The current archive is development-signed. No upload was made.

The hosted Swift simulator reopened an unsaved guest note across the preview
change, chose Leave and keep draft, reopened it, relaunched and saved locally.
The earlier launch had quit before its offline cache finished installing,
so this path loaded the new editor directly.

On a second Pro Max simulator, a local HTTPS server served the previous
preview files. We checked that WebKit had registered the previous service
worker by comparing its hash, then created and reopened an unsaved note.
After the server switched to the candidate, Update ready appeared above
the fullscreen control. The exact text and Unsaved status survived the
update and a cold launch. After saving, we checked the new worker hash
and stopped the server. The app opened again offline, accepted another
edit, saved locally and showed the edited text after another relaunch.

**Back during a dialog.** On the hosted Release app, `testExportPanelBack`
opened Export to Google Docs. The Pro Max on iOS 18.6 hid the native
navigation buttons and the Duo on iOS 27.1 cleared the side toolbar.
An edge swipe left the dialog in place. Cancel restored the controls,
then Back returned to the file list. The test did not send a document.
The Duo check used the outer display in portrait.

### Duo display changes

The Duo cover stayed in portrait on the iOS 27.1 simulator, even with
landscape enabled. On iOS 27.3 the unchanged Release application rotated
and moved between the two displays. The new simulator tests wait for the
actual window and controls. During a display change, the hinge angle can
already be correct while the window still occupies a small part of the
screen. See the [Duo test instructions](../apple/README.md#duo-simulator).

**Text beside controls.** With the Duo half open, a portrait window can
contain a wide reading pane above the hinge. Swift used that pane to
position the buttons. The browser used the orientation of the whole
window. The Source button covered the beginning of a heading. The
workbench in `c49999ab` calculates the usable pane after subtracting
the fold. In short, wide panes, Rendered and Source leave space for
the 48-point controls and their edge insets. Fullscreen releases this
space. The canvas still uses the whole pane.

**Exit position.** On the cover in landscape, hiding the native side bar
moved the center of the document button 68 points to the right. Swift
`cb4c2a65` keeps the original target in the same control area. If rotation,
the keyboard or a fold changes that area, the button uses the available
space. The existing checks for hardware obstructions still apply.

**Preview verification.** All 210 mobile browser cases and 104 checks
against the three supported older iPhone clients passed. The offline
upgrade used the previous preview's 504 cached files, accepted the update
and reopened the saved note with the server stopped. Both WebKit and
Chromium passed twice. Type checking, lint, the production build and
bundle budgets passed. The unit suite passed 2,001 tests with 13 skips.

**Simulator verification.** The isolated Swift build passed the reader,
draft and drawing journeys on iOS 27.3. It kept the complete Markdown
through folding, returning to the cover, saving and reopening. The
drawing menu stayed open and scrolled to its final row. Fit drawing
worked on the folded pane. The new draft check waits for the keyboard
to settle before tapping Hide. During automated text entry, XCTest
could report a hittable button while the keyboard was outside the window.

Document and drawing fullscreen passed in portrait and both landscape
directions on the Duo cover (iOS 27.3) and the 16 Pro Max (iOS 18.6).
Repeated swipes in Rendered and Source kept the bottom controls in place
without opening the keyboard. One Pro Max launch timed out with two
simulators running. A new simulator passed all three tests in isolation.
The iPad mini on 18.6 passed draft rotation, sidebar and canvas fullscreen.

**Signing.** The archive and its dSYM have the same arm64 UUID. Xcode
produced an App Store Connect IPA using Cloud Managed Apple Distribution,
even though the laptop listed no local distribution identity. The
[export](../apple/README.md#export-without-uploading) passed the application,
profile, entitlement, version, bridge and host checks before and after
updating only the mobile preview. All 32 changed paths checked against
the deployed preview matched the build. The IPA remains local. App Store
Connect processing and testing an upgrade from build 4 are still pending.

**Hosted Release simulator.** The new Swift Release build replaced an
earlier Swift build on the Duo simulator. The container path changed.
Before launching, WebKit still held the old preview's entry module.
Update ready appeared over the existing guest note. After accepting it
and relaunching, the new entry module was cached, the old one was gone
and the folded heading cleared the controls. Individual taps on the
software keys for `plan` left the toolbar in place. Tapping Hide keyboard
once dismissed the keyboard and preserved the text. This exercise used
the simulator executable and a local guest, without a TestFlight install
or a hosted account.

### Embedded drawings and accessibility escape

On iOS 18.6 the native dialog rules moved an embedded drawing halfway
down the window. On an iPhone 16 Pro Max simulator, Zoom in began at
y = 1199 in a 956-point window. The drawing viewer in `81075c9e` now
fills the window and lays out its content on the usable pane. The zoom
tools sit beside fullscreen when they fit and wrap above it when they
do not. Closing the tools leaves the fullscreen button in place.

Swift `be57ad17` handles accessibility escape on the editor's containing
view. A viewer menu, fullscreen and the viewer itself each consume one
escape. Closing the viewer returns to the document. Escaping a fullscreen
document or standalone canvas restores the controls. An unsaved document
still presents its save choices before leaving. An Escape key command is
scoped to the immersive layers and uses the same handler.

`testEscapeFromDraft`, `testEscapeFromFullscreen` and
`testEscapeFromEmbeddedDrawing` run with the simulator guest. They call
the accessibility action directly through a launch-gated test URL. On iOS
18.6, XCTest logged the synthetic keyboard press but the test window did
not receive a press event. The direct action checks do not establish
hardware Escape delivery or VoiceOver's two-finger scrub. Repeat both on
a device, including when the menu is open and when Source has unsaved
text.

All three direct action journeys and the tap-based viewer check passed
on iPhone 16 Pro Max and iPad mini simulators on 18.6. The iPhone also
passed the accessibility audit for Projects, Files, Rendered and Source,
the fullscreen rotation checks and the test that prevents the Back gesture
from dismissing an editor under an export dialog.

The candidate passed 210 mobile browser checks, 104 compatibility checks
from the clients in builds 1, 3 and 4, four desktop viewer checks and
four offline guest update checks. An earlier update test timed out on
reopening the note. Both engines passed twice on the rerun with the
same limit. After publishing only the mobile preview, the 28 changed
paths, including the service worker, matched the tested build.

Swift 0.3.0 (5) at `be57ad17` passed the archive, App Store export and
host checks. The IPA SHA-256 is
`da23b7c9e58ccf5919436ebdb74144759221a11eb3f7da88fbcb3b105be1934e`.
The export stayed local.

A separate Release simulator run kept a guest draft on the previous
preview and relaunched before the preview changed. The same installation
then received the new entry script without tapping Update ready. A second
launch found the exact Markdown in Source with Unsaved still displayed.
The drawing zoom, fullscreen, fit and return controls passed on the hosted
editor. A normal export dialog remained centered and kept Back from
navigating away beneath it. WebKit contained the new entry module and
no copy of the prior entry. This tested a guest cache update within one
Swift simulator installation.

### Comment drafts when posting is unavailable

The editor can keep a discussion readable while posting is unavailable.
Swift used to remove the whole composer when that happened, hiding any
unsent text. A nonempty draft now stays selectable. Posting and editing
wait for write access to return. An empty read-only discussion still has
no composer.

A separate failure prevented closing the sheet with a very long draft.
The editor accepts 100,000 Unicode scalars for posting and 200,000 for
draft transfer. A longer draft used to produce a misleading message that
the discussion had changed. Close and Show passage now omit that optional
field. More actions asks the author to shorten the text before handing it
to the full discussion. The counter shows how far over the limit it is.

The extra text and selection stay in memory in the same window for the
same account, project, file and comment request or thread. Copy or shorten
the text before leaving that context. A different selection creates a
different request. This is separate from the persistent document journal.

The [two new tests](../apple/UITests/Journeys.swift) reproduced both
failures on the iPad Pro 13-inch with iPadOS 27.3 before the fixes.
Seven journeys then passed on that simulator. They covered copying a
draft offline and sending after reconnect, closing and reopening a long
draft, retry without a duplicate, editing a refused post, rotation,
selection and two unfiltered accessibility audits. The fixture simulates
the change in write access. The [editor tests](../src/features/comments/mobileComments.test.ts)
also check the transfer boundary with an emoji and reopening without
overwriting a prior draft. Swift passed 25 tests in each configuration.
The comment and release suites passed all 100 tests.

Earlier iPad audits flagged potentially inaccessible text without naming
an element. Centering the synthetic page kept its text from being cut off
behind the sheet. The audits passed with the same app binary. An iPad
test now waits for the sheet to return to position after a simulated
hardware key briefly collapses the software keyboard.

A separate iPadOS 27.3 keyboard run accepted Command-A in a system text
field. Synthetic Escape left both the system alert and the fullscreen
editor open. The Source formatting test did not observe bold Markdown.
Verify keyboard dispatch, Escape and Source formatting with a physical
keyboard. The accessibility action test exercises a different path.

### Rendering a long comment on iPhone

The value test missed a display failure. On an iPhone 16 Pro Max running
iOS 18.6, the default UITextView displayed a caret with no letters in
a 200,000-character paragraph. The full text was present before and
after editing, closing and reopening. Waiting and scrolling did not make
the letters appear. The same field using TextKit 1 rendered the paragraph
in each state. [CommentField](../apple/App/CommentField.swift) selects
that engine at creation on systems before iOS 26. Later systems keep the
default. No renderer switch takes place during editing.

The [test](../apple/UITests/Journeys.swift) now checks the exact text
and looks for the repeated letters' contrast in a small grayscale image
of the input. The original build failed the visual check with only a
caret visible. The revised build passed on the iPhone 16 Pro Max and
iPad Pro 13-inch. Both displayed the full field with the caret after
appending another character to the restored draft.

All seven phone journeys passed across three runs of the revised build.
Some simulator launches timed out and the system keyboard was sometimes
offscreen. The first audit on a fresh phone identified an unnamed element
in SystemInputAssistantView, the system keyboard's suggestion row.
Both audits passed on another fresh simulator with no filters.
The minimum deployment target is 16.4. The oldest runtime tested here
was 18.6.

The local archive and App Store export from `6dfc32db` passed the host,
signing and build checks. The binary and debug symbols match. The IPA
SHA-256 is
`0b0792dd3a3155e7b79ab3eaf525428a5c9e932a9833a62a4b90d869dd379954`.
The mobile preview and the existing TestFlight distribution stayed
unchanged during this work.

### Clearing project search

On iPhone, type **G** in the library fixture, then delete it or tap
Cancel. The current Projects screen filters loaded titles locally. These
tests verify that the unfiltered rows return. The older implementation
sent a query to WebKit and could reapply an obsolete filtered page.
The historical runs below used that earlier fixture. For current evidence
of paging and out-of-order file search replies, see the
[local review](apple-review-73.md#search).

A long paste could also leave the previous rows visible. Projects and
folder search now keep the query editable and show a length notice
in place of those rows. Both use
the [same limit](../apple/WorkspaceKit/Sources/WorkspaceKit/SearchLimit.swift)
as the workbench. A globe emoji counts once. Swift and both command
handlers accepted 200 of them and rejected one extra character.

The [simulator tests](../apple/UITests/Journeys.swift) exercised the
native search controls against a delayed account fixture and the guest
file browser. All seven checks passed on the iPhone 16 Pro Max with
iOS 18.6 and the iPhone 18 Pro Max with iOS 27.3. All six iPad mini
checks passed on iPadOS 27.3, including project and file searches across
rotation. The first iPad run looked for the phone's Cancel button in
five tests. The corrected tests tap Clear text in the integrated toolbar.
After the last rotation XCTest waited 60 seconds for an animation
notification both before and after the tap. A simulator screenshot during
the second wait showed the complete list. Recheck the response time by
hand on iPad.

Strict Swift formatting and bridge decoding passed. All 26 package tests
passed in debug and release. TypeScript, lint on the edited tests and the
mobile parity inventory passed. The repository suite passed 2,004 tests.
All 13 optional D2 checks passed separately with the compiler enabled.
The mobile suite passed 64 tests.

The development-signed archive from `85b02cd4` passed the app identity,
host and signing checks. The debug symbols match the executable. Xcode
could not read its Apple account while the laptop was locked and had no
local distribution certificate. [Retry the export](../apple/README.md#export-without-uploading)
from `apple/build/archives/Elaborating-0.3.0-5-85b02cd4.xcarchive`.
The last verified IPA is `6dfc32db`. The preview and TestFlight stayed
unchanged.

### Returning from a filtered folder

In the earlier iPad mini run, opening a matching folder and going Back
showed only the match, with a magnifier where the query should have been.
The parent list was still filtered. The file browser now dismisses the
keyboard and leaves the active search on the parent. Back from either
a folder or a note shows the query and its reset control.

Resetting a search in a long folder lost every page after the first 64
files. Keeping the pages alone still moved the visible row. Activating
search added a subtitle before the user typed, and the table discarded
the original row heights. The file browser now uses the query to choose
the subtitles and saves the measured heights with the scroll position.
[Folder](../apple/App/Folder.swift) reuses a saved list only when its
inventory version is current. If the version changes, it reads fresh
names through the previous page. Renaming a matching folder and clearing
search kept the new name and removed the old one.

The [large simulator guest](../apple/README.md) adds 150 notes to a
fresh installation. The [test](../apple/UITests/Journeys.swift) opens
`note-100.mdx`, goes Back, filters the list, clears the filter and
opens the same file again. It checks that the title returns within
six points of its starting position both times.

On the iPad mini simulator, starting the reset earlier cleared the query
sooner but did not consistently shorten the time until the rows appeared.
The final code keeps UIKit's completed dismissal callback.

The final build passed seven iPad mini journeys on iPadOS 27.3,
including nested selections, and nine phone journeys each on iOS 18.6
and 27.3. None were skipped. XCTest waited a minute for animation
notifications four times during iPad rotation and reset, then once while
returning to portrait for the next test. The list was already visible
in both layouts during those waits. The separate timing runs passed
without the waits. Confirm responsiveness on a physical iPad with and
without a hardware keyboard.

Strict Swift formatting, the bridge sample, 26 WorkspaceKit tests per
configuration, 23 workbench and release tests, 64 mobile tests, the
parity inventory and TypeScript including the new fixture passed.
The development-signed archive from `66b01716` passed host, app identity,
signature and debug symbol checks. It excludes the guest fixture and
timing probe. The first export attempt could not access the Xcode account.

### Swift build 5 for internal testing

On December 26, the [local export](../apple/README.md#export-without-uploading)
from `Elaborating-0.3.0-5-66b01716.xcarchive` passed the archive, IPA and
hosted workbench checks. The executable and dSYM identifiers matched.
Xcode uploaded that same archive with symbols, automatic build numbering
disabled and TestFlight internal testing only enabled. Apple accepted
the upload and began processing.

On December 27, App Store Connect showed **Testing** for build 5 in
**Personal devices**, the existing internal group with one tester.
The saved What to Test notes ask testers to update over build 4 without
deleting the app. This confirms distribution. The in-place upgrade and
real account checks below still need results from a device.

The mobile preview stayed on `81075c9e`. The later compact browser and
[Android Back changes](mobile-parity.md#cross-platform-return-and-editing-behaviour)
at `ef3e5db9` are local.

The [compatibility suite](../mobile/supported-iphone-builds.json) now
includes the exact revision of build 5. Its editor bridge matched the
signed archive and local App Store export byte for byte. All 74 WebKit
checks from that revision passed against the local candidate editor.
Of those, 26 use the Swift app's bridge with a simulated receiver. The
remaining checks exercise other mobile paths in the same source tree.
The earlier builds passed 41 checks each for builds 4 and 3 and 22 for
build 1.

### Universal Links on the installed simulator app

On December 26 the [system link test](../apple/README.md#verify-universal-links)
passed on iPhone 16 Pro Max with iOS 18.6, iPhone 18 Pro Max with iOS 27.3
and iPad mini with iPadOS 27.3. Each ran a Release simulator build from
the same native sources as build 5. Its application identifier and Associated
Domains matched the signed archive. The test asks the system to open each
HTTPS URL and checks the app that actually came to the foreground.

1. Launch into Sign in with the app stopped. Check that the passkey option
   is visible and there is no previous error.
2. Background the app and reopen the same path with a simulated refusal
   in the fragment. Check the retry message.
3. Open a project link and check both the filename and rendered heading.
4. Follow a simulated expired reset link. Check the explanation and the
   option to send a new link.
5. Stop the app and reopen the simulated refusal. Check the retry message
   on a cold launch.

The first attempts on both phones opened Safari while the system was
fetching the site association. On iOS 18.6 the test caught the browser
fallback. The same installation then passed without any app or site changes.
The release verifier checked the archive, IPA, hosted workbench and
association files at the origins and Apple's CDN. A timeout now identifies
which URL failed. The eight offline verifier tests run in the Apple CI job.

On the iPhone 18 Pro Max simulator, `testUniversalLinkDuringEdit` also
interrupted an unsaved Source edit with a simulated sign-in refusal. After
process termination a cold HTTPS link reopened the named note with the
exact Markdown, Unsaved status and Save enabled. After Save and another
termination, opening the note from its project showed the rendered link
with no pending Save. An earlier attempt reached Safari during association
setup. Repeating that callback and reopening the note after termination
also preserved the draft. The test starts with a project link because
iOS can restore an open document when the app launches.

This checks routing and error recovery. Account verification still needs
a fresh email and an existing passkey on a real installation. The simulator
timing does not establish why a previous TestFlight email opened in Safari.

### Remaining release checks

The Air QA app has its own identifier and no Associated Domains entitlement.
It can show the form. It cannot verify passkeys, OAuth callbacks or an
email link returning to the signed app. The next run needs the real app
identity and a test account.

1. On a disposable TestFlight build 4 installation, save a guest note
   and open two files in a signed-in test project. Go offline, edit each
   file and wait for **Waiting to sync**. Close the app. On another device,
   edit the second file only. Keep a separate copy of the expected text.
2. Reconnect the phone for **TestFlight → elaborat.ing → Update**. Keep
   elaborat.ing closed and disconnect again before opening build 5.
   Check both local edits offline. If the editor cannot open, record that
   separately from missing text. Never delete the app to retry this check.
3. Reconnect and verify the first file gains one revision. Compare both
   versions of the second file and keep both. Verify the saved guest note
   separately. Revoke access while the app is backgrounded and check on return.
   If automatic updates already installed build 5, use another build 4
   installation for this test. A fresh install cannot verify the upgrade.
4. With the account owner, test an existing passkey, a freshly requested
   email link and OAuth. Check cold launch, return to the running app,
   cancellation and sign-out. Never include authentication links in evidence.
5. Finish the hands-on items in the transition table, including dictation,
   marked text, resizing with a hardware keyboard, assistive technologies,
   external share extensions and a real commenter account. Repeat the fold
   and rotation tests on a physical Duo.
