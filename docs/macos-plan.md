# Native Mac app proposal

**Status, November 25, 2026.** Parked for a future decision. The iPhone has
a local Release build. The repository has a desktop web app and an installable
PWA. The native Mac app described here is a proposal. [iPhone validation record](../mobile/README.md#validation-record)

## Recommended design

Build a macOS target in SwiftUI. Use AppKit for platform controls such as a
source text view and file panels. Embed the existing rich editor in the
document pane using Apple's system WebKit. This gives the Mac its own
window, menu and keyboard behavior while preserving the file that someone
on iPhone or the web will open. On macOS 26 and later, SwiftUI offers
`WebView` and `WebPage`. If earlier Macs are in scope, host `WKWebView`
with `NSViewRepresentable`. Choose the minimum macOS version when work resumes.
[Apple’s Mac target guidance](https://developer.apple.com/documentation/xcode/configuring-a-multiplatform-app-target) · [WebKit for SwiftUI](https://developer.apple.com/documentation/webkit/webkit-for-swiftui)

| What the person does | Mac implementation | Shared behavior |
| --- | --- | --- |
| Opens a project link or finds a file | SwiftUI project library, sidebar and windows keyed by project and file identity. Bring the matching window forward when it is already open. | Resolve the route under the current account, enforce access and protect pending edits. |
| Edits a note, drawing or diagram | WebKit document pane for rendered and split views. Offer full Monaco source tools. An optional native source view could use AppKit’s `NSTextView` and TextKit 2. | Preserve Markdown and MDX source, custom component isolation, Excalidraw scenes and D2 layouts. Both source inputs use the same buffer, undo and save operations. |
| Reveals a comment or restores a revision | SwiftUI comment and history inspectors. Send commands to the focused document window. | The editor maps a selected passage to its saved revision. Existing operations check posting and restore permissions and create revisions. |
| Saves or exports | Route ⌘S to the focused editor. Use system open and save panels, drag and drop from Finder, and the system share picker. | Keep drafts, retry IDs, revision checks and conflicts in the workbench. Use the same export bytes for editable Google Docs DOCX, Notion HTML ZIP and project ZIP. |

[SwiftUI windows](https://developer.apple.com/documentation/swiftui/environmentvalues/openwindow) · [Menus and focus](https://developer.apple.com/documentation/swiftui/building-and-customizing-the-menu-bar-with-swiftui) · [TextKit](https://developer.apple.com/videos/play/wwdc2022/10090/)

## What the web app would need

The iPhone currently hosts the deployed workbench. For the Mac, extract an
editor entry point that can open directly inside a native document window.
Build on the existing source, library and comment contracts. Give the host a
small, versioned set of operations for opening a file, saving, revealing a
comment and exporting. Report the active file, revision, available actions
and unsaved state so the Mac can enable the right menu items. Only the
trusted workbench may call native operations. User-authored MDX stays in its
isolated frame. [Existing contracts](../shared/) · [iPhone design](mobile-parity.md#why-the-iphone-app-shares-the-workbench)

Use one workbench account session and its existing draft and sync machinery
within the installed app. Updates to shared editors follow the web release
flow. New Mac capabilities follow the native release cycle. Extend the
existing parity checks to exercise candidate web changes against the current
and oldest supported Mac builds, including the shared workflow when a native
capability is unavailable. [Parity release procedure](mobile-parity.md#how-a-change-ships)

Opening a synced project, opening the Mac’s device-local guest project, and
importing a Finder file are distinct actions. The first version can import
files the person chooses and export copies. Editing an original file in
place, or keeping an entire Finder folder synchronized, would require a
separate decision about file identity, external changes and conflicts.

## Alternatives and when to revisit them

| Option | When it fits |
| --- | --- |
| Install the existing PWA | The goal is a standalone window for today’s desktop workbench. Safari’s **File → Add to Dock** provides a baseline on macOS Sonoma or later. [Apple’s guide](https://support.apple.com/en-us/104996) |
| React Native macOS | Reconsider if reusing a substantial set of iPhone-native screens becomes the priority. Today much of the reusable code is already in the workbench. [React Native macOS](https://microsoft.github.io/react-native-macos/) |
| Tauri | Reconsider if sharing one desktop shell across Windows and Mac becomes a firm requirement. It uses the system WebKit on Mac and WebView2 on Windows. [Tauri webviews](https://v2.tauri.app/reference/webview-versions/) |
| Electron | Considered for a common Chromium runtime across desktop platforms. The product owner ruled it out for the native Mac app. |
| Rebuild every editor in Swift | Revisit an individual surface if there is a measured Mac input or accessibility problem. A replacement must reproduce source, undo, comment anchors and existing files before taking over. |

## First local milestone

1. Build a local Mac app that opens a project link into a native window and
   shows the actual MDX heading and body. Repeat from a cold launch and with
   an unsaved edit in another window.
2. Edit a prepared project offline, quit, relaunch and read the exact draft.
   Reconnect and verify the saved source from the web. Repeat with a
   concurrent web edit and check that the existing conflict flow preserves
   both versions. With two Mac windows open, verify which file ⌘S saves.
3. Select a passage on iPhone, post a comment, reply in the Mac inspector
   and reveal the same passage on both devices. Check read-only access.
   Export the note to a Finder destination and compare its contents with
   the desktop web export.

These are acceptance criteria for a future installed Mac build. Testing
the iPhone leg on physical hardware also requires a signed iPhone build.
