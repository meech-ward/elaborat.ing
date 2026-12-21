# Native Apple application

The Swift iPhone and iPad target replaces the React Native host in stages.
It shares the web editors, account, permissions, document history and sync.
The existing mobile client remains available for Android, older iOS builds
and upgrade comparisons. Swift Lab is an isolated guest experiment.

## Acceptance record

Record actual results alongside these steps. A build or a passing unit test
alone cannot establish installed behavior.

- [x] Restore pending edits from both generations of the old native Source journal.
- [ ] Upgrade in place with the same bundle, workspace origin, website data store
  and app-bound configuration. Check a guest note, unsynced work, offline
  restart, conflict handling, recovery and a single successful sync.
- [ ] Give each window a native navigation history. Check folder anchors across
  pagination, global search, external links, reordered lists and interactive Back.
- [ ] Verify project selection, creation, categories, filtering and account changes.
- [ ] Exercise sign-in, passkeys, magic links, OAuth and sign-out.
- [ ] Verify reading, editing, comments, sharing, files, export and failure recovery.
- [ ] Verify the drawing and diagram tools, focus, safe areas and keyboard behavior.
- [ ] Exercise phone, landscape and tablet sizes, resizing, dark appearance,
  accessibility preferences and native platform integrations.
- [x] Run compatibility, formatting, build, regression and release checks.
  Record any remaining hardware or account-dependent verification separately.

## Transition handoff

Use the C5 transition identifiers when comparing the candidate with the
storyboard. The later Projects and fullscreen corrections take precedence.

| Journey | Owner and return behavior | Evidence still needed |
| --- | --- | --- |
| T1, project navigation | UIKit pushes project, folder and document destinations. A cancelled pop keeps the editor. A completed pop restores the opening list. | Reordered list during a live update |
| T2 and T2S, typing and Source | A tap in the content starts editing. The same controller changes editor mode. Scrolling keeps the keyboard closed and the bottom controls stationary. | Physical dictation and marked text |
| T3, comments | A SwiftUI form in a native sheet retains a draft by discussion. Reuse an interrupted post's ID and content on retry. | Real account delivery |
| T4, formatting | The editor owns text selection, formatting commands and undo. The host owns keyboard clearance. | Installed selection and undo with the keyboard open |
| T5, handoff | Share a copy invokes the current document exporter, then the system share sheet. Share link uses a sanitized workspace URL for supported files. Cancelling leaves the editor open. | Export filename and contents at a real share destination |
| T6, T6D and T6E, drawings and diagrams | Standalone files use the document stack. The shared drawing engine owns tools, pan, zoom and Fit. An expanded embedded diagram returns to its parent note. | Multi-touch and Pencil operation on physical iPad |
| T7 and T7R, fullscreen | UIKit requests hidden system bars and deferred bottom gestures. Only exit remains at the entry location. Ordinary document scrolling only collapses the upper bar. | Repeated rotations with a live keyboard |
| T8, search | The magnifier filters the current list. Search all files is a separate action. Switching Source never adds a Back step. | Search after account changes and revocation |
| T9, resizing | The iPad split view keeps its editor in the secondary column. The file sidebar yields space to the editor on narrow windows, canvases and in fullscreen. | Resize and rotate during an edit |
| T10, read-only | The workbench supplies account permissions and the available commands. | Real viewer, commenter and revoked access |
| T11, failed saves | Dirty text blocks interactive departure. Save and close waits for a clean document. The web store owns queued saves, conflicts and retry. | Signed-in conflict resolution, interrupted sync and recovery |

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

### Still required

The guest upgrade checked a saved local edit. Account sync and a real
interrupted native journal write during upgrade remain open. The local
recovery test used synthetic receipts in a disposable guest container.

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

### Remaining release checks

The Air QA app has its own identifier and no Associated Domains entitlement.
It can show the form. It cannot verify passkeys, OAuth callbacks or an
email link returning to the signed app. The next run needs the real app
identity and a test account.

1. Use a disposable build 4 installation with a saved guest note and a
   signed-in project. Make a local edit offline, then upgrade in place
   without deleting the app. Confirm the exact local text before reconnecting.
2. Reconnect and confirm exactly one successful sync. Repeat with a remote
   change and verify both revisions survive conflict resolution. Revoke
   access while the app is backgrounded and check on return.
3. With the account owner, test an existing passkey, a freshly requested
   email link and OAuth. Check cold launch, return to the running app,
   cancellation and sign-out. Never include authentication links in evidence.
4. Finish the hands-on items in the transition table, including dictation,
   keyboard selection, tablet resizing, sharing to a file destination and
   a real commenter account. Verify distribution signing separately before
   treating this candidate as a TestFlight build.
