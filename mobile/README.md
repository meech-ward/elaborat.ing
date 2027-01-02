# elaborat.ing for iOS and Android

The iPhone app opens the same projects and saved files as elaborat.ing on
the web. It has a native project library, UIKit navigation, file finder, note
comment sheet, deep links and iOS sharing. The workbench supplies rich editing,
Excalidraw, D2, account permissions, offline sync and the Google Docs exporter.
The candidate native features require the matching HTTPS workbench.
[Architecture and parity checks](../docs/mobile-parity.md)
 · [C5 implementation and current acceptance](../docs/c5-implementation.md)
 · [Open native interaction corrections](../docs/c5-native-corrections.md)

### Try the library and source editor

Open **Home** to browse projects and their categories, or choose **Start writing**
for the device-local workspace. The library loads more projects as you scroll.
The magnifying glass searches project titles, file names and document contents.

Open a note and choose **Source** in **File actions**. Source stays in the same
page with highlighted, wrapped code. Tap the text to edit; **Hide keyboard**
dismisses the keyboard. **Save** uses the shared document and sync
queue. **More source tools** opens the desktop editor with the same text and selection.
An older native editor with an unacknowledged SQLite draft opens its recovery
flow before switching to the new inline editor.

Use **Back** or the native back gesture to return to the opener. Search keeps
its query and result position. Dirty or busy
documents use the explicit departure guard before leaving. **Full screen**
hides app controls and requests immersive system bars, leaving one exit icon
in the same position. The exit restores normal controls. Reading scroll hides
only the top bar and keeps its frosted edge and bottom controls. Canvases fill
the window by default; their fullscreen mode leaves only the exit icon. System
navigation remains available through the platform gesture.

### Try the native comments candidate

Use an iOS or Android build and an HTTPS workbench from this checkout. Sign in, open
a saved project note and select a sentence in the rendered editor. Choose
**Comment** and post from the native sheet. Open the same note on desktop,
click the marked sentence and reply. Dismissing the native sheet retains its
draft and caret; an uncertain post retries with the same submission ID. On the
phone, use **Show in document**
to reveal the passage, or **More actions** for the full web discussion.
Posting requires an online account with commenting access. Older shells
and workbenches use the existing web composer.

### Files, history and project transfers

From an open file, choose **File actions → Manage files**, or **Files → Manage
files**. Each file or folder
has an actions menu for operations such as Rename and Move. An open file
also offers **Close file**. A dirty file asks before discarding its edits.

For a saved, synced file, choose **File actions → Version history**. Expand
a date to compare its saves. Restoring an earlier save creates a new
revision and preserves the originals. In **Comments → More actions**, a
person with comment access can ask their agent about a thread. Project
owners can also review active and retired link discussions and see private
agent answers.

From the full project library, **Import a folder or .zip** opens the system
picker. The project ZIP keeps file bytes, images and empty folders for
reimport. The Google Docs action produces an editable DOCX and the Notion
action produces an HTML ZIP. On iPhone those exports open the system share
sheet.

## Install on an iPhone

The [public TestFlight invitation](https://testflight.apple.com/join/vuKY8xEZ)
is limited to 1,000 testers. As of December 4, 2026, build **0.1.0 (1)** is
**Waiting for Review**. Apple will allow enrollment after approval.
Automatic tester notifications are enabled for this build.

Before submitting another build, read back **TestFlight → Test Information**
after saving. Include the beta description, feedback email, marketing and
privacy URLs, review contact details, and detailed review notes. Select
**Sign-in required** and supply the dedicated review account in Apple's
private fields: guest mode does not cover cloud projects, sharing or comments.
Verify a fresh password-only sign-in and the synthetic **Apple Review**
project's note, drawing, diagram and comment. Keep its credentials outside the
repository and its sample data available throughout review. The stored review
fields and this account flow were verified on December 4, 2026.

Use a signed Release build for daily use on a phone. It bundles the React
Native code so launching it away from the Mac works. The first visit to the
workbench needs a connection.

- **iPhone connected to this Mac.** Pair the phone with Xcode, enable
  Developer Mode and configure the intended Apple signing team. From
  `mobile/`, run `bun run ios --device --configuration Release` and select
  the physical phone.
- **Private install on several iPhones.** The `preview` profile in
  [eas.json](eas.json) uses internal distribution. Register the phones
  with the publishing team and include them in the ad hoc provisioning
  profile, then distribute the signed build's install link.
  [Expo internal distribution](https://docs.expo.dev/build/internal-distribution/)
- **Owner's iPhones.** In App Store Connect, create the internal
  **Personal devices** group with **Enable automatic distribution** selected,
  add the existing owner as its tester, and assign the processed build if
  it is missing from the group. Accept the invitation with the owner’s Apple
  Account. On each iPhone, open TestFlight, install elaborat.ing and enable
  **Automatic Updates** for the app. Apple supports up to 30 devices per tester.
  [App Store Connect group setup](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/) · [TestFlight for testers](https://testflight.apple.com/)
- **iPhones with other Apple Accounts.** Create the external **Public beta**
  group with a public link limited to 1,000 testers. The review copy and
  published contact details are in [testflight-review.json](testflight-review.json).
  Add an eligible processed build, enter **What to Test**,
  and submit it for TestFlight App Review when Apple requests it. Select
  **Automatically notify testers**. After approval, invite the intended Apple
  Accounts by email or share the group's TestFlight public link. A public
  link can have a tester limit and can be disabled. On each phone, open the
  invitation in TestFlight, tap **Install** and enable **Automatic Updates**.
  [Apple's external testing guide](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/)

Verify launch with the Mac disconnected, an account save visible on a second
device, offline draft recovery and an in-place update on the target iPhones.

### Publish a native TestFlight update

Use the Mac signed in to the publishing Apple Developer account in Xcode.
Install the project's Bun version, Node 24, full Xcode and CocoaPods. From
`mobile/` in a clean commit, run `bun run ios:testflight --check` to verify
the checkout and local toolchain. Run **`bun run ios:testflight`** to archive,
verify and upload a Release build. For a signed local rehearsal, use
`bun run ios:testflight --archive-only`.

The command builds the committed mobile app and shared bridge in a temporary
directory. It checks the signed bundle and team identifier, universal links,
web credentials, bundled JavaScript and the workspace and authentication
origins embedded in the archived app. Releases use the origins in the committed
Expo configuration. The default signing team is
`7GT6EK8D4J`. Forks with their own app identity can set
`ELABORATING_IOS_TEAM_ID`. Each attempt keeps its archive, export outputs,
private log and release receipt in its own ignored `mobile/build/testflight/`
directory. Xcode manages upload build numbers. The receipt records the
archive build, public origins and source commit.

After Apple finishes processing the upload, verify its version and assigned
build number under **TestFlight → iOS Builds**. For each external
release, add the processed build to the external group, complete any review
Apple requests, and notify testers. The existing public link or email enrollment
continues to give testers access to subsequent approved builds in that group.
Phones with automatic updates enabled receive builds available to their group.
Builds are available for up to 90 days.
The installed app loads the hosted workbench, so compatible workbench updates
ship with the normal web release. Shell or native dependency changes need a
new TestFlight build. [TestFlight builds](https://appstoreconnect.apple.com/apps/6841778249/testflight)

The iOS configuration records the owner's existing export compliance declaration
for this build's encryption. Reassess that declaration if the app's use of
cryptography changes. [Apple's encryption declaration key](https://developer.apple.com/documentation/bundleresources/information-property-list/itsappusesnonexemptencryption)

## Run a development build

Use Bun 1.4.2 and a Node version supported by React Native 0.88, such as Node
24. Build from this directory. The web and mobile apps have independent Bun
lockfiles so Expo can use its required React version.
The mobile build also reads the repository's `shared/` directory. Keep it
beside `mobile/` in local and cloud build checkouts.

```sh
cd mobile
bun install --frozen-lockfile
bun run ios
# or, with the Android SDK and an emulator or device:
bun run android
```

The iOS command needs Xcode and CocoaPods. On a Mac that selects Command Line
Tools globally, prefix it with
`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`. The development
build connects to Metro. For an iOS Simulator installation that launches with
its JS bundled, use `bun run ios --configuration Release`. For Android use
`bun run android --variant release`. The initial workbench visit needs a
connection. The workbench manages subsequent caching and draft persistence.

## Workbench, identity and links

The default origin is `https://elaborat.ing`. For a staging or self-hosted
build set `ELABORATING_MOBILE_ORIGIN` to the HTTPS origin and
`ELABORATING_MOBILE_AUTH_ORIGIN` to the HTTPS origin of its Supabase project.
The native build binds WebKit and OS links to that workbench host. Regenerate
the native projects and rebuild when changing hosts.

The initial bundle ID and Android package are `ing.elaborat.mobile`.
`elaborating://projects/<project-id>/<file-path>` and
`elaborating://s/<share-token>` open content on the configured host.
Verified HTTPS links also handle the existing sign-in and recovery return paths.
The documented local project is available on its device, under
`elaborating://projects/6c0ca1a0-0000-4000-8000-000000000001`.

For signed builds, configure these public values on the matching web Worker
and deploy it through the repository's normal release flow.

| Worker variable | Value from the signed app |
| --- | --- |
| `MOBILE_APPLE_APP_ID` | Full application identifier from the signed entitlements, including the Apple prefix and bundle ID |
| `MOBILE_ANDROID_CERT_FINGERPRINTS` | Comma-separated SHA-256 certificate fingerprints for the distributed build |
| `MOBILE_ANDROID_PACKAGE` | Android application ID if different from `ing.elaborat.mobile` |

Check the host's `/.well-known/apple-app-site-association` and
`/.well-known/assetlinks.json`, then open a real link from another app on
each signed device. Use the Play app-signing certificate for a Play
distribution. Provider sign-in opens a system authentication session and
returns to the workbench through the verified HTTPS callback. On iOS,
system authentication sessions support this HTTPS return from iOS 17.4.
On iOS 16.4 through 17.3, use the workbench’s emailed code or password.
[Expo authentication session options](https://docs.expo.dev/versions/latest/sdk/webbrowser/#authsessionopenoptions)

### Android passkeys

The Android WebView enables WebAuthn through Credential Manager when the
device's WebView supports it. The Worker's asset links associate the
configured signing certificates with the relying-party site for credential
sharing. The build's manifest points to that site's association file.
[Android WebView authentication](https://developer.android.com/identity/sign-in/credential-manager-webview)

Keep the existing WebAuthn relying-party ID and HTTPS origin. For each
distributed Android signing certificate, add
`android:apk-key-hash:<digest>` to the project's WebAuthn relying-party
origins in `supabase/config.toml` and in Authentication → Passkeys on the
matching hosted project. The pinned Supabase CLI does not push these hosted
settings. The digest is the unpadded base64url encoding of the certificate's
32 SHA-256 fingerprint bytes. The Worker takes those same bytes as
colon-separated hex. Register a passkey in Settings, sign out and use it
to sign in on a signed device to verify the setup.
[Supabase passkey settings](https://supabase.com/docs/guides/auth/passkeys)

For internal distribution, link an Expo project owned by the publisher,
configure signing for this app and use the `preview` profile in
[eas.json](eas.json). The development and simulator profiles serve local
engineering. Signing, device registration and installing a release on physical
devices are separate from the simulator build.

## Verify changes

```sh
# from mobile/
bun run typecheck
bun run test
bun scripts/check-parity.ts --list
bun run check:deps
bun run export

# from the repository root
bun run build:browser-test
npx playwright install chromium webkit
npx playwright test --config=tests/mobile/playwright.config.ts
```

The [parity plan](../docs/mobile-parity.md) compares the architecture options
and defines the shared and native release gates. The [iPhone implementation
sequence](../docs/mobile-parity.md#implementation-sequence) lists the work
and its physical-device acceptance checks.

### Run a local guest preview

From the repository root, build a workbench for a device-local project. Pick an
unused loopback port for the placeholder backend. This keeps guest data in
the browser or app. Account and multi-device testing requires a configured
Supabase instance.

```sh
VITE_SUPABASE_URL=https://127.0.0.1:54999 bun run build:browser-test --outDir mobile/build/local-workbench
bunx --no-install vite preview --host 127.0.0.1 --port 8468 --outDir mobile/build/local-workbench
```

Open `http://127.0.0.1:8468` and choose **Start writing**. The installed
iPhone app uses a trusted HTTPS workbench as described below.

### Android system Back

Use a signed-out, disposable emulator with the Android app and matching
workbench. The shared browser tests exercise history traversal. Use the
system Back button or gesture on Android to check the installed app.

1. Choose **Start writing**, then `welcome.mdx`. Back should show the
   project's files and a second Back should show **Start writing**.
2. Visit the same project and note again. Tap the document's arrow,
   then use system Back. The list should appear once.
3. With the app still running on **Start writing**, open
   `elaborating://projects/6c0ca1a0-0000-4000-8000-000000000001/welcome.mdx`.
   The editor must appear without a reload. Use Back twice and check
   that you see Files, then **Start writing**.
4. With the app stopped, open the same link in a new task.
   Use Back to open Files, close it with the cross, then use Back twice.
   The final screen should offer **Start writing**. Back from there
   must not reopen the link.
5. On a phone, Back in fullscreen first restores the document controls.
   Back from a search result returns to Search. On a wide screen the
   sidebar is part of the workspace and costs no extra Back step.

The direct-link step requires the app and workbench to support the
optional `filesDestination` field on the active editor. Older installations
keep their existing system Back behaviour. UIKit owns the Swift stack.

### Test the installed candidate

Run the [Maestro flows](.maestro/README.md) on a dedicated device with the
shell pointed at an HTTPS staging build of the same web commit. This
exercises the native file finder before the web adapter reaches production.
For a local iOS Simulator, use a localhost certificate trusted by that
simulator and a production web build from the repository root. The Worker
can serve it on loopback using the certificate and key you created.

```sh
bun run build
bunx --no-install wrangler dev --ip 127.0.0.1 --port 8443 --local-protocol https \
  --https-cert-path "$SIM_TLS_CERT" --https-key-path "$SIM_TLS_KEY"
```

In a second terminal, build the simulator app with
`ELABORATING_MOBILE_ORIGIN=https://localhost:8443` set for **both**
prebuild and native compilation. Regenerate with `bunx --no-install expo
prebuild --platform ios` from this directory when switching back to the
hosted origin. Verified HTTPS associations are checked separately on a public
domain and a signed device. A cold install contacts the workbench before it
can prepare offline content.

## Validation record

December 11 C5 follow-up: the iOS WebView now supplies an adaptive native
background so UIKit's frosted header stays dark above a dark document. The
rendered-header regression fails before the correction and passes afterward
in Dark, Light and System modes, with both system appearances and cold
launches. Document/canvas full screen and both landscapes pass. Version
0.2.0 (3) is uploaded, processed and available in the internal **Personal
devices** TestFlight group. It uses the same C5 preview as the directly
installed build 2; production web is unchanged. The uploaded IPA's signature,
distribution profile, version and bundled JavaScript were verified. The
corrected header still needs the owner's physical-phone acceptance.
Back-swipe code is unchanged following the owner's report that it works.
See the [C5 record](../docs/c5-implementation.md) for remaining acceptance.

### December 5 mobile polish candidate

Version 0.2.0 uses UIKit navigation, a continuous project library, shared
project/document search and inline highlighted Source. The installed Release
was tested on a dedicated iPhone 16 Pro Max simulator running iOS 27.0, against
an HTTPS build of the matching workbench.

- The native navigation checks exercised cancelled and completed interactive
  back gestures, dirty-draft protection, keyboard dismissal, full screen,
  portrait, landscape and dark appearance.
- Password sign-in, filename search, inline editing, Save and reopening ran
  against the hosted backend. An independent API read verified the simulator's
  saved text and retained original content at revision 2. The synthetic QA
  project was archived; the existing Apple Review project was preserved.
- The root unit suite passed 1,950 tests with 13 skips. The native suite passed
  all 43 tests. TypeScript, lint, Expo dependency checks, both platform exports,
  chat-card regeneration and all seven first-paint bundle checks passed.
- The shipped 0.1 iPhone bridge passed all 22 compatibility journeys against
  the candidate workbench. Its archived tests have a narrow DOM-interaction
  patch for CodeMirror; the archived bridge code and exact-byte save assertions
  remain unchanged.
- Phone-browser coverage includes direct/warm email links, expired-link recovery,
  Source comments and selection, incoming-save reading continuity, search,
  insertion, native menu scoping, full screen and landscape. The final CI run
  supplies the complete browser and native-build release result.

The embedded projects page measured 266.6 kB gzip, just above its previous
266 kB limit. Its budget is now 280 kB, the prescribed 5% margin, to cover the
shared project/category metadata and search entry point. Other budgets are
unchanged. CodeMirror, Monaco, charts and compilers remain outside first paint.

No physical iPhone was available for this update. A real Proton Mail tap,
verified iOS universal-link dispatch, dictation/VoiceOver and an upgrade with
an existing device draft are distinct physical acceptance checks; simulator
results do not claim those checks passed.

On November 25, 2026, version 0.1.0 was built from the working tree based on
`3cc8b66` using Expo SDK 58, React Native 0.88.1 and Xcode 27.1. The iOS
Release build ran without Metro on an iPhone 16 simulator running iOS 18.6.
A separate release checkout applied the mobile changes to web commit
`609814c`. Its production web build, bundle budgets, phone-browser journeys
and project-loading checks passed with the current web implementation.

The integrated local release also includes the active web checkout’s file
history and private comment handoffs. All 62 phone-browser journeys passed
on iPhone WebKit and touch Chromium, including a passing journey on each
engine for every shared feature area. The 104 affected desktop browser
checks passed. Another 24 desktop preview and isolation checks passed.
The repository unit suite passed 1,843 tests, the native
suite passed 36, and the two affected Edge Functions passed 220. All seven
web first-paint budgets passed. The production web build and unsigned
iPhoneOS Release archive were rebuilt locally.

| Surface | Result |
| --- | --- |
| File actions and history | The compact explorer renamed and moved an unopened file, updated links, confirmed deletion, and closed inactive tabs while protecting unsaved text. On both phone engines a history restore created a new revision and kept the previous saves. |
| Offline conflict and incoming file link | A phone saved offline while a separate desktop edited the same file. Both copies survived reconnection, compare, Keep both and reopen. A link opened before its file arrived began displaying that file when sync delivered it. |
| Project transfer | A persistent phone browser profile imported a project ZIP, exported it in chunks and reimported it into a distinct project. Text line endings, Unicode, image bytes and empty folders survived the round trip. The Notion ZIP contained editable HTML for the embedded note and excluded an unrelated file. |
| Comment permissions and migration | All 43 migrations and 1,332 pgTAP assertions ran on an isolated local Supabase Postgres instance. A phone-sized test in both engines verified that only the owner sees the private answer to a link comment. |
| Installed iOS export | The updated Release opened the system share sheet for a valid 305-byte UTF-8 source filename. The exported name retained whole characters and the .mdx suffix in 254 bytes, and its 43 content bytes matched the saved note. Existing guest data survived the in-place installation. |
| Installed iOS file dialogs | An invalid filename kept the naming dialog open. Native Source and Files were unavailable while the dialog owned input. Returning to the original note restored both controls and preserved its exact saved bytes. [Installed regression](.maestro/ios-workspace-dialog.yaml) |
| Installed iOS project links | With JavaScript startup delayed by 900 ms, the original shell missed 3 of 3 links and the corrected shell opened all 6. The final Release displayed the linked note’s heading and prose at the first 3.2-second sample in all 12 launches, including cold, immediate, warm and successive links. The newer of two links won. [Installed link regression](.maestro/ios-startup-link.sh) |
| Cached document preview | An installed cold start exposed a blank document body for at least 30 seconds. The shared editor now subscribes during mount so it can receive the cached frame’s first ready message. A regression with a real isolated frame reproduced the failure on Chromium, Firefox and iPhone WebKit. All six repeated checks displayed the note and enabled editing after the fix. [Preview regression](../tests/browser/rendered-sandbox.spec.ts) |
| Installed app and hosted workbench | Opened the privacy page from native Tools, navigated back and deep-linked to the device-local welcome note. Export opened Save to Files and dismissing the chooser returned to the note. |
| Installed app and candidate workbench | Searched for the welcome note from a diagram using the native file finder. The source export opened the system share sheet. Its 992 bytes matched the seeded file exactly. |
| Offline local project | After the service worker took control, the staging HTTPS server was stopped. The app relaunched and rendered the welcome note from its local project. |
| Web editing and revision flow | Touch Chromium and WebKit exercised edit, save and reopen. A pending rendered edit blocked native navigation. A settled draft survived leaving and reopening the project. These journeys used the repository's test backend. |
| Comments across phone and desktop | WebKit and touch Chromium ran the iPhone comment controller and injected bridge against the candidate workbench. Each posted a selection comment, received a reply from an independent desktop browser session, replied back and revealed the same passage. The older shell's composer also posted successfully. These tests used a shared test backend. |
| Installed iOS Photos | On the simulator, the system photo picker imported a synthetic 200 × 120 image into a local drawing. After save and cold restart, the canvas displayed the same image. [Photos flow](.maestro/ios-photo-import.yaml) |
| Installed iOS source editing | On the iOS 18.6 simulator the Release app created a local note, typed through the native field, saved, restarted, showed the exact text in the rendered workbench and opened the full source tools. In a separate run an interrupted receipt survived an in-place binary upgrade, restored all 59 UTF-16 units, and saved. [Installed-app flows](.maestro/README.md) |
| Library and remote updates | Phone WebKit and touch Chromium searched, created and opened projects using the same test account. A foreground event caught up a revision written while the phone missed Realtime. Revoking membership stopped the private channel and kept only the previous local copy. |
| Drawing, diagram and Google Docs | Both phone engines drew and reopened a rectangle, compiled a D2 file and verified an editable DOCX from an unlisted note through the app’s export bridge. A disabled link stopped access. The DOCX was inspected locally. An import into a live Google account still requires device acceptance. |
| Installed iOS comment sheet | An iOS 18.6 simulator ran the Release shell against a synthetic HTTPS workbench. Maestro entered Unicode text with the keyboard, posted a comment and a reply, retried after a lost acknowledgement and opened More actions. The fixture received each message once. The posting controls stayed accessible with the keyboard open. [Reproduce the installed-app check](.maestro/README.md) |
| Android | The native targets were generated and the Android JavaScript bundle exported. An Android SDK was unavailable on this Mac. The Android compile job and signed-device OS interactions require their own results. |
| iPhone Release build | The previous unsigned arm64 archive was followed by the signed physical and store exports recorded below. The shell targets iOS 16.4 or later. |
| Hosted universal links | The production origin and Apple’s CDN serve the same signed identifier and routes. iOS opened an HTTPS project link in the installed app. [Physical acceptance](#december-2-production-iphone-acceptance) |
| Distribution | The personal-team development build was installed directly. Apple accepted the App Store Connect upload for private TestFlight testing. The build and device receipts are recorded below. |

### December 1 signed iPhone delivery

Xcode archived the Release shell from `6c820cb7dbcd4a6de9c8313aef6ddfe12c941dd7`. Its native application code and shared bridge sources match the integrated web candidate at `6e2df030d822b998df8a189d089f529d77e645e2`. The integration adds test module metadata and parity cases. The app uses the production HTTPS workbench. Device checks exercise the web revision served at the time of the check.

- The initial development-signed IPA installed and launched on a wired physical iPhone. Its signature omitted the associated domains. The replacement archive is version `0.1.0 (1)` with application identifier `7GT6EK8D4J.ing.elaborat.mobile`. Both the signature and embedded personal-team provisioning profile verified. The binary includes `applinks:elaborat.ing` and `webcredentials:elaborat.ing`.
- CoreDevice installed the replacement over the first build on an `iPhone15,2` running iOS 26.6.2 (23G90). The app installation path changed while its Documents, Library, Preferences and WebKit directory metadata remained intact. The replacement launched the signed-out home. Delivering the HTTPS sign-in route to the running app displayed its sign-in form. The custom link to the guest welcome note opened its text and embedded drawing. This was a same-build-number replacement. Unsaved draft recovery and a later TestFlight build upgrade still need physical acceptance.
- Xcode exported a separate App Store Connect IPA for the same bundle ID, version, build and personal team. Its distribution signature enables beta reporting, disables debugger attachment and includes both associated domains. The local IPA SHA-256 is `a25624c523e66dc8235009512a9a78f1cef9d9435c7850eca6813ae983d0b5b1`.
- Apple accepted version `0.1.0 (1)` on December 2 at 03:44 UTC and completed processing. After the owner’s encryption declaration, TestFlight showed “Ready to Submit” with 90 days remaining. This status allows internal distribution or submission for external beta review. At that check, the build had no tester group or invitations. The personal-team app record uses Apple ID `6841778249`, the bundle ID as its SKU, US English and Limited Access. [TestFlight builds](https://appstoreconnect.apple.com/apps/6841778249/testflight) · [Apple’s build statuses](https://developer.apple.com/help/app-store-connect/reference/app-uploads/app-build-statuses/)
- The original 22 iPhone WebKit journeys from the archived source passed against the browser-test build of web candidate `d64be33` under Node 24.8 on macOS.

### December 2 production iPhone acceptance

The physical tests used the signed Release build above on an `iPhone15,2` running iOS 26.6.2. Before the web update, iOS opened the guest welcome note from its custom URL scheme after the app was terminated. Both the heading and first callout were visible within 1.778 seconds. The tester also created a new note in the signed-out device-local workspace using the on-screen keyboard. These measurements include system dispatch and the time XCTest took to recognize the text.

The production association endpoint first returned verified JSON at 07:07:55 UTC. It listed the app’s signed identifier for `/projects/*`, `/s/*`, `/sign-in` and `/update-password`, and for `webcredentials`. Apple’s CDN served an identical copy at 07:13:24 UTC (SHA-256 `da11618d11706b48642874bc70720481edc1ef60a7027c25c59486b3291647bf`). [Production association file](https://elaborat.ing/.well-known/apple-app-site-association) · [Apple CDN copy](https://app-site-association.cdn-apple.com/a/v1/elaborat.ing)

After deployment, XCTest asked iOS to open the production HTTPS project URL with the app terminated. The app came to the foreground and displayed both the welcome heading and its callout within 2.262 seconds. Selecting **File actions → Source** on the new guest note exposed the native source editor. It accepted keyboard input, displayed “Draft on this device,” saved the text and displayed “Saved file.” A cold HTTPS reopen showed the saved phrase within 1.510 seconds. A second edit appeared in the native field within 4.713 seconds of opening the URL and also saved successfully.

Each timing is a single observation on the connected phone and includes the test interactions and checks. The physical sequence used iOS system URL dispatch and a device-local guest project. A Messages tap, desktop synchronization, airplane-mode editing, a deliberately slow unrelated asset and installing a later TestFlight build with an unsaved draft are still pending.

### Native interaction corrections and engineering checks

The December 11 owner feedback is tracked in
[the native corrections record](../docs/c5-native-corrections.md). The new
project destination and device controls must pass installed iPhone journeys
before that record is closed.

`bun run lint` in `mobile/` (or `bun run lint:mobile` at the repository root)
uses Expo SDK 58's ESLint configuration plus typed `no-floating-promises` and
`no-misused-promises` against the app's strict TypeScript project. CI runs it
in the mobile job after the pinned install. The web uses Oxlint and
TypeScript 7 instead. ESLint 9.39.5 and typescript-eslint 8.69.0 are installed
only for this app; the latter declares support for TypeScript 6.0.3, which the
app keeps.
