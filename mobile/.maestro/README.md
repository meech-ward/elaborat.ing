# Installed app smoke test

## Version 0.2 navigation and source

Use a dedicated, signed-out iPhone simulator with the 0.2 Release shell and
the matching HTTPS workbench. These flows exercise UIKit navigation, inline
highlighted source, keyboard dismissal, full screen, landscape and guarded
interactive back gestures. `native-gestures.yaml` edits the local starter note,
so use a disposable QA installation.

```sh
maestro --device "$DEVICE_ID" test mobile/.maestro/native-polish.yaml
maestro --device "$DEVICE_ID" test mobile/.maestro/native-gestures.yaml
maestro --device "$DEVICE_ID" test -e NOTE_BASENAME=PhoneSourceTrial01 mobile/.maestro/source-workspace.yaml
```

The source flow creates a note through **Manage files**, edits and saves in
the inline source view, terminates the app, and checks the reopened text and
**More tools** handoff. Use a fresh basename each time.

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
