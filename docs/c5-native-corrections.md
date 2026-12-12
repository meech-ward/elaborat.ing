# C5 native interaction corrections: paused handoff

**Paused at the owner's request on December 11, 2026.** Do not resume
implementation, tests or distribution until asked. This record covers all
12 bullets in the owner's Pro Max feedback. None of the UI issues below is
closed by physical-device acceptance or by the current native test run.

Work is isolated in branch `codex/c5-native-design`. The previous committed
release is `323a657`, the authentication correction in TestFlight 0.2.0 (4).
The UI corrections described here are a separate, unfinished local candidate.
They have not been deployed to the preview Worker or uploaded to TestFlight.

## Every reported issue, cause and current state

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

## What is actually complete

- TestFlight **0.2.0 (4)** is available to the existing internal testing group.
  It contains the passkey-domain and magic-link correction, not this UI batch.
  The owner replied **“Haven’t tested yet”** on December 11. Both authentication
  journeys remain awaiting physical-device confirmation.
- The local UI candidate compiles as a Release iOS simulator app. The matching
  browser-test web build also succeeds. This is compilation evidence only.
- The architecture/component audit and the issue-by-issue implementation record
  are saved. Native acceptance remains open.

## Verification at pause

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

**The unfinished candidate must not be distributed.** First determine why its
installed content/bridge is not reaching the native controls. The newer failure
has not yet been traced to a cause. Do not treat successful compilation or the
previous C5 release's passing tests as acceptance of these changes.

## Resume order, only when asked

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

## Evidence and cleanup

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
