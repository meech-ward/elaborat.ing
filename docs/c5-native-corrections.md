# C5 native interaction corrections

**Updated December 26, 2026.** Swift 0.3.0 (5) has been
[uploaded for internal testing](apple-delivery.md#swift-build-5-for-internal-testing).
Keep TestFlight 0.2.0 (4) as the baseline for the in-place upgrade.

## Swift replacement, December 21

The [Apple acceptance record](apple-delivery.md) supersedes the installed
iOS results below for the Swift candidate. It identifies the local guest,
simulator and real account checks separately. The cause analysis below
describes the earlier React Native builds that prompted this replacement.

## Review since the pause

The original navigation model restored desktop tabs on entry and had no
project list between Projects and a document. The first correction added a
list, but the list depended on a second WebView message while UIKit was
moving that WebView offscreen. On the Pro Max simulator a title could appear
without the filenames. A search would subsequently retrieve the names.
Retrying on transition completion was not reliable.

The deciding failure involved returning to a filtered project by swipe.
Tracing showed the workbench reading the correct filter, then the shell
receiving the route without the subsequent file status. In the installed
React Native WebView, changing either injected user script reinstalls the
native message handler. Those strings included changing bar geometry.
The iOS shell now keeps the startup scripts stable and sends layout and
accessibility changes through the existing WebView after load. Three
subsequent swipe runs recovered the filter and its tappable result.

The shared editor is worth retaining. A second editor or a second storage
layer would duplicate draft recovery, collaboration and undo. UIKit owns
the navigation stack, native menus, search, fixed controls and transitions.
The web workbench owns the file inventory, edits and persistence. The shell
coordinates these through validated route and file identifiers. This division
also makes it possible to test failure paths at the boundary.

- N01, N10, N11. The installed UIKit menu, inline search, category filter
  and cancellation of the project creation prompt passed with a synthetic
  account. The test now locates each accessible project button as a unit.
  Returning from Manage projects reopens the library at the existing route.
- N02, N06. The native browser now requests the first page in the same
  exchange as its project scope. The route invalidates stale names, pending
  replies and actions. UIKit applies navigation props together and retains
  only the current folder chain. Writable projects expose native creation
  actions for notes, drawings, diagrams and folders. The workbench retains
  name validation, permissions, persistence, tab identity and undo.
  Connection failure recovery is rendered above the navigation stack.
- N03, N04, N05, N08, N09. The native bar reports resting height separately
  from scroll position. Short landscape windows get clearance for the soft
  edge. Fullscreen retains camera clearance even in wide layouts. Inline
  editable spans no longer force focus on touch down. The improved installed
  test compares document pixels and checks for a stationary Insert button
  when present, fixed mode and fullscreen controls, native bar transitions
  and no keyboard during repeated drags. It passed in Source and Rendered.
- N07. Explicit Fit uses the drawing engine's zoom range. Opening still
  prioritizes readable labels. The earlier shared calculation limited both
  actions to at least 60% and could crop the right edge on a phone.
- N12. Compilation and passing browser tests alone cannot close installed
  iOS or Android work. Check the results and open items below before shipping.

## Verification on the revised candidate

These checks use a Release app on a disposable iPhone 16 Pro Max simulator
with a local HTTPS workbench, guest files and a synthetic account. Results
are from focused runs during the review. The older failures below are kept
as history.

- **Project navigation.** The installed app opened the project list, entered
  a project and opened a note. Back and completed edge swipes returned to
  the project. A cancelled swipe kept the document. Switching Source and
  Rendered added no destinations. A full edge swipe with unsaved text left
  the draft open. Saving allowed the next swipe to return to the list.
  The native Projects menu, category filter, inline search, search
  cancellation and New project cancellation passed. After search closed,
  the filtered Projects row initially began at 62 points while the bar
  ended at 116. The controller now reports safe-area changes and updates
  its layout after dismissal. The account list uses that inset only once.
  Installed checks confirmed the first row clears the bar both before
  search and after filtering.
- **Real editing.** A test created an empty folder, added its first note,
  typed with the keyboard, saved, went Back, reopened the note, read the
  saved line in Rendered and returned through the folder to the project.
  The previous background-only button was missing from the accessibility
  tree. The action now lives in the table itself. New folder messages no
  longer leak onto the next document. The list restores its position as a
  distance from row one after UIKit applies its insets. The native test
  checks that the empty folder action is visible below the navigation bar
  and tappable. Merely finding it in the accessibility tree missed this.
- **Geometry and focus.** Portrait and both landscapes passed the
  same-position exit checks for documents and drawings. Later scroll checks
  verified actual movement, bar collapse and return, fixed controls and
  no keyboard on repeated drags. The iOS update notice has clearance above
  the fullscreen button. The native header passed luminance checks for Dark,
  Light and System before and after relaunch. A still screenshot cannot
  prove motion quality. In landscape Insert now sits above the view switch
  in the left gutter. Both orientations passed the position and hit tests.
  Portrait keeps Insert centered near the bottom edge.
- **Window changes.** On WebKit, switching from a drawing to a document
  could temporarily remove the editor actions while the URL caught up.
  The workbench now distinguishes the outbound selection from an incoming
  link and keeps the wide panels inset while only the canvas fills the
  window. The simulated fold test passed seven consecutive WebKit runs,
  followed by all 28 mobile browser checks on WebKit and Chromium.
- **Checks.** Root tests passed with 1,976 passes and 13 skips, including
  the previously timed-out third-party notices check. The mobile suite
  passed 57 tests and 497 assertions. Navigation and touch coverage in
  Chromium and Firefox had nine passes and three skips. Root and mobile
  TypeScript and lint passed. No test timeout
  was increased to get those results.

### Remaining release checks

Confirm physical Pro Max behavior, dark and light material, motion and
transparency preferences, VoiceOver and larger text. Verify iPad, smaller
phones, foldable hardware and installed Android. Simulated dimensions and
Android Chromium do not establish native compatibility. Check global search
return behavior, paginated list restoration, deleted or offline projects,
explicit departure during failed saves, in-place updates and both build 4
authentication flows. The shared editor, drawing tools and block picker
still run in WebKit. No new distribution has been made.

### Evidence from this review

The local logs in `mobile/build/` include `c5-reviewed-root-tests.log`,
`c5-final-browser.log`, `c5-final-touch.log`, `c5-duo-fixed.log`,
`c5-final-mobile-*.log`, `c5-final-types.log` and `c5-final-lint.log`.
The focused simulator logs use the prefix `c5-recheck-`. The most useful
comparisons are the stalled folder in 08 and its successful return in 14,
the stalled filtered list in 10–12 and its successful returns in 13–14,
the appearance and swipe checks in 15, and the Projects overlap in 16
resolved in 17. Run 17 also verified both landscape gutters and the
search return. Only disposable test content was used. The temporary
HTTPS server and simulator are stopped. The early acceptance build was
moved into the ignored mobile build directory so lint skips generated JS.

## Historical checkpoint at the first pause

Work is isolated in branch `codex/c5-native-design`. The previous committed
release is `323a657`, the authentication correction in TestFlight 0.2.0 (4).
The UI corrections described here are a separate, unfinished local candidate.
They have not been deployed to the preview Worker or uploaded to TestFlight.

### Original 12 reports and their status at the pause

“Code written” means implementation exists and still needs installed acceptance.
It does not mean the issue is fixed. Confirmed causes below come from the code;
suspected causes still need reproduction and measurement.

| ID | Owner's issue | Why it appeared | Work completed locally | Still required |
| --- | --- | --- | --- | --- |
| N01 | Projects ellipsis opens a non-native, janky popup. | **Confirmed:** the UIKit bar delegated its action to a custom React Native overlay instead of presenting `UIMenu`. This was our component choice, not an Expo limitation. | `WorkspaceLibraryControls.swift` provides UIKit menus and native text-entry alerts. | Verify actual presentation, cancellation, accessibility and action results on the installed app. |
| N02 | A project opens a page immediately, and Back skips the project contents. | **Confirmed:** the native stack had only library and workbench destinations; desktop-style restored-tab activation also applied when entering a project. There was no distinct native project/files destination. | Added native project/folder table controllers and a Projects → project/folders → document stack. Disabled automatic restored-file activation for capable shells. Source/Rendered remain local state. | Validate root and nested folders, cancelled/completed swipes, dirty guards, direct links, retained list positions and missing-project recovery. Review global-search return behavior too; the former WebKit return path has changed. |
| N03 | Document headings get trapped beneath the bar or Dynamic Island, particularly in fullscreen. | **Confirmed:** fullscreen removed the useful top inset and the preview could fall back to only 4px. Normal resting clearance was too tight. **Unconfirmed:** the exact contribution of bar-state timing to the reported post-scroll sticking. | Added resting top clearance and hardware-occlusion clearance for compact fullscreen documents. Preserved the ability to scroll beneath chrome. | Measure the first heading at rest, after scrolling and after entering/exiting fullscreen. Cover Source/Rendered, both landscapes, iPad and Duo; expanded fullscreen geometry needs particular review. |
| N04 | Frosted bar has a hard rectangular edge and hides without native animation. | **Confirmed:** a CSS frosted edge overlapped UIKit material; native bar visibility was changed without animation. | Removed duplicate web frosting for native chrome. Registered the content scroll view with UIKit, requested its soft edge on supported iOS, and animated native hide/reveal while respecting Reduce Motion. | Inspect actual light/dark material and motion, Reduce Transparency/Motion, and content continuity during repeated scroll reversals. |
| N05 | Plus and other bottom controls sometimes scroll with the document. | **Confirmed:** device controls were distributed among DOM/content containers instead of one native viewport overlay. **Suspected:** outer WebKit panning and visual-viewport changes contributed to the intermittent movement. | Added UIKit edge controls as siblings of the WebView. Locked the installed workbench's outer viewport while retaining editor scrolling. Native Insert dispatches to the existing block picker. | Verify long documents, keyboard open/close, rotation and repeated drags. Check that Insert still targets the intended editor position. |
| N06 | Too many custom components; concern about spaghetti code and missing programming standards. | **Confirmed:** native/navigation ownership was incomplete, and mobile had strict TypeScript but lacked Expo's lint configuration and typed async lint. UIKit gesture delegates were also being replaced, while WebKit could own another back gesture. | Audited boundaries; split native library controls, project table and edge controls into separate files. Added a names-only project browser adapter using existing data rules. Restored UIKit gesture delegates, disabled competing WebKit back gestures on iOS, added Expo lint plus typed async rules and a mobile CI lint step. | Review the final diff and installed behavior, especially scope invalidation, retained folder/search state, recovery and modal ownership. Passing lint alone is not proof of sound architecture. Shared rich editing, drawing tools and the HTML block picker remain web content and must not be called UIKit controls. |
| N07 | Canvas bottom tools sit unnecessarily high on Pro Max. | **Confirmed:** touch toolbar placement included an extra fixed 60px elevation regardless of available device space. | Removed that elevation; reserved horizontal room beside edge controls and put Fit in More tools on editable touch canvases. Canvas Back/actions/Save now have native floating controls too. | Check normal/fullscreen canvas in portrait, both landscapes and smaller/wider devices. Confirm tools do not overlap or become inaccessible, and that only Exit remains in fullscreen. |
| N08 | Scrolling unexpectedly selects text or opens the keyboard. | **Not yet established:** competing UIKit/WebKit gesture handling is a plausible contributor, but the editor's touch behavior also needs direct reproduction. It would be incorrect to claim every keyboard incident has the same cause. | Removed gesture ownership overlap and added repeated vertical-drag acceptance checks for rendered and source text. No speculative editor-specific touch suppression was added. | Reproduce and verify real scroll movement without caret/keyboard changes, then verify deliberate taps still edit. The installed test has not reached these assertions yet. |
| N09 | Landscape bottom controls stay within document margins, overlay text and sometimes move. | **Confirmed:** these controls shared web/content geometry rather than an independent device-edge layout. Their intermittent motion overlaps N05's unresolved scroll diagnosis. | Native controls use the window's width and safe areas, independent of the reading column. | Verify both Pro Max landscapes, keyboard transitions, same-position fullscreen exit and wider/folded layouts. |
| N10 | Projects screen incorrectly says Home. | **Confirmed:** the native root controller had a hard-coded Home title. We failed to align it with the actual destination. | Renamed the native destination to Projects and removed the duplicated content heading. | Confirm the final installed screen and accessibility labels. The synthetic fixture reached a Projects navigation bar, but its rows did not appear, so this is not full-screen acceptance. |
| N11 | Permanent search and category pills waste space; search opens a new navigation screen. | **Confirmed:** the root combined a persistent text field and category chips with a separate navigation-based search action. | Replaced the permanent controls with native in-place `UISearchController` and a category `UIMenu`. iOS 26+ uses the integrated magnifier; older iOS has a native search action. Added a synthetic account-library fixture. | Validate expansion/cancellation, typing, filtering, list position, pagination and account changes without pushing a controller. The fixture currently fails before showing its rows. Distinguish project-name filtering from the separate app-wide document search. |
| N12 | Be intentional and native throughout. | **Confirmed cross-cutting gap:** mockup guidance did not become sufficiently explicit native ownership and installed acceptance requirements. Shared web controls were retained in places where UIKit should own the interaction. | Recorded ownership in `docs/architecture.md`, added regression journeys and made these failures explicit release gates. | Finish the native acceptance work, inspect screenshots/motion and obtain Pro Max feedback before marking the batch complete. Preserve compatible fallbacks for older shells and Android. |

### Delivery status at the pause

- TestFlight **0.2.0 (4)** is available to the existing internal testing group.
  It contains the passkey-domain and magic-link correction, not this UI batch.
  The owner replied **“Haven’t tested yet”** on December 11. Both authentication
  journeys remain awaiting physical-device confirmation.
- The local UI candidate compiles as a Release iOS simulator app. The matching
  browser-test web build also succeeds. This is compilation evidence only.
- The architecture/component audit and the issue-by-issue implementation record
  are saved. Native acceptance remains open.

## Historical verification at the first pause

| Check | Observed result | Limit |
| --- | --- | --- |
| iOS simulator Release compilation | Passed after the final canvas controls and search-state guards. | Does not prove installed behavior. |
| Matching local HTTPS web candidate | Production-format browser-test build passed. | Dummy backend for disposable guest/fixture testing; not a release upload. |
| Root and mobile TypeScript / lint | Passed at the earlier correction checkpoint. | Repeat after the final canvas props and later cleanup. |
| Targeted root protocol/project tests | 63 passed. | Earlier checkpoint. |
| Mobile unit tests | 53 passed, 480 assertions. | Earlier checkpoint; repeat after final integration. |
| Root unit suite | 1,972 passed, 13 skipped, 1 failed. | Third-party-notices test timed out at 60 seconds while building the app. Its isolated retry also timed out. Do not relax or waive the check without diagnosis. |
| First Pro Max installed run | Did not reach acceptance. | Local certificate trust was missing, then the initial web build lacked test backend configuration. Both setup mistakes were corrected. Its result bundle did not finalize; the hung test process was stopped. |
| Second Pro Max installed run | Failed before the requested interactions. | Native frame appeared, but document File actions and synthetic library rows did not appear. The fourth test was stopped at the owner's pause request. This remains a release blocker. |
| Browser diagnostic | Ordinary guest workbench loaded in headless Chromium. | A separate native-bridge probe ran before `documentElement` existed and failed in the probe itself; it cannot diagnose the installed blank-content problem. |
| Whitespace diff check | Passed. | Not an implementation review. |

The missing file list and synthetic account rows in this checkpoint were
investigated in the review above. Compilation alone is insufficient for release.

## Original verification order

1. Reproduce the blank/missing installed content using the frozen candidate.
   Verify the loaded web asset, native child attachment/layout, bridge readiness,
   route state and fixture delivery. Correct the failure before broad testing.
2. Verify Projects menus/search/categories and project/folder/document hierarchy,
   including dirty guards, query/list restoration and global-search returns.
3. Verify document scrolling, intentional editing, top clearance, native material
   and animation, stationary controls and both Pro Max landscapes.
4. Verify canvas tool placement and fullscreen, then smaller iPhone, iPad and Duo
   layouts. Check Android/shared-web and older-shell compatibility.
5. Re-run final lint/types/unit and relevant browser/native checks; resolve the
   notices timeout. Inspect screenshots and transitions. Update the canonical
   implementation checklist with actual evidence, without closing physical gates.
6. Commit the completed candidate, deploy only the dedicated mobile preview,
   and upload the next internal TestFlight build when its gates pass. Preserve
   build 4's auth/domain configuration. Do not change production web traffic.

## Evidence from the first pause

Local logs under `mobile/build/` (ignored, not published):

- `c5-corrections-native-01.log`, `c5-corrections-native-02.log`
- `c5-corrections-root-unit.log`, `c5-corrections-notices-recheck.log`
- `c5-corrections-root-types.log`, `c5-corrections-root-lint.log`
- `c5-corrections-mobile-types.log`, `c5-corrections-mobile-lint.log`,
  `c5-corrections-mobile-unit.log`, `c5-corrections-root-targeted.log`
- `c5-corrections-acceptance-build.log`

Simulator build: `/tmp/c5-ios-local-derived/Build/Products/Release-iphonesimulator/elaborating.app`.
Native build log: `/tmp/c5-native-corrections-build.log`.
The disposable Pro Max simulator is `3AE30005-F36F-4227-AEF0-7DC5AD9EDC7C`.
Its app data is preserved. Temporary build/configuration scripts restored the
generated production Info.plist after compilation. Test processes and the local
HTTPS server were stopped for the pause. No UI deployment or upload occurred.

The canonical visualization handoff also records this pause and links here.
It retains the build 4 delivery receipt separately from this unfinished work.
