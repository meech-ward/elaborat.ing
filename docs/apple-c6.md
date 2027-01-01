# C6.3 on iPhone and iPad

This record covers Swift 0.3.0 (6) and its hosted editor. See the
[internal TestFlight upload and checks](apple-delivery.md#swift-build-6-for-internal-testing)
for the source revisions and the scope of the upgrade test.
The development branch is `codex/c6-ios`. Read this together with
[Apple delivery](apple-delivery.md) and [shared behaviour](mobile-parity.md).

The [local review follow-up](apple-review-73.md) describes changes after build 6. They have not shipped.

## What to review

The table covers all 80 C6.3 frames, preserving the storyboard’s numbering. The guest app runs disconnected
with the matching editor bundled. Real accounts use the hosted workbench.
Verify that host separately before distributing the binary. In particular
a cached older workbench can expose the earlier menus, login and canvas.
The new host advertises optional capabilities. Older iOS and Expo hosts
must still be able to open files and use their current commands.

| Screens | Behaviour to verify | Ownership and remaining work |
| --- | --- | --- |
| P1–P11 | The title opens a category menu. Search expands in place. Switch between Projects and All files. Scroll beyond the first 24 rows. Long-press for Favourites. Sort beside the list and compose from the lower corner. | UIKit owns the list, dock and title. The workspace supplies scoped pages and search results. Favourites, recent visits and file edit order stay with this account and origin on this device. Unknown edit dates are not fabricated. Guest search still has a separate local route. |
| A1–A3, A5, A10–A11 | Continue with the available identity methods, authenticate by email or use the local project. Return through a workspace link. | SwiftUI presents the entry and email flow. The account service determines available providers. The web account flow still handles registration and password entry. A legacy workspace warns before moving local work during sign-in. The new path requires a deliberate account transfer. Verify real passkeys, fresh links and provider callbacks in a signed build. |
| A6–A9, A12–A13 | Account and display settings, project invitations and recovery are distinct. Restore to a chosen path in the original project. | Invitation data supplies project and role. No inviter identity is invented. Deleted files are scoped to the current project. Existing paths are protected. File history is append-only. Never substitute whole-project destruction for Delete Forever on a file. A13 requires a separate server retention decision. |
| F1–F4, F6–F14 | Open a project, then a folder and file. Back returns to the originating list with the query and scroll position. Hold a file for rename, move, duplicate and delete. Check permissions after switching accounts. | Navigation, search, row actions, access and creation are native. Files imports UTF-8 documents in supported formats with bounded batch sizes. The shared store owns edits and sync. A confirmed save updates edit order for notes, diagrams and drawings. |
| F5 | Open the offline status sheet. Check cached content, drafts and images. When incomplete, request the remaining project content and wait for verification. | The size is measured locally. Remote transfer size is unavailable. The shared store can prepare files progressively. Closing the sheet does not cancel a shared sync. There is no destructive eviction action for a pending draft. |
| D1–D8, D10–D15 | Tap to edit. Scroll under the top bar. Switch rendering in place, then go Back once. Insert assets, edit source, rotate while typing and restore controls after dismissing the keyboard. | UIKit owns the navigation bar, title, menus, insert picker, fullscreen and dock. The editor owns text, selections, formatting, links, syntax highlighting and undo history. The single scrolling document stays mounted. Landscape moves the dock to the side. No view switch pushes a new controller. |
| S1–S5 | Open and reply to a thread. When a quote loses its location, start Attach to new text and cancel. Try a new target. Share a copy or manage project access. | The native discussion delegates placement to the editor. Only an eligible thread can begin reattachment. Opening the picker never writes an anchor. Complex thread management and file export still use shared services. |
| G1–G7 | Start with Hand and a fitted scene. Hold Shape, reuse a tool, change style, duplicate, delete, undo and redo. Fullscreen leaves only the exit button at the same position. | UIKit controls target a specific mounted canvas and selection. Excalidraw owns the scene, history and advanced properties. Deliberate zoom is preserved. |
| M1–M6 | Inspect a generated diagram, open an embedded D2 diagram, edit source and keep a draft. Return to the originating paragraph. | The generated canvas is pan-only. The embedded viewer and D2 editor use the shared renderer within the iOS host. An existing open diagram, changed source or lost permission blocks a conflicting write. Done keeps a local draft. |
| R1–R7 | Inspect save status in the title, retry, compare conflicting copies and browse earlier versions. | Keep both leads the conflict choices. The native version list requests the exact file and revision. The shared comparison independently checks identity and current state. Selecting a version cannot restore it. Verify two-account conflicts, live history, sync retry and revoked access on the hosted environment. |
| W1–W4 | Rotate a phone while reading and editing. Resize an iPad across the sidebar breakpoint. On Duo change displays with an open draft. | The iPad keeps the editor in the detail column. Hinge and obstruction bounds come from UIKit. The optional download Live Activity is outside core acceptance. No simulated island or home gesture interception ships. |

## Evidence and release checks

The independent Swift review used the house Swift style guide. Follow-up
fixes covered cross-window transfer, stale permissions and selections,
history while typing, diagram departure, accessibility and version-list
lifetime. Use the repository QA scripts and journeys in
[apple/README.md](../apple/README.md). The scope of each check matters.

- Across this pass, 46 distinct UI tests passed on at least one simulator.
  This is the union of focused runs with Xcode 27.1 and 27.3 on iOS 27.3.
  The external keyboard limitations below still apply.
- Simulator cases use generated local data and isolated QA fixtures.
  A 77-project library exercises continuous loading, favourites, category
  switching and file search. Version selection verifies the compare request.
  It does not mutate a hosted file.
- Light and dark iPhone checks cover hierarchy, filtering, source, reading,
  landscape, fullscreen, keyboard restoration, drawing tools and D2 drafts.
  iPad Pro and iPad mini checks cover the sidebar and a draft across rotation.
- The iPhone accessibility audit surfaced a small tap area, the pronunciation
  of the brand and low contrast on the sign-in description. After fixes the
  unfiltered audits passed on sign-in, files, rendered text and source.
  Canceling and completing an edge swipe both preserved the correct draft.
  Saving with the software keyboard open survived a cold launch.
- On Xcode 27.3 and iOS 27.3 the Duo passed all three hinge journeys.
  The first draft run found a two-point overlap. The editor now reserves
  space for the 52-point controls and a gap. The rerun saved and reopened
  the original draft after the display changes. A half-open device uses
  one unobstructed pane. iOS controls the timing of the home indicator.
- A separate iPhone 16 Pro Max restored an interrupted legacy source edit.
  After deferring the prompt, it recovered the newest local version. The
  draft survived another launch before saving. The old pending receipt
  was cleared. This test uses the legacy journal writer in the guest.
- The unsigned device Release build, disconnected simulator guest,
  Swift format, 27 Swift package tests and bridge sample passed with Xcode
  27.3. The shared suite passed 2,012 tests and skipped 13. TypeScript
  checking and ESLint passed. These counts exclude UI automation.
- All eight release-verifier tests passed. The public host and Apple CDN
  association files and the original Swift workbench marker passed the
  read-only host check. That marker predates C6.3. It cannot verify the new
  editor capabilities or a real authentication ceremony.
- The external keyboard test is still open. On iPad mini the native name
  field produced “StartingOne” after Command-A and typing “One”. That
  control passed on iPhone and Duo. Source did not consistently receive
  Command-B or redo. A separate disposable guest observed normal typing
  but no Command-A or Command-B reaching the editor in a failed run.
  Verify select, bold twice, italic, undo, redo and save on a physical
  keyboard. Software keyboard and touch formatting checks passed.
- The release run subsequently checked the updated preview against all
  five supported iPhone bridges and preserved a build 5 simulator draft
  across the build 6 install. Before wider rollout, repeat the upgrade
  through TestFlight and finish the account and hardware checks above.
