# Swift Lab

A disposable guest client for comparing a UIKit application with the C5 React Native iOS candidate. This is an experiment outside the shipping targets. It has its own bundle identifier `ing.elaborat.SwiftLab`. Use sample data only. Removing the app removes the trial project.

## What you can try

Open Projects, tap Local project and select `welcome.mdx`, `sketch.excalidraw` or `flow.d2`. Use the native search button, folder list and menus. Switch Source and Rendered in place, edit, save and reopen. Swipe from the edge to go back. An unsaved file blocks the swipe and gives an explicit close choice. The canvas hides system bars. The diagonal arrows toggle fullscreen at the same location in each orientation.

UIKit keeps the project and folder controllers on the stack. The same WKWebView stays alive across file switches, with its own persistent IndexedDB. Files, current scope, editor commands and presentation changes use the existing workbench events. The Swift shell never reads the full Markdown buffer or subscribes to per-keystroke source revisions. [Workbench.js](App/Workbench.js) runs in the main frame only. Swift routes permitted local-project requests and passes command arguments as values.

The [file table](../../mobile/modules/workspace-navigation/ios/WorkspaceProjectController.swift) and [edge buttons](../../mobile/modules/workspace-navigation/ios/WorkspaceEdgeControls.swift) are existing pure UIKit sources compiled directly into the experiment. The app has no Expo, React Native, Pod or third-party Swift dependencies. The web bundle still contains the React editors. Existing gesture, editor, rendering and storage work stays shared.

The guest project has no hosted account, project switching across identities, sharing, background sync, push notifications, global search, passkeys, deep links or native comment and recovery sheets. Those features would still need ownership in a shipping shell. The one-project start screen cannot establish the performance of a large signed-in library.

## Run the standalone build

Use the repository's pinned Bun install. Run from the repository root with Xcode selected.

```sh
bun install --frozen-lockfile
bun run build:browser-test
open experiments/SwiftShell/SwiftLab.xcodeproj
```

Select the SwiftLab scheme. On a physical device select your development team. Device builds include the guest editor. For a self-contained simulator build set `GUEST_ASSETS=YES` at build time or use the following command with a new derived data directory.

```sh
LAB="$PWD/experiments/SwiftShell"
OUT="$(mktemp -d)"
xcodebuild -project "$LAB/SwiftLab.xcodeproj" -scheme SwiftLab -configuration Release \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$OUT" GUEST_ASSETS=YES build
```

Install `$OUT/Build/Products/Release-iphonesimulator/SwiftLab.app` on a simulator. The optional [fixture host](App/GuestAssets.swift) binds to IPv4 loopback on port 48475 and serves read-only app resources. Start one embedded copy at a time per machine. Project data stays in the app's WebKit container. Embedded and HTTPS fixtures use distinct origins and have separate guest data. Keep their build directories separate.

## Compare the two shells

Run the two Release binaries on a disposable simulator. The React Native QA build has the production bundle ID. Never install it over a personal device or a simulator containing work. The baseline for the December comparison was `2199b17` with its generated iOS plist restricted to localhost for the experiment, `ELABORATING_MOBILE_ORIGIN=https://localhost:8475`, `EXPO_NO_DOTENV=1` and `NODE_ENV=production`. The generated configuration was restored after building.

The default simulator configuration omits the embedded host. Both clients then consume the same browser-test build through the loopback HTTPS server. Use a disposable localhost certificate only in that simulator. Keep the private key outside the checkout. The server expects the certificate and key as `cert.pem` and `key.pem` in `SWIFT_LAB_TLS`.

```sh
xcrun simctl keychain "$SIM" add-root-cert "$SWIFT_LAB_TLS/cert.pem"
SWIFT_LAB_TLS="$SWIFT_LAB_TLS" bun experiments/SwiftShell/serve.ts
```

In a second shell, after installing the QA app and with the same simulator ID, run the shared tests.

```sh
xcodebuild -project experiments/SwiftShell/SwiftLab.xcodeproj -scheme SwiftLab \
  -configuration Release -destination "platform=iOS Simulator,id=$SIM" \
  -parallel-testing-enabled NO -resultBundlePath "$OUT/results.xcresult" test
xcrun xcresulttool get test-results metrics --path "$OUT/results.xcresult"
```

[The test suite](Tests/Comparison.swift) targets each app by bundle identifier. Use `-only-testing:Comparison/Comparison/testSwiftJourney` for a Swift-only run. A passing test method may have no metric samples. Inspect the results before quoting measurements. The wall-clock loop includes XCTest waits. App-process memory excludes WebKit's rendering and networking processes. Simulator animation timing cannot establish physical touch latency or ProMotion frame delivery.

## Findings on December 12, 2026

On the iOS 27.0 Pro Max simulator, the UIKit navigation metric averaged 529 ms for the React Native candidate and 521 ms for Swift across four measured iterations each. Average peak app-process memory was 87.1 MB and 69.5 MB respectively. The Swift fixture does less work than the full app and both measurements omit WebKit's separate processes. Timings overlap. No paired launch signposts or reliable hitch counts were available. An alternating test from process launch to a tappable file showed wide variation, including automation overhead. No physical-device performance conclusion follows from these samples.

The two shells passed the phone journey, repeated scroll and keyboard checks, editing guard, local save and reopen, and fullscreen checks in portrait and both landscapes. Swift preserved filtered results across a swipe. On iPad, the first bundled launch missed the file-list deadline. The repeat passed. Screenshots revealed that the wide workbench still displayed a desktop sidebar under the native controls in both apps. Hiding only the sidebar left an empty 264-point column. The trial adapter now removes that panel's outer slot as well. Verified a full 834-point editor width in portrait and reviewed the final tablet captures in both landscapes.

Keep the shared editing and persistence implementation. The next production change to evaluate is independent UIKit ownership of the navigation stack, keeping current folder state alive during Back. Define an explicit editor-only workbench presentation for wide windows before shipping. The prototype's CSS relies on desktop panel structure and is deliberately isolated here. Test interrupted saves, genuine account changes, accessibility, Android and touch latency on hardware before making a platform decision.
