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
- [ ] Run compatibility, formatting, build, regression and release checks.
  Record any remaining hardware or account-dependent verification separately.

## Transition handoff

Use the C5 transition identifiers when comparing the candidate with the
storyboard. The later Projects and fullscreen corrections take precedence.

| Journey | Owner and return behavior | Evidence still needed |
| --- | --- | --- |
| T1, project navigation | UIKit pushes project, folder and document destinations. A cancelled pop keeps the editor. A completed pop restores the opening list. | Reordered list, sidebar selection and return from page two |
| T2 and T2S, typing and Source | A tap in the content starts editing. The same controller changes editor mode. Scrolling keeps the keyboard closed and the bottom controls stationary. | Physical dictation and marked text |
| T3, comments | A SwiftUI form in a native sheet retains a draft by discussion. Reuse an interrupted post's ID and content on retry. | Real account delivery |
| T4, formatting | The editor owns text selection, formatting commands and undo. The host owns keyboard clearance. | Installed selection and undo with the keyboard open |
| T5, handoff | Share a copy invokes the current document exporter, then the system share sheet. Share link uses a sanitized workspace URL for supported files. Cancelling leaves the editor open. | Filename, contents, import and physical sharing |
| T6, T6D and T6E, drawings and diagrams | Standalone files use the document stack. The shared drawing engine owns tools, pan, zoom and Fit. An expanded embedded diagram returns to its parent note. | Fit and embedded expansion |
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
and dismissed its popover without choosing a recipient. A cold search test
ran before the sample project existed. The large-folder test tapped Search
in the primary column in place of Back in the detail column. The revised
test scopes Back to the detail navigation bar. Verify both again, along
with a sidebar file switch. A timed-out launch provides no UX evidence.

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
  The real system file provider still needs an import test.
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

### Remaining release checks

Check a correctly signed candidate against the matching web deployment
before a distribution decision. The QA app cannot establish account
authentication, passkey or universal link acceptance. Signed-in sync,
revoked access, conflicts, callbacks and a real in-place TestFlight
upgrade still require a separate acceptance run.
