# Web work after iOS build 7

## Before the next web deployment

The [build 7 release](apple-delivery.md#swift-build-7-for-internal-testing)
updated the shared database and `share` function, then the mobile preview
from `94cb21bc`. The older notes below describe the build 6 baseline.
Do not deploy the unmodified backend from `17b8f13f` or `1f2493ec`.
Deployment publishes functions before checking database history. An old
function would restore the previous invitation behavior and the migration
step would then reject the two missing versions.

- Carry across migrations `20261231002014` and `20261231032222`, both
  corresponding schema files, the share handler, its entry point and tests
  from `94cb21bc`. Preserve the staging origin and new-account invitation
  restriction when integrating with staging.
- When promoting staging, six pending migrations from 28–30 December
  predate those two live versions. Review the exact allowlist in the local
  staging patch and run both upgrade directions on a disposable database.
  Keep the checks that reject unknown gaps and remote-only versions.
- Two alternative patches are beside the build 7 IPA in the local
  `apple/build/exports/Elaborating-0.3.0-7-94cb21bc/` directory.
  Use `membership-staging-1f2493ec.patch` for staging or
  `membership-backend.patch` for main at `17b8f13f`. Use only one.
  Check the target revision and run `git apply --check` first. Neither
  patch was pushed or applied to a shared branch. The main-only patch
  does not include the staging migration allowlist.

## Build 6 design baseline

Start with the current web app. The first deliverable is a short gap report
with a failing example or a passing test for each proposed change. The first
implementation to consider is **Focus and text sizing**. It is small, visible
and independent of account data. Keep the mobile preview running at its
verified revision during this work.

## Local review after the build 6 snapshot

The [native review follow-up](apple-review-73.md) is a separate local
change set. Compare `8363f80a..8b716ea2` for the shared code. The first
commit (`4eb6c898`) covers email invitations, the role dialog and the
backend. The second (`8b716ea2`) covers the account, role, departure and
file-link contracts. Reconcile both with current main before release.
The build 7 release above covers the membership migrations and share function.
The [second pass](apple-review-78.md) starts at `faece25c`. Bring over
the conditional role RPC before enabling the new dialog and workbench.
Keep the insert-only invitation path. Include the optional comment expiry
signal and a new file command key on every failed attempt. Review the
[release order](apple-review-73.md#coordinated-release-after-review)
together with the [remaining checks](apple-review-78.md#release-checks).
Include the [follow-up after 927d6659](apple-review-82.md). The share
service and clients must handle a lost recorder response, including
an older HTTP 500 body. Never fill a missing role stamp from a new read.

## Where the code lives

| Reference | What it establishes |
| --- | --- |
| `17b8f13f` | Observed `origin/main` on 29 December 2026 UTC. Fetch again before starting. A Git revision alone does not establish the deployment on production. |
| `944e5cef` | Common ancestor at review time. Use three-way comparisons from here. |
| `codex/c6-ios` | Local reference branch. Contains Swift, the shared editor, tests and the [Apple record](apple-delivery.md#swift-build-6-for-internal-testing). Do not assume it exists on origin. |
| `81075c9e` → `8ac31916` | Previous and current mobile preview sources. This narrower range changes 49 paths under `src/`. |
| `66b01716` → `7f515ccb` | Swift builds 5 and 6. Build 6 uses the hosted editor from `8ac31916`. Test-only follow-up `9521eb03` stabilizes the final wrapped line check. |

The full change from the common ancestor to the preview touches 113 paths
under `src/`. Main had 290 commits absent from the preview. A dry merge
reported 42 conflicting paths, including the editor, live sync, history,
drawing geometry, moves and suggestions. A clean merge of an individual file
can still overwrite a newer interaction. **Do not merge this branch into
main wholesale or publish its build as the website.**

Read the target branch's `AGENTS.md` and its required reading, including
`docs/progressive-loading.md`. Keep the existing checkout and its uncommitted
work intact. An example from a repository with the local reference branch.

```sh
git fetch origin main
git rev-parse --verify 'codex/c6-ios^{commit}'
git rev-parse --verify '8ac31916^{commit}'
git merge-base origin/main 8ac31916
git worktree add -b web/c6-review ../elaborating-web-review origin/main
cd ../elaborating-web-review
git show codex/c6-ios:docs/web-handoff.md
git diff --stat origin/main...8ac31916 -- src shared tests
git diff --stat 8ac31916...origin/main -- src shared tests
git show 5921bf4d -- src tests/browser
```

Use an unused branch and directory. If the reference is absent, get the
branch from the source checkout first. Compare both sides of a specific file
with `git diff 944e5cef 8ac31916 -- <path>` and
`git diff 944e5cef origin/main -- <path>`. Recompute the base and the
conflict list if the tips change. `git merge-tree --write-tree --name-only
--no-messages origin/main 8ac31916` emits a tree ID before the filenames
and returns 1 when it finds conflicts. It leaves the checkout alone.

## What to keep from main

Main already has nested categories (#42), open-at-fit (#40), reading controls
(#47), search and draft retention (#44), keeping both versions (#43), live
notes and reviews (#55 and #56), typed-save fixes (#54), indexing (#58),
writing polish (#59) and links that follow moved files (#60). Treat these as
regression cases. Test them on the fetched target before proposing replacements.
For example, moving a linked file during an edit must preserve the draft,
selection and link destination. For a conflict, verify both copies by reading
them back. Matching button labels alone cannot prove either result.

## Browser review in priority order

These P numbers refer to the original production checklist. C6 storyboard
screen numbers are a separate system. The [C6.3 record](apple-c6.md) maps
the native screens. Each row below is a check to make on current main.
Mark it **already covered**, **gap reproduced**, **native only** or
**decision needed**. Link the test or capture, record the actual result
and list any proposed change. Implement only confirmed, approved gaps.

| Order and scope | Where to compare | Expected result |
| --- | --- | --- |
| 1 · Focus and reading, P03–P05 | `5921bf4d`, `workbench/WorkspaceWorkbench.tsx`, `workbench.css`, `src/lib/readingScroll.ts`, `src/preview/preview-entry.tsx` | On desktop the control belongs to the editing pane. Open and close side panels, enter Focus, then exit without losing scroll. On a narrow screen ordinary scrolling hides just the top controls, scrolling back restores them. The first heading is reachable, the last line clears the keyboard and controls stay fixed. Fullscreen leaves a single exit at the same position for notes and canvases. Browser chrome is controlled by the browser. |
| 2 · Editing, P08–P11 | `rendered/RenderedEditor.tsx`, `source/{SourceEditor,TouchSourceEditor}.tsx`, `src/preview/{fluidEditor,linkActions}.ts`, `src/preview/fluid.css` | Tap to edit, drag to scroll without summoning a keyboard. Remove enclosing blue block outlines while preserving the caret, selection, comments and visible keyboard focus. Check syntax, logical line numbers, wrapping, exact Markdown, selection, undo and redo across a view switch. Preserve desktop Monaco and CodeMirror on touch. Open and edit links explicitly. Return to the same draft after a link or move. |
| 3 · Drawings and diagrams, P05, P07 | `drawings/{DrawingCanvas,CanvasControls}.tsx`, `drawings/canvasView.ts`, `rendered/ResourceViewer.tsx`, `workbench/{DiagramView,DrawingView}.tsx` | Keep main's fit calculation. Check wide and tall scenes, resizing after manual pan, explicit Fit and the initial Hand tool on touch. One gesture must not move a shape by accident. Provide reachable history, shape choice and an alternative to holding. Fullscreen hides tools, Fit and panels. Generated D2 has pan and Source, no drawing palette. Check embedded drafts and return position. |
| 4 · Navigation and actions, P01, P14–P16 | `projects/{ProjectList,ProjectPage,SearchPage}.tsx`, `navigation/useFileLocation.ts`, `workbench/{navigationTabs,useFileMoves,useFileDeletes}.ts` | Preserve folder, scroll and query on Back. Mode switches, resizing and Focus must not add history entries. Test nested categories, search, more than 24 results, file moves, read-only viewing, commenting, sharing and disabled actions. Use distinct named view, Fit and fullscreen controls. Keep desktop navigation and keyboard shortcuts. |
| 5 · Data safety, P12–P14 | `comments/commentSubmissions.ts`, `suggestions/`, `file-history/`, `project-storage/{sync,localProject,fileStore}.ts`, `workbench/{WorkspaceSession,ConflictBanner}.tsx` | Type during a pending save. Test offline reopen, failed retry, another user's revision, Keep both, version preview without restoring, explicit restore and access loss. Verify detached quotes, cancel and reattach, reply drafts and comments on drawings. Do not drop a later edit, move a draft between accounts or silently upload an unsaved edit. |
| Every slice · P16, P18, P20 | `design-system/ui/`, appearance settings, `src/preview/`, browser and mobile tests | Capture desktop and narrow touch layouts in light and dark. Check 200% text, keyboard navigation, focus return, accessible names, reduced motion, contrast and actual screen-reader output. Check both landscape directions and resized split panes. Document untested devices separately. |

Paths starting with a feature directory are under `src/features/`.
For every editor change also test the untouched browser with no host present.

## Keep native integration separate

The deployed mobile preview is a shared web app used by multiple installed
clients. A normal desktop browser has no Swift host. At the reference main
revision there is no `apple/` target, the web entry lacks the
`elaborating-apple-workbench` marker and the compatibility manifest lists
only build 1. Deploying main to the preview could break installed clients.
Do not add the marker by itself. A marker does not implement the bridge.

- For a browser-only fix, leave `apple/`, native toolbars, release numbers,
  device geometry, associated domains and deployment configuration alone.
  The new sign-in sheet, title menu, native back stack, keyboard layout,
  bottom dock and shape palette are iOS references. Desktop does not need a
  copy of those controls. Do not suppress browser gestures or system UI.
- If reconciling the shared host is separately in scope, trace
  `apple/App/Workspace.js` through `workbench/nativeChrome.ts`,
  `projects/{appleLibrary,mobileLibrary}.ts`, `drawings/appleCanvas.ts` and
  `shared/{commentContract,libraryContract,mobileChrome,projectBrowser}.ts`.
  Keep web fallbacks available until the host advertises the corresponding
  capability. Verify that stale file, revision, account and panel actions
  do nothing. See `e31f6dba`, `24514f21`, `aea62f5e`, `a041450c`,
  `ee621f2b`, `179d1f18` and `8ac31916` for the sequence.
- **Guest data is a product decision.** For `data-native-library="1"`,
  sign-in leaves local work on the device until explicit `import-local`.
  Importing a saved file must not publish a newer unsaved draft before Save.
  Compare `projects/ProjectList.tsx` with the target branch's ordinary
  signed-in transfer. Preserve existing browser behavior unless a change
  is approved. Test both paths with disposable data.
- Avoid importing old generated chat-card assets or the function bundle
  from this branch. Follow main's generation and consistency checks if a
  relevant source changes. Keep database migrations, email templates,
  auth configuration, worker deployment and distribution out of this task.
  Service dependencies and hardware limits are listed in [C6.3](apple-c6.md).

## Verification and delivery

Use the target branch's versions and CI steps. At the recorded main tip,
run from a fresh worktree with the repository's Bun and Node versions.
Use Playwright's pinned browsers. Example for the first comparison.

```sh
bun install --frozen-lockfile
bun run build
bun run typecheck && bun run lint && bun run test
bun run build:browser-test && bun run build:harness && bun run build:next-version
npx playwright test tests/browser/focus.spec.ts tests/browser/assistant.spec.ts tests/browser/comments-drawings.spec.ts
```

In `tests/browser/`, add the relevant specs from `rendered-switching`,
`rendered-touch`, `rendered-links`, `source-update-continuity`,
`drawing-editing`, `local-project`, `file-history`, `conflict-choices`,
`conflicts` and `offline`. Run the full Chromium and Firefox suites and
the target CI bundle checks before proposing integration. Check a previous
service worker updating to the candidate with an unsaved local note. Save,
disconnect and reopen. Verify source bytes and the saved revision.

For a shared-host candidate, use the C6 versions of the compatibility
fixtures and the matching `mobile/parity.json` checks. First confirm the
required Git objects, including the commits in
`mobile/supported-iphone-builds.json` and `9521eb03`, are accessible in CI.
A shallow or squashed history alone will not supply them. The phone suite
includes `tests/mobile/{apple-workbench,c5-documents,c5-canvas,source}.spec.ts`.
From the candidate checkout after building its browser test assets.

```sh
(cd mobile && bun install --frozen-lockfile)
bun mobile/scripts/check-parity.ts
export PLAYWRIGHT_JSON_OUTPUT_FILE="$(mktemp)"
npx playwright test --config=tests/mobile/playwright.config.ts --reporter=line,json
bun mobile/scripts/check-parity.ts --phone-results "$PLAYWRIGHT_JSON_OUTPUT_FILE"
bash mobile/scripts/check-supported-iphones.sh
```

Require checks for builds 1, 3, 4, 5 and 6 if the mobile preview will
consume the change. See [parity](mobile-parity.md) for installed checks.
The [build 6 results](apple-delivery.md#swift-build-6-for-internal-testing)
establish a baseline for that release only. Repeat checks on the candidate.

Return the tested branch and SHA, the gap table, before/after captures,
tests run and failures, remaining decisions and affected clients. Keep
a separate list of changes that require a future preview update. No
deployment, account migration, public release or direct push to main
is included in this handoff.
