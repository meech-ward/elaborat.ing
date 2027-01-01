# elaborat.ing for iPhone and iPad

Open `Elaborating.xcodeproj` in Xcode. The Swift 6 application supports iOS
16.4 and later. WorkspaceKit is a local package. The application uses the
UIKit file list and edge controls in `mobile/modules/workspace-navigation/ios`
as Swift sources. Building this target requires neither the Expo runtime nor
CocoaPods.

## Local verification

From this directory with Xcode selected, run

```sh
swift format lint -s -r --configuration .swift-format App UITests/Journeys.swift QA/BridgeSample.swift QA/GuestServer.swift \
  WorkspaceKit/Sources WorkspaceKit/Tests \
  ../mobile/modules/workspace-navigation/ios/Workspace{ProjectController,EdgeControls}.swift
bash QA/test-bridge.sh
swift test --package-path WorkspaceKit -Xswiftc -warnings-as-errors
swift test --package-path WorkspaceKit -c release -Xswiftc -warnings-as-errors
xcodebuild -project Elaborating.xcodeproj -scheme Elaborating \
  -destination 'generic/platform=iOS Simulator' build
```

The default workspace is the build 4 mobile preview. Keep its HTTPS origin
and bundle identifier intact for an upgrade. Switching to a different
origin creates a different web storage partition. Keep any existing build
with unsynced work installed until a tested migration is available.
The separate public host is for sharing content. Paste an HTTPS project or
share link into Open workspace link to open its path on the installed origin.
Account callbacks always belong to the installed origin. The app does not
claim the public site's Universal Links.

### Disposable simulators

Use the newest compatible installed iOS runtime for routine tests. Omit
the runtime when creating a simulator so Xcode selects it. Use a specific
older runtime for a compatibility check and record which version ran.
Keep the shared runtimes and existing devices intact.

For a manual journey, start a dedicated Bash shell in `apple` and run

```bash
set -euo pipefail
source QA/simulator.sh
create_test_simulator 'elaborat.ing manual QA' 'iPhone 16 Pro Max'
export SIMULATOR_ID="$sim"
xcrun simctl bootstatus "$SIMULATOR_ID" -b
```

Run the checks in that shell, then exit it. The helper shuts down and
deletes only the simulator it created, including on test failure. After
an interruption, check the printed UDID with `xcrun simctl list devices`
and remove it if it remains. Use temporary derived data for local runs.
Save any required evidence and remove that run’s scratch files afterward.
Keep release archives and signing material.

### Verify Universal Links

Use a fresh, disposable iPhone or iPad simulator with network access. Set
`SIMULATOR_ID` to its UDID and `APPLE_TEAM_ID` to the team that signs the
release. The application identifier must match the site's association.
Keep the normal bundle ID and the hosted preview. The loopback guest and
alternate hardware bundle cannot run this check.

```sh
xcrun simctl bootstatus "$SIMULATOR_ID" -b
xcodebuild -project Elaborating.xcodeproj -scheme Elaborating \
  -configuration Release -destination "platform=iOS Simulator,id=$SIMULATOR_ID" \
  -derivedDataPath build/links DEVELOPMENT_TEAM="$APPLE_TEAM_ID" build
xcrun simctl install "$SIMULATOR_ID" build/links/Build/Products/Release-iphonesimulator/Elaborating.app
xcodebuild -project UITests/Journeys.xcodeproj -scheme Journeys \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" -derivedDataPath build/link-tests \
  -parallel-testing-enabled NO 'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG UNIVERSAL_LINKS' \
  test -only-testing:Journeys/Journeys/testUniversalLinks \
  -only-testing:Journeys/Journeys/testUniversalLinkDuringEdit
```

The [tests](UITests/Journeys.swift) ask iOS to open each HTTPS URL and
check which app comes to the foreground. The first covers cold and warm
returns, including a change to just the fragment on the sign-in screen.
The second uses the software keyboard and creates a local note. It opens
a simulated sign-in refusal while editing, terminates the app, then opens
the note by link and verifies the exact unsaved Markdown. After Save and
another restart it checks the rendered link and the absence of a pending
save. Never put a real sign-in link in a test or its logs.

On a fresh install, run `testHostedWelcome` with the same settings to
check that the native passkey action appears after the hosted options load.
It opens email entry and goes back without sending anything. An existing
window can resume a document instead of presenting the welcome screen.

For the build 5 upgrade, use one disposable simulator for both halves.
Build the app at `66b01716` and the candidate separately in Release.
Install build 5 with the normal application ID. Use the candidate UI test
project and the command above with `DEBUG BUILD_5_UPGRADE` as its active
conditions. Select only `testPrepareBuildFiveDraft` first. After the
unsaved draft is captured, install the candidate directly over build 5.
Keep the simulator, data container and workspace origin. Select only
`testRecoverBuildFiveDraft` and verify that it saves and reopens the same
Markdown. Run these tests before other journeys create sample notes.

If Safari opens immediately after installation, allow iOS to fetch the
site association and rerun just the test command. If Safari still opens,
check the simulator's application identifier, its Associated Domains
entitlement and the [hosted association](QA/verify-release.ts) before
diagnosing the editor. A custom scheme bypasses this check.

### Separate hardware test application

Build with the following overrides for a disposable guest test. Supply a
local Apple development team and connected device in Xcode. The alternate
bundle and scheme keep TestFlight storage and callback routing separate.

```sh
xcodebuild -project Elaborating.xcodeproj -scheme Elaborating \
  -destination "platform=iOS,id=$DEVICE_ID" -derivedDataPath build/qa \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  PRODUCT_BUNDLE_IDENTIFIER=ing.elaborat.mobile.SwiftQA \
  WORKSPACE_SCHEME=elaborating-qa CODE_SIGN_ENTITLEMENTS=Configuration/QA.entitlements build
xcrun devicectl device install app --device "$DEVICE_ID" build/qa/Build/Products/Debug-iphoneos/Elaborating.app
xcodebuild -project UITests/Journeys.xcodeproj -scheme Journeys \
  -destination "platform=iOS,id=$DEVICE_ID" DEVELOPMENT_TEAM="$APPLE_TEAM_ID" \
  -parallel-testing-enabled NO test \
  -skip-testing:Journeys/Journeys/testLibraryControls \
  -skip-testing:Journeys/Journeys/testDeletingProjectFilter \
  -skip-testing:Journeys/Journeys/testCancellingProjectFilter \
  -skip-testing:Journeys/Journeys/testOnlyTheCopiedReplyShowsConfirmation \
  -skip-testing:Journeys/Journeys/testRemovedSearchHitRefreshes \
  -skip-testing:Journeys/Journeys/testBlockedSearchHitRefreshes \
  -skip-testing:Journeys/Journeys/testAvailableSearchHitStaysVisible \
  -skip-testing:Journeys/Journeys/testExpiredReplyCanLeaveLocally \
  -skip-testing:Journeys/Journeys/testRefusedBackKeepsDirectFile \
  -skip-testing:Journeys/Journeys/testEmptyFileSearchRefreshes \
  -skip-testing:Journeys/Journeys/testSharedFavouritesInSplitView \
  -skip-testing:Journeys/Journeys/testProjectPagingAndRepeatedFileSearch \
  -skip-testing:Journeys/Journeys/testPartialLibraryFailureKeepsMatches \
  -skip-testing:Journeys/Journeys/testIncomingLinkWaitsForCommentClose \
  -skip-testing:Journeys/Journeys/testIncomingLinkWaitsForUncertainComment \
  -skip-testing:Journeys/Journeys/testRefusedBackRestoresProject \
  -skip-testing:Journeys/Journeys/testMissingFileLinkCanRetryAndReturn \
  -skip-testing:Journeys/Journeys/testFavouriteFromDirectProject \
  -skip-testing:Journeys/Journeys/testFavouriteAfterProjects \
  -skip-testing:Journeys/Journeys/testFavouriteSurvivesRelaunch \
  -skip-testing:Journeys/Journeys/testConfirmChangeToEditor \
  -skip-testing:Journeys/Journeys/testProjectSearchLimit \
  -skip-testing:Journeys/Journeys/testProjectNotices \
  -skip-testing:Journeys/Journeys/testAccountChangeDuringSearch \
  -skip-testing:Journeys/Journeys/testWorkspaceStartupRetry \
  -skip-testing:Journeys/Journeys/testLateLibraryStaysOnProjects \
  -skip-testing:Journeys/Journeys/testCommentAccessibility \
  -skip-testing:Journeys/Journeys/testCommentCaret \
  -skip-testing:Journeys/Journeys/testCommentRotation \
  -skip-testing:Journeys/Journeys/testOfflineCommentDraft \
  -skip-testing:Journeys/Journeys/testLongCommentDraft \
  -skip-testing:Journeys/Journeys/testCommentRetry
```

The test runner targets the alternate bundle on a phone. This configuration
has no Associated Domains entitlement. Use a correctly provisioned release
candidate for passkeys, OAuth callbacks and universal links.

### Isolated on-device editor

For a complete local guest test without publishing the web editor, run
`bun run build:browser-test` at the repository root. From this directory
run the following with your development team selected.

```sh
export GUEST_DERIVED_DATA="$(mktemp -d)/Build"
APPLE_TEAM_ID="$APPLE_TEAM_ID" bash QA/build-guest.sh
xcrun devicectl device install app --device "$DEVICE_ID" \
  "$GUEST_DERIVED_DATA/Build/Products/Debug-iphoneos/Elaborating.app"
```

The builder stages a separate source copy and the lab's loopback-only
server outside the release project. Only the QA bundle can select this
origin. The library, slow library and comment fixtures use synthetic
accounts. Run `testLibraryControls`, `testDeletingProjectFilter`,
`testCancellingProjectFilter`, `testProjectSearchLimit`,
`testProjectNotices`, `testAccountChangeDuringSearch`,
`testWorkspaceStartupRetry`, `testLateLibraryStaysOnProjects`,
`testCommentAccessibility`, `testCommentCaret`, `testCommentRotation`,
`testOfflineCommentDraft`, `testLongCommentDraft`
and `testCommentRetry` on that installation. The accessibility audit covers
the composer and the posted discussion. The caret test checks insertion
and replacement after reopening a draft. Use the software keyboard for
these checks. The rotation test verifies a multiline
draft in both landscape directions, portrait and a reopened sheet. The
retry test checks posting, interactive dismissal and discarding a draft
after handing it to the full discussion. The startup test returns HTTP 503
on the first request. Tapping Try again must load the linked fixture
and display its two projects. The guest home page cannot pass this test.
The hosted QA variant omits those fixture pages. The slow library waits
18 seconds to check that the initial loading hint clears without an alert
or a navigation change. The account change fixture switches to Sunny coast
while opening Garden plans. Check that the old rows, active query and
late refusal disappear. This check does not require a row reorder.

The title filter runs on the device. Delete “G” or use Cancel on iPhone
or Clear text in the integrated iPad search field. Both projects must
return. Run `testFileSearchLimit` with the guest as well.

`testProjectPagingAndRepeatedFileSearch` holds the second page of 77
projects. Search for Trip 76 with 24 loaded. Expect a loading notice.
Wait for “File search received” from the first All files request. It
releases the remaining pages. Switch back to
Projects, verify the match and repeat the file search. The fixture checks
that it received the cancellation before returning the newer result and
then the obsolete one. `testPartialLibraryFailureKeepsMatches` checks that
a failed page preserves Garden plans and never asserts there are no matches.
See the [local native review](../docs/apple-review-73.md) for the comment,
link, access, Back and favourite tests. Use a fresh guest for these checks.

The notice test opens Manage projects twice. Clearing the invitations leaves
the deletion notice visible. Dismissing that notice removes the row. The
fixture only changes the counts. The phone browser test opens the exported
ZIP and compares its text with an unsaved edit using a simulated account.

For these fixture tests on a simulator, build with
`bash QA/build-guest.sh --simulator` and install that QA app on a disposable
simulator. Pass `'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG GUEST_FIXTURE'`
to the Journeys test build too. Otherwise the runner targets the standard
app and cannot open the fixture.

On a phone run `testExpiredReplyCanLeaveLocally`,
`testRefusedBackKeepsDirectFile` and `testEmptyFileSearchRefreshes` with
that guest. The [reply fixture](QA/expired-reply.ts) uses the workbench
comment adapter with an in-memory store. It loses a response, resolves
the thread and checks the original post ID and text after reopening.
`testOnlyTheCopiedReplyShowsConfirmation` keeps the same sheet open for
two uncertain replies. The second must offer Copy reply until tapped.

The `testRemovedSearchHitRefreshes`, `testBlockedSearchHitRefreshes` and
`testAvailableSearchHitStaysVisible` journeys use that same simulator
build. They hold the second answer after the fixture reports receipt,
inspect the pending list and release the answer without changing the query.

Run `testSharedFavouritesInSplitView` alone on a fresh iPad simulator
supporting side-by-side Split View (tested on iPad mini, iPadOS 18.6).
Build with `bash QA/build-guest.sh --shared-library-simulator` and use
the same Journeys flags. The two scenes open the same synthetic library.
The test adds Travel in one window and removes it in the other. Run these
builds sequentially, since all loopback guests share a port. Rebuild the
ordinary simulator guest before returning to other tests.

On a disposable simulator running the loopback guest build,
`testProviderUnavailableAndRetry` checks two failed provider launches
and returns to the same test button each time. The guest uses
`accounts.example.invalid` and lacks an associated domain for localhost.
iOS rejects the HTTPS callback before contacting a provider. This checks
a configuration failure, separate from a user cancelling the consent
dialog or completing sign-in with an account. The test page is bundled
only by `QA/build-guest.sh`.

Run `testWorkspaceAccessibility` in a disposable guest with the three
starter files. It audits Projects, the file list, Rendered and Source
and checks the spoken name and type of each file. `testFileManagement`
moves a note into a new folder and checks the folder name in the
accessibility value of an inline search result.

On a fresh iPad simulator, run `testSourceMenuWithCollapsedKeyboard`
after the keyboard tests. It collapses the software keyboard with the
iPadOS key, then opens File actions and switches to Rendered. iPadOS may
remember the collapsed state across launches. The separate formatting
test uses the Source toolbar to dismiss editing completely.

For `testSourceFormattingAndRotation`, use the software keyboard in a
disposable guest project. The test creates a uniquely named note, selects
text by touch, checks bold, undo and redo, rotates with the keyboard open
and verifies the saved Markdown after a fresh launch.

The [C6.3 implementation record](../docs/apple-c6.md) maps the development
screens to their native and shared owners. On a disposable guest, include
`testContinuousLibrary`, `testRenderedHistory`, `testEmbeddedDiagramDraft`,
`testSavedVersions` and `testDrawingControls`. The history fixture supplies
two synthetic revisions. The selected identifier must reach Compare and no
restore action should appear in the list. Use a fresh guest for drawing
tests so a draft from a previous failed test cannot change the initial scene.

Run `testSourceKeyboardShortcuts` separately with a hardware keyboard on
an iPad simulator. In a fresh disposable guest, the test creates a note,
types one word and selects it with Command-A. It checks Command-B twice,
Command-I, undo, redo and Command-S against the Source text, then reads
the same note after a cold launch. Use the software keyboard for the
separate touch and rotation tests. If ordinary typing works but Select All
does nothing, check the keyboard connection in Simulator and look for a
keyboard setup prompt. A visible software keyboard alone does not establish
that iPadOS received a hardware key combination. As a control, open New
note, type a word in the native name field, press Command-A and type a
replacement. Cancel without creating the note. If the second word was
appended, the keyboard problem also affects UIKit. Keep the failed test
in the evidence and verify on a physical keyboard.

For `testRenderedKeyboard` and `testLaterRenderedHeading`, use a fresh
welcome note and the software keyboard. The tests start on the first
heading and a later heading. They check the edge controls against the
keyboard and its Done row across rotations. The active heading must stay between the
navigation bar and the keyboard. Insert must appear exactly once and
clear the heading. In a short landscape window it moves into the
navigation bar.

Run the following in a disposable guest with the current editor. An
existing installation may need to accept Update ready first.

- `testInsertWhileTyping` captures the heading's block position before
  hiding the keyboard. Cancel must return to the same note in one tap.
- `testInsertInCurrentPose` keeps the device folded or unfolded as set
  in Device Hub. It checks that the software keyboard's Done button
  dismisses it directly, then taps the heading again and cancels Insert.
  The test starts in portrait. It does not count as a rotation check.
- `testInsertAndReopen` inserts a divider in a new note, saves it and
  checks the Markdown after a cold launch.
- `testInsertDrawing` searches for Drawing, checks that Insert requires an
  eligible file and inspects the selected path in Source.

Run `testExportPanelBack` in portrait on a phone. It opens the Google Docs
export dialog and tries an edge swipe. The dialog owns dismissal until
Cancel restores the native controls. Back must then return to the file list.
The test does not prepare or send an export.

With `testNestedDocumentLinks`, the runner creates a folder and a note, opens
the note using the installed scheme after termination and again during
editing, then checks the native parent lists. This tests content routing
independently of HTTPS account callbacks.

Run `testSwipeWhileOpening` on a fresh phone simulator guest before
opening the starter drawing. The fixture holds completion of the actual
IndexedDB read. A short edge swipe must leave the spinner and the 20-second
prompt intact. After Keep waiting, a completed swipe cancels the read.
Only that cancellation releases the delayed result and enables the
one-time error on retry. The next attempt must open the drawing. A tab
that is already open skips the read, so use a fresh disposable guest.

Use `testDocumentLinkWithDraft` to interrupt an unsaved Source edit with
a second note’s link. It verifies the original draft, saves it and checks
the text after launch. The rotation tests check the actual app window.
A successful request to rotate the device alone cannot establish landscape
support. `testDrawingControls` also checks More tools against the native
Full screen button and taps Fit drawing.

Run `testBackFromRenderedLink` on both form factors and
`testSwipeBackFromRenderedLink` on a phone. Each creates a note with
a link, switches to Rendered without saving, opens the linked file,
returns to the draft and chooses Save and close. The swipe test cancels
a short drag first. The existing file must stay open until a pop finishes.
`testReadingGestures` scrolls the welcome note in both modes. On an
11-inch iPad in portrait it reaches the last line. The bounce must leave
File actions hidden until the reader scrolls back. The bottom controls
stay put and the keyboard stays closed.

Run `testSaveWithSourceKeyboard` with the software keyboard enabled.
On the Duo's short toolbar, the test opens More, requires named File actions
and Save buttons and saves while the keyboard is present. With enough
space the test uses the visible Save button. It then terminates the app,
reopens the note and checks the rendered link. The Back tests can dismiss
the keyboard to expose both toolbar buttons before changing editor modes.

For a web update, run the guest storage test from the candidate checkout
with its built `dist`. Point `ELABORATING_PREVIOUS_MOBILE_DIST` at an
absolute path to the previous mobile preview's complete extracted `dist`
directory, without a trailing slash. Both builds need the Swift Source
bridge. The test serves them on one temporary local origin. It checks the
entry script before and after choosing Update ready, stops the server,
then reopens, edits, saves and reopens offline. Without the variable it
tests a fresh installation of the current build.

```sh
# From the repository root
ELABORATING_PREVIOUS_MOBILE_DIST="$previous/dist" \
  bunx --no-install playwright test --config=tests/mobile/playwright.config.ts \
  tests/mobile/apple-workbench.spec.ts --grep "Swift guest storage" --workers=1
```

#### Duo simulator

The phone browser tests in `tests/mobile/apple-workbench.spec.ts` send four
simulated divisions through the Swift bridge. The top and bottom panes
are wide even when the whole window is portrait. Both Rendered and Source
must leave room for the buttons. Fullscreen releases that space.

To exercise the hinge, use a disposable iPhone Duo simulator with Xcode
27.3 and iOS 27.3. Build the browser test assets first. From `apple/`,
install the isolated guest and run the three journeys with the software
keyboard enabled.

```sh
export GUEST_DERIVED_DATA="$(mktemp -d)/Build"
bash QA/build-guest.sh --simulator
xcrun simctl install "$SIMULATOR_ID" \
  "$GUEST_DERIVED_DATA/Build/Products/Debug-iphonesimulator/Elaborating.app"
xcodebuild -project UITests/Journeys.xcodeproj -scheme Journeys \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" \
  'SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG DUO_POSES GUEST_FIXTURE' \
  -parallel-testing-enabled NO test \
  -only-testing:Journeys/Journeys/testDuoReader \
  -only-testing:Journeys/Journeys/testDuoDraft \
  -only-testing:Journeys/Journeys/testDuoDrawingMenu
```

The tests wait for the app window and its controls to move. A hinge
angle alone cannot confirm a display change. After typing, wait for the
keyboard frame to be inside the window. The Hide keyboard button can
report itself as hittable while the keyboard is still sliding into view.

Repeat the gestures by hand on a physical Duo. Open More tools on the
cover, unfold, partially fold in both orientations, scroll to the last
item and return to Fit drawing.
Repeat with an unsaved Source draft. Check the saved text after reopening.

#### iPad windows

On a disposable iPad simulator with the hosted or loopback guest build, run
`testTabletProjectWindows` in isolation. It opens a second window from a
note with unsaved text. Selecting that project should bring the original
window forward with the edit intact. The loopback fixture serves one
read-only bundle per process. Each window owns its editor. Use only one
loopback app at a time.

Run `testTabletBrowser` to check that opening a filtered file and clearing
the selection preserves the search. A full-screen iPad mini also checks
the query and results through both changes of navigation bar. On that iPad,
`testTabletDraftRotation` moves a Source draft between the two layouts,
saves it and verifies the text on reopen.

On a compact screen, run `testFilteredFileBack`, `testFilteredFolderBack`
and `testRenameWhileFiltering`. After opening a result, Back must show
the active search and its reset button. Rename a matching folder and
clear the search. Only the new name should appear.

For long lists, use `bash QA/build-guest.sh --large-simulator` in place
of `--simulator` and install on a fresh disposable simulator. The starter
files only run on first use. This adds `Research/note-000.mdx` through
`Research/note-149.mdx` alongside the normal welcome files. Run
`testSidebarSelection`, `testTabletNestedSearch` and `testSecondPageInFolder`
on an iPad mini. Check nested Back, replacing a filtered detail and the
position of the same row after returning from a file and clearing search.

With the simulator guest built above, run `bash QA/test-scenes.sh` from
this directory. Keep `GUEST_DERIVED_DATA` set to the same directory.
The script creates an iPad mini on the newest compatible runtime. Set
`SCENE_RUNTIME` to select a specific version for a compatibility check.
It checks the browser and a two-window relaunch. It types a draft in a
nested note, then opens Projects in another window. The runner presses
Home before terminating its own guest. In Split View both windows must
return together. Run this configuration with
`SCENE_RUNTIME=com.apple.CoreSimulator.SimRuntime.iOS-18-6` when available.
With overlapping windows, iPadOS may reconnect only the foreground editor.
The test then opens Projects above the recovered draft before delivering
the link. In both layouts the link must reuse the project window. The test
returns to the original draft, saves it, goes Back to the containing
folder and verifies the saved text after reopening.
The simulator is removed on exit. Screenshots and the test log remain
in the printed results directory. Run this separately from other guest
tests because the local server needs its port.

For the resize regression, use a disposable 11-inch iPad simulator with
Stage Manager selected in Settings. Use the default text size. Run this
journey alone. It drags the actual resize handle. For the loopback guest,
add `GUEST_FIXTURE` alongside `STAGE_MANAGER` in the command below. With the
mobile preview, use the command as written.

```sh
xcodebuild -project UITests/Journeys.xcodeproj -scheme Journeys \
  -destination "platform=iOS Simulator,id=$SIMULATOR_ID" \
  -parallel-testing-enabled NO 'SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) STAGE_MANAGER' \
  test -only-testing:Journeys/Journeys/testTabletStageManager
```

The first resize must keep the unsaved line and move the sidebar out of
the way. Enter and exit fullscreen in the narrow window. Widen it, save
the note and reopen it. On a drawing, shrink the window again. Check that
Back clears the system window buttons, then use it to return to the list.

### Editor process recovery

After `bun run build:browser-test` at the repository root, run these
commands from `apple` on a Mac with an installed iOS simulator runtime.

```sh
export GUEST_DERIVED_DATA="$(mktemp -d)/Build"
bash QA/build-guest.sh --simulator
bash QA/test-recovery.sh
bash QA/test-exports.sh
```

Each script creates a disposable iPhone 16 Pro Max on the newest
compatible installed runtime. Run them sequentially so only one guest
uses the loopback port. For compatibility checks, set `RECOVERY_RUNTIME`
or `EXPORT_RUNTIME` to an identifier from `xcrun simctl list runtimes`.
The simulator build needs no signing team.

The tests stop the disposable simulator’s WebKit content process with a
draft, comment sheet, fullscreen drawing or backgrounded reader open. They check the return
path, available draft actions and controls. The runner requires a single
WebKit content process under that simulator’s launcher. It removes its
own simulator on exit and leaves the log and result bundle in the printed
results directory. The interruption tests are excluded from normal runs.

The export tests observe a populated file in the disposable guest's
temporary directory before checking that cancellation removes it. They
also terminate the app with a share in progress and verify cleanup on
relaunch. Neither test chooses a recipient or sends data.

### Interrupted Source edits on upgrade

Stop the other QA guest on this Mac before running the recovery script.
Simulators share the host’s loopback interface. A second guest listening
on port 48475 prevents the new one from starting.

After building the simulator guest above, run `bun QA/test-legacy-draft.ts`
from `apple`. Set `RECOVERY_DEVICE` and `RECOVERY_RUNTIME` to a compatible
device type and runtime if needed. The defaults are iPhone 16 Pro Max
and the newest compatible installed iOS runtime.

The runner creates its own simulator, opens the guest welcome note, then
terminates the app. It reads the generated file identifier from that
guest’s WebKit database in read-only mode. If WebKit changes the record
format, the fixture fails before writing a journal. The legacy writer
records one submitted edit and a newer local edit. The test defers once,
restores the newer text, quits before saving, then reopens and saves.
It checks that the legacy receipt is gone. This covers the native prompt
and persistence. A signed in-place upgrade is a separate release check.

### Release verification

Run these commands from `apple` in the checkout used for the build.
Use the archive and, when available, the App Store Connect export from
that archive. The checks run locally and read the public endpoints.
They do not upload a build or install an app.

```sh
bun test QA/verify-release.test.ts
bun QA/verify-release.ts --host-only
bun QA/verify-release.ts "$ARCHIVE"
bun QA/verify-release.ts "$ARCHIVE" --ipa "$IPA"
```

The first command tests the verifier offline. The other three check the
hosted workbench marker and the public association files at the origins
and Apple's CDN. Each network failure names the URL it was checking.
The preview must handle document and account links. Both domains must list
the signed app for credentials. Run the [Universal Links test](#verify-universal-links)
to check how iOS routes those links on an installed build.

The archive check verifies the code signature, team, bundle, upgrade
origin, registered link scheme, scene identity, iPad window support and
signed Associated Domains. It compares the version and build with
`Configuration/App.xcconfig` and the embedded bridge with `App/Workspace.js`.
A development archive can pass. Retain the revision with the archive,
since two Swift revisions can use the same bridge.

The IPA check repeats those checks on the exported application, compares
its executable build identifiers with the archive and checks for an
unexpired App Store profile for this app. A debugging export must fail.
Use a local Xcode export before upload. App Store Connect processing and
a signed device test remain separate. Keep exports outside Git and avoid
the Expo release command for this target.

#### Export without uploading

Set `ARCHIVE` to the absolute path of the Swift archive. From `apple/`,
use the archive's team and preserve its build number. The export can
succeed through cloud-managed signing even if the local identity list
has no distribution certificate. Check the IPA itself.

```sh
outdir="$(mktemp -d)"
export_plist="$outdir/ExportOptions.plist"
plutil -create xml1 "$export_plist"
plutil -insert method -string app-store-connect "$export_plist"
plutil -insert destination -string export "$export_plist"
plutil -insert signingStyle -string automatic "$export_plist"
plutil -insert teamID -string "$(plutil -extract ApplicationProperties.Team raw "$ARCHIVE/Info.plist")" "$export_plist"
plutil -insert manageAppVersionAndBuildNumber -bool NO "$export_plist"
plutil -insert uploadSymbols -bool NO "$export_plist"
xcodebuild -exportArchive -archivePath "$ARCHIVE" \
  -exportPath "$outdir/ipa" -exportOptionsPlist "$export_plist"
bun QA/verify-release.ts "$ARCHIVE" --ipa "$outdir/ipa/Elaborating.ipa"
```

Record the revision and move the verified IPA out of the temporary
directory before cleanup. Uploading to TestFlight is a separate step.

### Simulator upgrade

Use a dedicated simulator with disposable guest data. Install a legacy
simulator build, create a folder and note, capture their names and contents,
then install the Swift build over it without uninstalling. Match the workspace
origin including the port. The simulator suite targets `ing.elaborat.mobile`.
The localhost comparison fixture requires `WORKSPACE_HOST=localhost` and
`WORKSPACE_PORT=8475` and a localhost certificate trusted by that simulator.
Keep all local credentials, signing assets and result bundles outside Git.

The [acceptance record](../docs/apple-delivery.md) distinguishes implemented
code, verified journeys and remaining checks.
