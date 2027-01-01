# Installed app smoke test

## Version 0.2 navigation and source

Use a dedicated, signed-out iPhone simulator with the 0.2 Release shell and
the matching HTTPS workbench. These flows exercise UIKit navigation, inline
highlighted source, keyboard dismissal, full screen, landscape and guarded
interactive back gestures. `native-gestures.yaml` edits the local starter note,
so use a disposable QA installation.

```sh
xcrun simctl ui "$DEVICE_ID" appearance light
maestro --device "$DEVICE_ID" test mobile/.maestro/native-polish.yaml
mobile/scripts/check-native-navigation.sh "$DEVICE_ID"
maestro --device "$DEVICE_ID" test -e NOTE_BASENAME=PhoneSourceTrial01 mobile/.maestro/source-workspace.yaml
```

The source flow creates a note through **Manage files**, edits and saves in
the inline source view, terminates the app, and checks the reopened text and
**More tools** handoff. Use a fresh basename each time.

The navigation script uses public XCTest drag APIs to check cancelled and
completed UIKit transitions, dirty-draft protection, and one-step return after
Source/Rendered switches. It also checks the Projects → project files → document
hierarchy, retained project search, native menus, fixed device-edge controls,
and repeated vertical drags without opening the keyboard. Use a clean,
disposable guest welcome note: the test
edits and saves it. The result directory contains an `.xcresult` bundle.
Each XCTest journey opens its own cold navigation session in portrait. The
runner uses local ad-hoc simulator signing; it does not need a development
team or alter app distribution signing. Document and canvas Focus checks
capture normal/fullscreen states in portrait and both landscape directions,
verify the exit stays in the same position, and check hidden controls are
absent from the accessibility tree.
The appearance journey changes Dark, Light and System through the real
Settings controls, checks the native header's rendered brightness, then
checks each mode again after a cold launch. The standard run expects the
simulator's system appearance to be Light. To verify the opposite system
setting, select Dark on the simulator and set `C5_SYSTEM_APPEARANCE=dark`
in the XCTest scheme's test environment before running
`GestureTests/testDocumentAppearance`. Restore the simulator setting afterward.
The XCTest suite also audits the document and a filled native comment sheet
with Apple's accessibility audit API, checks that comment controls fit above
the keyboard, and reopens the retained reply. Serve `fixtures/c5-comments.html`
at `/s/c5-comments.html` on the same local HTTPS origin before running the suite.
Serve `fixtures/c5-library.html` at `/s/c5-library.html` for the isolated native
Projects search/category/menu journey. It publishes synthetic project names
through the real library interface; it does not validate account access or sync.
One narrowly matched Dynamic Type warning for `comment-composer` is retained
as an attachment rather than failing the audit: React Native scales its font
directly, and the installed SE was measured at 17pt normally and 60.707pt at
the largest accessibility size. Actual large-text layout still has its own
bounds and screenshot checks; this exception does not certify VoiceOver.
Newer WebKit runtimes expose `aria-pressed` controls as switches; XCTest looks
up these controls by label across element types. When changing the hosted
candidate, accept **Update ready** or refresh the disposable installation's
service worker before checking it. Relaunching alone may still load the
previous cached workbench; verify the loaded entry asset against the build.
Maestro's coordinate swipes also failed in Apple Settings on the iOS 18.6
simulator, so `native-gestures.yaml` is a diagnostic alternative, not the
acceptance gate.

The C5 installed checks use the matching candidate workbench:

```sh
maestro --device "$DEVICE_ID" test mobile/.maestro/c5-presentation.yaml mobile/.maestro/c5-canvas.yaml
maestro --device "$DEVICE_ID" test mobile/.maestro/c5-warm-links.yaml
maestro --device "$DEVICE_ID" test mobile/.maestro/c5-keyboard.yaml
maestro --device "$DEVICE_ID" test mobile/.maestro/c5-comments.yaml
```

The comment check serves `fixtures/c5-comments.html` at `/s/c5-comments.html`
on a local HTTPS test origin. It exercises real native keyboard, dismissal,
rotation, exact draft retention and retry; it does not establish server-side
authorization. Unlock foldable emulators after changing their closed/open state.
The comment journey reopens the keyboard in both landscape directions before
posting, then returns to portrait to type and retry a reply. Run it at normal
and largest system text sizes. Inspect the screenshots as well as the result:
a partially clipped button can still satisfy an accessibility visibility check.

## Earlier shell compatibility

The older flows below exercise the 0.1 shell's bottom toolbar and native source
sheet. Keep them for compatibility testing with older installed releases;
their control labels do not match the 0.2 navigation bar. The shared browser
suite continues to cover both capability paths.

Install the release build on a dedicated, signed-out iOS simulator or Android emulator with a network connection. Use Maestro CLI 2.12.1. From the repository root, set `DEVICE_ID` to the simulator UDID or emulator serial and run

```sh
maestro --device "$DEVICE_ID" test -e WORKSPACE_ORIGIN=https://elaborat.ing mobile/.maestro/workspace.yaml
```

For a self-hosted build, pass its configured HTTPS origin. The flow opens the privacy page from the native Tools sheet, checks Back, and follows a custom link to the guest project's welcome note. It reads the file list and preserves existing app data. This uses the installed binary and the web deployment it points to.

To check iOS link delivery during startup, run `mobile/.maestro/ios-startup-link.sh "$DEVICE_ID"` with Maestro on your path and the signed-out guest welcome note available. The script checks a cold launch, two immediate links, two different links in quick succession, and a warm link. The operating system delivers the links before Maestro checks the workspace.

To exercise the native file switcher and source export, install a candidate pointing to a deployment of the same checkout. Run the following on an English-language test device with the default guest project.

```sh
maestro --device "$DEVICE_ID" test mobile/.maestro/file-workflow.yaml
```

The flow opens a diagram, filters project files for the welcome note, selects it, exports its source, and dismisses the system share sheet.

For a cold offline check, use a dedicated staging server. Open the seeded project online and let the workbench finish caching. Stop that server, run `maestro --device "$DEVICE_ID" test mobile/.maestro/offline-reopen.yaml`, then restart the server. The flow terminates the app and reads the starter note on relaunch.

## Native iPhone comment controls

The [native comments flow](native-comments.yaml) opens the installed React Native editor for a quoted passage, posts Unicode text, and retries a reply after its acknowledgement is lost. The [local fixture](fixtures/comment-workbench.html) verifies that both exact bodies arrived once, then receives the handoff to the full discussion. Its synthetic session exercises the native boundary independently of account sign-in and server comment permissions.

Build a simulator Release with `ELABORATING_MOBILE_ORIGIN=https://localhost:8465` during Expo prebuild and compilation. Trust the staging certificate on that simulator as described in the [mobile README](../README.md#test-the-installed-candidate). From the repository root, serve the fixture with the paths to the matching localhost certificate and key in `SIM_TLS_CERT` and `SIM_TLS_KEY`.

```sh
bun -e '
const html = Bun.file("mobile/.maestro/fixtures/comment-workbench.html")
Bun.serve({
  hostname: "127.0.0.1", port: 8465,
  tls: { cert: Bun.file(process.env.SIM_TLS_CERT), key: Bun.file(process.env.SIM_TLS_KEY) },
  fetch: () => new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } })
})'
```

In another terminal, run `maestro --device "$DEVICE_ID" test mobile/.maestro/native-comments.yaml`. Verify the signed-in passage selection and desktop reply separately with the same workbench revision on an iPhone.

## File dialogs and native controls

Open the signed-out guest project’s welcome.mdx on the installed iPhone.
Run `maestro --device "$DEVICE_ID" test mobile/.maestro/ios-workspace-dialog.yaml`.
The flow submits an invalid filename and checks that the native Source and
Files buttons stay unavailable until the dialog closes. It then reopens the
same welcome note without saving a new file.

## Import an iPhone photo

Add the [synthetic coast chart](fixtures/coast-chart.png) to Photos on the dedicated test iPhone. For a simulator, use `xcrun simctl addmedia "$DEVICE_ID" mobile/.maestro/fixtures/coast-chart.png`. When the iOS photo chooser is open, `maestro --device "$DEVICE_ID" hierarchy` shows the chart's exact photo label with its date and time. Set `PHOTO_LABEL` to that value.

```sh
maestro --device "$DEVICE_ID" test -e DRAWING_BASENAME=CoastPickerTrial01 -e "PHOTO_LABEL=$PHOTO_LABEL" mobile/.maestro/ios-photo-import.yaml
```

The [photo flow](ios-photo-import.yaml) creates a local drawing, chooses the 200 × 120 chart through Photo Library, inserts it, saves and reopens it after a full restart. The final screenshot should show the teal and gold chart in the center of the drawing. Use a fresh drawing basename on subsequent runs.
