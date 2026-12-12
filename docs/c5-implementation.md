# C5 implementation and acceptance

Implementation authorized on 2026-12-10. This record tracks the production
changes against the approved mobile storyboard and its P01 through P20
requirements. Mockup checks are not production acceptance.

Local implementation and the current simulator/browser checks are complete.
B07 retains the device and runtime release gates listed below. The isolated
checkout is `codex/c5-native-design`, based on `944e5ce`. Changes are saved
locally and remain uncommitted. A separate web preview and a signed development
update are now installed for owner testing on an iPhone 14 Pro. Production
traffic is unchanged, and no store build has been uploaded.

| Stage | Scope | Status |
| --- | --- | --- |
| B01 | Audit and draft safety | Baseline: 1,950 unit tests pass, 13 skip. 10 mobile browser baseline journeys pass in Chromium/WebKit. |
| B02 | Navigation, icons, window geometry, accessibility | Shared geometry and native bar controls implemented; native window/gesture acceptance in progress. |
| B03 | Direct document editing, source, scrolling and fullscreen | Implemented. Direct editing, selection formatting, shared undo and fullscreen browser journeys pass on both engines. |
| B04 | Save status and recovery | Local failure retry passes in both engines. Conflicts retain saved alternatives and drafts atomically; failure and retry unit checks pass. |
| B05 | Canvas and generated diagrams | Exit-only Focus, stable exit, retained zoom/tool, generated-diagram controls and embedded viewer implemented. Browser and native orientation checks, including Duo, pass. |
| B06 | Comments, links and file flows | Native/web comment drafts retained with stable retry IDs. Explicit link actions and return navigation implemented. Shared regressions and native synthetic reply/dismiss/retry checks pass. |
| B07 | Acceptance and compatible release preparation | Signed iPhone 14 Pro update installed and exercised. The owner reports back swipe works; the automated Search swipe discrepancy remains recorded. Native header appearance is corrected and simulator-verified; the next phone update remains to be installed. Other device/runtime gates remain open. |
| B08 | Optional system activities | No activity use case selected; outside core delivery |

## Gap audit

| Requirements | Existing foundation | Required delta |
| --- | --- | --- |
| P01, P02 | Retained workbench, UIKit stack and native comment sheet | Keep local view switches out of navigation history; integrate immersive presentation and cancelled return gestures. |
| P03, P04 | Compact header and partial fullscreen | Content underneath translucent chrome; top-only scroll collapse; exit-only fullscreen; restore editing and reading position. |
| P05, P06, P07 | Real Excalidraw/D2, source and viewport sessions | Full-bleed native canvas, corner clearance, same-position exit, hide every other control in Focus. |
| P08, P09, P10 | ProseMirror, touch CodeMirror, common source buffer/history | Remove touch Edit gate and focused-block boxes; compact selection-based formatting. |
| P11, P12 | Checked links, source anchors, reattachment, comment drafts | Explicit link actions and retained native reply keyboard/dismissal behavior. |
| P13, P14 | Durable drafts/outbox, revision-checked saves, conflicts, role checks | Audit visible status and Save/Done distinctions; exercise failures without losing alternatives. |
| P15, P16, P17, P18 | Shared responsive layout, per-window UIKit insets | Icon targets, asymmetric and vertical bar geometry, reserved regions, resize continuity and native accessibility checks. |
| P19 | No system activity feature | Optional only after selecting a suitable ongoing operation. |
| P20 | Lazy engines and supported-shell capabilities | Preserve ownership and fallbacks; record exact native and browser evidence. |

## Verification record

- Baseline: Bun 1.4.2, 1,950 passed, 13 skipped, zero failed.
- Toolchain: Xcode 27.1 (27A9275), with iOS 18.6, 27.0 and 27.1 Duo simulator checks.
- Physical iPhone 14 Pro evidence is recorded below. VoiceOver/TalkBack,
  IME/dictation, physical folding and distribution-upgrade acceptance remain
  separate from the automated device and responsive browser checks.
- No production deployment, store upload or database change is part of this record.

## Current evidence

- Root units: 1,970 passed, 13 skipped, zero failures, 33,934 assertions across
  236 files. Mobile units: 49 passed, zero failures, 466 assertions across 15 files.
- Root/mobile type checks and root ESLint pass. Further changes receive their
  relevant checks before closing acceptance.
- The December 11 refresh passes production web and visualization builds,
  root/mobile types, ESLint, every bundle budget, diff whitespace and native
  test-script syntax checks. The current iOS Simulator Release build, unsigned
  iPhoneOS archive and Android arm64 Release APK pass. Production origins and
  absence of QA certificate/domain overrides were verified in the artifacts.
  The QA server and simulators are stopped; source changes and evidence remain
  saved locally. See the accessibility evidence below for the latest journeys.
- Full desktop run: 1,636 passed, 25 failed, 5 skipped. Of those failures,
  23 passed on the first corrected-build rerun; the remaining two passed in
  the subsequent 30-test editing/position suite. Exact saved-text assertions
  remain in place. Rapid repeated clicks in the typing journey now position
  a DOM caret explicitly, avoiding accidental triple-click block selection.
- Full mobile browser run: 132 passed on WebKit and Chromium, including shared
  mobile-parity journeys. The oldest supported iPhone shell passed all 22
  compatibility journeys against the candidate workbench. Its shipped bridge
  and controllers remain unchanged; DOM interactions reflect direct editing.
- Later source/canvas corrections passed 30 desktop position/continuity checks
  and 36 mobile document/canvas/source/chrome checks. The final mobile document, canvas, source and chrome regression passed
  28 checks; desktop navigation/reading-position regressions passed 22. Eight
  further library/Search checks verify retained Home filters and inactive
  commands, Search queries and result scroll positions. The oldest supported
  shell passed all 22 checks again against this latest shared workbench.
- iPhone 16 Pro Max, iOS 27.0: native document/canvas orientation and exit-only
  Focus checked. The source toolbar was captured above the actual keyboard. UIKit Home return,
  cancellation, dirty-draft blocking and local Source/Rendered switches pass.
  The iOS 27.0 WebKit return to Search remains an acceptance gap; explicit
  Back works. The edge-swipe failure also reproduces with a minimal HTML
  history fixture in a bare RN WebView and an unwrapped Apple WKWebView.
  This isolation does not establish a physical-device failure or a confirmed
  Apple defect; no speculative WebKit workaround is included.
- iOS 27.1 Duo: the current native XCTest run passes Home return/cancellation,
  dirty-draft protection and local view switching, plus document and canvas
  exit-only Focus in portrait and both landscape directions. The fourth
  journey fails on the completed internal Search edge swipe; explicit Back
  restores the full query. Exact rapid Search typing now passes after fixing
  an asynchronous controlled-input update that dropped characters. The run
  is three passed, one failed, not a clean full-suite pass.
- Duo folding: closed, open, partial vertical/horizontal folds, inner portrait
  and return to outer landscape retain the same source editor node and exact
  unsaved text. Settled layouts were inspected in Device Hub, with read-only
  WKWebView observations of the production candidate. A partial fold now
  selects compact presentation from the usable pane and avoids counting
  side-bar clearance again when that bar is beyond the fold. Six browser
  chrome journeys pass in WebKit/Chromium, including this regression.
  The candidate entry was verified as `index-sJsYxUxu.js`; the later dialog
  Reduce Motion change subsequently passed its browser journey.
- iPad Pro 11-inch M5, iOS 27.0: document, canvas and native comments pass.
  Largest accessibility text size in dark landscape retains the quoted passage,
  Done, composer and post action above the real keyboard. Normal-size source
  shows the toolbar 12 points above the keyboard, without duplicating the
  native header inset.
- iPhone SE 3, iOS 18.6: native comment draft/rotation/post/retry flow passes.
  Canvas Focus now removes hidden controls from the accessibility tree and
  passes both landscape directions. The final clean build passes native cancellation/completion, dirty-draft
  protection, Source/Rendered return and Search return with the retained query
  (two XCTest journeys, 45.6 seconds).
- Android Pixel 7, API 37: native document/canvas presentation, both landscape
  directions and system Back from document fullscreen pass. Keyboard dismissal, warm deep links and native comments also pass. An API 36
  foldable emulator passes dark comments at font scale 1.3. Closed, open, half
  and closed-again states retain two unsaved draft markers in the same process.
  This does not certify physical fold geometry.
- The production web build, visualization build and every JS/CSS bundle
  budget pass. The production iOS Simulator Release build and Android arm64
  Release APK build pass. An unsigned generic iPhoneOS Release archive also
  passes. The first archive attempt hit Expo's module scanner timeout under
  concurrent simulator load; the sequential retry passed without bypassing
  module discovery. These builds use `https://elaborat.ing`; QA origins and
  Android certificate overrides are absent from the production artifacts.
  The APK uses the local test signing key; store delivery is separate.
- Native Home retains the current account's filters, loaded pages and view
  identity while the workbench is open. Its command scope expires on departure;
  cached rows cannot issue commands until the returning bridge reactivates.
  Account changes and resets clear that cache.
- The wide explorer and compact Files destination retain independent state.
  Folding does not turn the sidebar into an overlay covering the current
  document; explicitly opened Files survives resize. Compact source, rendered
  content and file controls clear native bars on either side. A dedicated
  WebKit/Chromium journey preserves the mounted editor and exact unsaved draft
  while changing layouts and modes. It also opens a drawing first, ensuring
  its retained hidden session cannot remove the active document's side
  clearance. That regression failed before the fix and passes in both engines.
  Fourteen final layout, canvas, embedded-view and Search checks pass. The
  subsequent older-shell run had 20 passes and two timing failures under
  concurrent simulator load; both failures pass when rerun alone with the
  same assertions (29.1 seconds).
- Source, canvas, preview and native contracts remain capability-detected.
  Persistent document and drawing engines retain source/history ownership.
- Comment sessions retain drafts and selections across dismissal, stable
  mutation IDs across retries, and failed replies through reopening. Native
  sheet tests use synthetic local bridge data; backend authorization and
  anchor/permission behavior are covered by existing shared browser tests.
- Recovery retains saved alternatives, unsaved drafts and matching diagram
  companions atomically; failed copies roll back the resolution.

## Resumed accessibility acceptance, December 11

- Four browser checks pass in WebKit/Chromium: reduced-motion dialogs, enlarged
  mixed-direction filenames, focus return, and the native transparency bridge
  through fullscreen and restoration.
- The current SE/iOS 18.6 candidate passes all six native XCTest journeys
  with Reduce Motion enabled (105.921 seconds), including Home/Search return,
  both landscape directions, document/canvas Focus and accessibility audits.
- The largest accessibility text size exposed a real comment-sheet overflow.
  Short visible action labels, a separately placed action row and a shrinking
  quote now keep Done, the composer and Post fully inside the window above the
  keyboard. The stricter native journey passes in portrait and both landscape directions
  with the keyboard open (19.617 seconds); its screen captures were inspected.
  Exact draft retention through dismissal/reopening also passes.
- One audit exception is narrowly matched to the comment composer's Dynamic
  Type metadata. React Native scales its backing font directly: read-only
  UIKit measurements confirm 17pt normally and 60.707pt at AX XXXL. All other
  audit issues remain failures, and actual large-text bounds are checked.
  This is not physical VoiceOver acceptance.
- iOS 18.6 reports Reduce Transparency through UIKit while its CSS media query
  stays false. The new native preference bridge changes the document edge to
  opaque, then restores its translucent mask when the system setting is turned
  off, without a reload. The loaded candidate was `index-BIHfrJtv.js`.
- Android API 37 passes the strengthened native comment journey at font scales
  1.0 and 2.0: both landscape directions with the keyboard open, portrait return,
  exact draft retention, posting, failed reply and retry without duplication.
  Screenshots were checked for complete labels, not just accessible visibility.
  The checks exposed Android IME fullscreen extraction, clipped landscape labels
  and a keyboard wrapper retaining the first landscape height. The corrected
  sheet keeps inline landscape actions, uses current-window padding and leaves
  the full system font scale intact.
- The native title and save status are exposed once as one accessible heading.
  The document now passes Apple's full accessibility audit.
- Current iPadOS 27.0 portrait/landscape/portrait observations retain the same
  source editor and exact unsaved text. The installed runtime rejects the
  documented resizable-app command as unsupported; native resized-window
  acceptance remains open. Rotation evidence does not close that gate.

## Native APIs

- iOS uses per-controller safe-area geometry and, on iOS 27.1 and later,
  [reserved regions](https://developer.apple.com/documentation/uikit/uiview/reservedregion).
  Hidden home indicator remains an OS-controlled request; system navigation
  is never disabled.
- Android uses transient immersive system bars and
  [WindowManager 1.5.1](https://developer.android.com/jetpack/androidx/releases/window)
  to report cutouts and separating folds in window coordinates.
- Android SDK and Java 21 are installed for local build verification. Release APKs have been installed and exercised on emulators. Physical-device
  acceptance is not implied by compilation or emulator results.

## Open acceptance

- Install and physically check the corrected dark-header candidate. The
  simulator now verifies actual native-header brightness in both system
  appearances; the owner's installed build 2 still predates this correction.
- Reconcile the automated Search edge-swipe failure on the iPhone 14 Pro
  running iOS 26.6.2 and iOS 27.0/27.1 simulators. The owner subsequently
  reported that back swipe works on the phone. Preserve that manual result
  separately from the automated Search journey; it is not a confirmed
  user-facing gesture defect. Explicit Back preserves the query, and the
  iOS 18.6 automated swipe path passes. Gesture implementation is unchanged.
- Physical VoiceOver/TalkBack and switch-control input, IME/dictation,
  external keyboards, physical folds/cameras, iPad multiwindow/external
  display and an installed distribution upgrade are not certified by these
  simulator/browser runs. Mixed-direction filename checks do not certify full
  RTL/localization. Native motion/transparency evidence currently covers the
  tested iOS 18.6 simulator; broader platform/device acceptance remains open.
- The production-origin iPhone archive remains unsigned; the separate phone
  preview is development-signed and installed. Store upload and production
  deployment remain separate. The Android APK uses test signing.

## Connected iPhone delivery, December 11

The owner authorized direct testing on the connected iPhone or TestFlight.
A development-signed Release update, version 0.2.0 build 2, was installed over
0.1.0 build 1 on the physical iPhone 14 Pro running iOS 26.6.2. Its JavaScript
is bundled; it does not require Metro. The embedded workspace origin, signed
entitlements, code signature, profile expiry and phone inclusion were verified.
Generated production configuration was restored after the candidate archive.

The candidate loads a separate Cloudflare version preview of the checked web
build, with a synthetic comments fixture added only to that preview. The first
launch exposed missing public client configuration in the preview build. It
was rebuilt with the repository release variables, and the served index,
public client configuration assets and fixture match the local artifacts. A
fresh WebKit browser opens the hosted guest document and source editor without
page errors. Production traffic remains
on its previous version. Preview bindings still use the existing backend; the
automated journeys target disposable local guest notes and synthetic comments.
The preview origin has separate browser-local storage, so existing production
local notes will not appear there.

The app was updated in place, without uninstalling. A full pre-update backup
was saved privately. iOS changed the data-container path during installation;
all 819 WebKit files and all three Documents files match the backup byte for
byte. The post-update copy read 1,796 unchanged files before stopping at a
protected system snapshot while the device was locked. This proves retention
of the inspected data, not same-origin draft migration or a TestFlight upgrade.

After the owner enabled Apple's UI Automation prompt, the full installed run
executed seven checks: six passed and one failed. The passing checks cover
preview update pickup, Home swipe cancellation/completion, dirty-draft
protection, Source/Rendered staying in one destination, document and canvas
exit-only Focus in portrait and both landscape directions, and document and
comment accessibility audits. Comment controls stay above the keyboard and
retain the exact draft after rotation and dismissal.

The failed check is the completed Search-result edge swipe. The file stays
open instead of returning to the query. Three further standard swipe profiles
also fail; explicit Back preserves the exact query and result. This extends
the known simulator gap to physical iOS 26.6.2. It does not establish an Apple
defect, and no speculative gesture workaround has been added. A debugger
inspection did not return usable state and is not counted as evidence.

Largest accessibility text also passes the native comment bounds/draft check
in portrait and both landscape directions. The device's original text-size
settings are restored. Screenshot inspection caught a missing UTF-8
declaration in the hosted synthetic comments fixture; it was corrected, and
the native test now asserts the exact accented/emoji quote. These are fixture
and acceptance-test changes, not production editor changes.

Device screenshots and the consolidated receipt are linked from the local
design handoff. Automated accessibility audits do not certify physical
VoiceOver or switch-control use. No TestFlight upload was needed for this
owner-authorized direct development installation.

After removing the temporary test runner, a cold launch was verified on the
guest document with no synthetic comment sheet or blocking alert. That final
screenshot exposed the header/document appearance mismatch recorded above.
The preview remains installed for owner testing; it is not release-ready.

## Dark header correction, December 11

The owner confirmed that back swipe works and then took the phone. No further
physical-device automation was attempted. The earlier automated Search
failure remains an automation discrepancy to reconcile, not a confirmed
user-facing defect; the gesture implementation is unchanged.

The pale header was reproduced on iOS 27.0. Runtime inspection showed that
the window, navigation controller and document already used Dark mode, but
the WebView's native scroll-view background was transparent. Giving the iOS
WebView the shell's adaptive background corrects the material behind the
navigation controls. The standard translucent controls and full-screen
behavior remain intact. Android styling is unchanged.

The new XCTest appearance journey uses the actual Settings controls and
samples the rendered header. It fails on the old build's pale material and
passes after the correction. Dark, Light and System modes pass with the
simulator itself set to either Light or Dark, including a cold relaunch in
each mode. A live system-theme change also updates the open document and
header. The first dark-system attempt tapped the wrong location while
opening File actions, before reaching the appearance assertion; its
unchanged retry passed, and both results are retained.

Document and canvas full screen pass again in portrait and both landscape
directions. Mobile TypeScript and all 49 mobile unit tests pass. Screenshots
and the scoped receipt accompany the design handoff. This simulator evidence
does not certify the corrected build on the physical phone.

Development-signed Release 0.2.0 build 3 is prepared for the same preview
origin. Its signature, bundled JavaScript, associated domains and provisioning
for the owner's phone were verified. The phone remains on build 2. No new
web publication, TestFlight upload or production deployment occurred.

## Internal TestFlight delivery, December 11

At the owner's request, the verified preview archive was exported through
Xcode's standard App Store Connect distribution flow with internal testing
only enabled. The source is committed as `6551049` on `codex/c5-native-design`.
The existing archive preserves its explicitly configured preview origin,
associated domains and build number; the committed defaults still target
production. No new web deployment or Git push was part of this upload.

Apple accepted version **0.2.0 (3)** and finished processing it. App Store
Connect shows **Testing** in the existing **Personal devices** internal group,
with the owner already enrolled. Automatic distribution assigned the build.
The testing notes were saved and read back. Open TestFlight, select
elaborat.ing and update to build 3.

The exact uploaded IPA passed strict/deep signature verification and has an
App Store distribution profile, beta reporting enabled and debugging disabled.
Its bundled JavaScript matches the tested archive byte for byte. IPA SHA-256:
`3be57f5292399574116ee0125d0cc24348ed3e7dd5f31b884bdc7bf822da239f`.

Xcode reported nonblocking missing upstream dSYMs for React,
ReactNativeDependencies and Hermes. Apple accepted the build; crash
symbolication within those dependencies remains a follow-up. The app's
release receipt, upload logs and signed IPA are retained locally; signing
material and raw logs remain in ignored storage.

The corrected build was not installed by the agent on the disconnected phone.
Physical header acceptance, an in-place TestFlight update with retained drafts,
and the previously recorded manual accessibility checks remain open. The
local design handoff now links the TestFlight receipt and current availability.

## Authentication correction and new acceptance failures, December 11

The owner reported that build 3 rejects passkeys for its address and that
emailed sign-in links do not return to the app. The preview used a workers.dev
origin with the production Auth project. Existing passkeys belong to
`elaborat.ing`; the archive also lacked that RP's credential association.
The email template always targeted the production Site URL, while build 3
registered only the preview's universal links. These authentication journeys
had not been accepted on the preview before distribution.

The corrected preview is hosted at `mobile-preview.elaborat.ing` by the
separate `elaborating-mobile-preview` Worker, version
`6add4c4f-5627-4b9d-a810-899a30192796`. Its TLS endpoint, association document
and exact served index were verified; Apple's association CDN returns the
preview association successfully. The production Worker is unchanged.

The pinned Supabase CLI applied the preview redirect allowlist and the two
tracked email templates. The documented Management API applied only the RP
origins field, which this pinned CLI does not manage. Readback verified the
templates, exact preview origin and unchanged `elaborat.ing` RP ID and Site
URL. Existing passkeys remain bound to the same RP. Secrets were not copied
into source or release records.

Configuration and archive verification now reject an unrelated workspace
origin for the hosted Auth project and require the RP's signed credential
domain. Go's HTML template renderer reproduced the old preview-link failure;
all eight corrected production, preview and fallback cases pass. Root checks
pass, including 1,971 unit tests with 13 existing skips; all 52 mobile unit
tests and mobile types pass. Physical passkey and email-link acceptance still
requires the corrected native build. The owner confirmed there is no local
work to preserve before the preview origin changes.

The owner's additional Pro Max navigation, scrolling, controls and code-quality
feedback is tracked in [native corrections](c5-native-corrections.md). Those
items remain open and are separate from the authentication correction.

### Authentication correction delivered, December 11

0.2.0 (4), source `323a657`, is Testing in the existing Personal devices internal
group. Apple accepted the upload, processed the build, and saved its authentication
test notes. The distributed IPA signature, distribution profile, domains and
bundled JavaScript were verified. Existing passkey and fresh magic-link
round trips still require the owner’s phone. The new Pro Max issues remain
open in [native corrections](c5-native-corrections.md).

### Native correction work paused, December 11

The owner requested a pause. The current UI correction candidate is local and
unfinished; it has not been distributed. Compilation succeeds, but installed
Pro Max checks fail before reaching document controls/library rows. The full
[paused handoff](c5-native-corrections.md) records all 12 reported issues,
confirmed versus suspected causes, changes, failed/pending checks and resume
order. TestFlight 0.2.0 (4) remains the authentication-only delivery, awaiting
the owner’s physical passkey and magic-link checks. Resume only when asked.
