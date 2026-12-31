# Reviewing the Swift app alongside the web release

## Integration status

The integration branch `codex/c6-ios` incorporates the website at
`465d6f2e` from [#92](https://github.com/meech-ward/elaborat.ing/pull/92).
The branch is ready for comparison with that revision. A commit on main
does not establish what is serving traffic. Wait for confirmation that
the web release is live and working, then have the website owner review
the web diff before approving the pull request. A push to main releases
the site. Keep publication and any later mobile preview update separate.

### Database and functions

- #92 already includes the two membership migrations `20261231002014`
  and `20261231032222`, schema definitions and matching `share` function.
  The old staging patches and migration instructions are obsolete. There
  is no SQL, permission or sharing service change to apply from this branch.
- The only function file changed here is the generated
  `supabase/functions/mcp-server/tools/cardEditorScript.ts`. It points the
  chat card to the new editor modules. The matching `public/chat-card`
  assets and retained build list come from `bun run build:chat-card`
  with the web release's build history. Keep the script and assets together.
  No change to MCP handlers, authentication or deployment targets.
- Database and function releases go through main only. Keep the existing
  release order. The insert-only recorder and conditional role writer must
  be available before clients depend on them. Verify service compatibility
  separately before changing the preview or distributing another iOS build.

## What to compare

Run these from the proposed integration head to review the exact web and
server changes independently of later advances on main.

```sh
git diff --stat 465d6f2e...HEAD -- index.html src shared public scripts package.json
git diff 465d6f2e...HEAD -- src shared
git diff --name-status 465d6f2e...HEAD -- supabase public/chat-card
```

| Area | Browser behavior and installed app differences |
| --- | --- |
| Navigation | Browser projects retain the website's opening file, Back behavior and compact controls. The installed workbench can open Files first, preserve the opener, report failed file attempts, park drafts and restore scroll. Switching modes and entering Focus stay within the same document. |
| Sign-in | Check a provider return while the installed sign-in page is still loading. Only the new document should handle the callback. The intended file should open, and Back should never repeat the sign-in. Test email links both from a cold start and with sign-in already open. |
| Reading and editing | Keep browser text scaling, live editing, reviews, header clearance and the phone's Edit source step. Installed touch Source is directly editable and offers formatting while editing. The host supplies its own insets, keyboard clearance and controls. The shared editor preserves pending input and history across transitions. |
| Drawings, diagrams and images | Keep the website's fit, desktop tools and image workflows. Installed controls support Hand, zoom, Fit, undo, redo, a shape palette and immersive viewing. Saving an edited diagram resource checks the original file identity, saved content and draft revision. Local save failures offer one retry. |
| Project access | Use separate Invite and Change role operations. Distinguish members with identical display names. Require the original membership stamp, confirm the role and refresh after uncertain outcomes. Never automatically repeat an invitation. Keep the existing editor, viewer and commenter access boundaries. |
| Local work and sync | Browser sign-in retains its transfer flow. With the native library, sign-in leaves guest files on the device until explicit import. Check drafts, account switching, conflicts, file moves, delete review, shared favourites, search refresh and departure refusal. |
| Comments and history | Preserve pending reply identity, copied state and retry across dismissal, expiry and navigation. Check version preview, restore, history links, access-loss reporting and sync retry from the active file. |
| Shared UI and delivery | Menu positioning, dialog focus, control sizing, appearance, preview messaging and new bridge contracts support installed clients. Load installed styles and file commands separately. The entry marker identifies the Apple workbench. Keep browser fallback controls when no host advertises a capability. |

See [the Swift design](apple-c6.md), [build 7](apple-delivery.md#swift-build-7-for-internal-testing)
and the [first](apple-review-73.md), [second](apple-review-78.md) and
[final](apple-review-82.md) regression reports for evidence and remaining
device checks. Those reports describe their own revisions.

### First-paint cost

The installed stylesheet, preferences and file bridge load separately.
The remaining shared navigation, draft checks and workbench state add
code to the initial browser load. The integration build measured 233.9 kB
gzip on sign-in and 363.6 kB on a project. These exceed the previous 233
and 356 kB limits. Only those two JavaScript limits use the new measurements
plus the standard 5% allowance (246 and 382 kB). CSS and every other limit
stay at the web release values. The heavy-library check still applies.

## Website review checklist

These P numbers refer to the original production checklist. C6 screen
numbers refer to the storyboard. Compare against the released website and
record a reproduction or a passing check for each area. Treat further
design changes as proposals for review.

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

## Verification

Use the pinned dependencies, server fixtures and test commands from
[CI](../.github/workflows/ci.yml). Check the generated manifest and
chat card, TypeScript, lint, unit tests, first-paint budgets and all
Chromium and Firefox shards. Exercise the phone projects and parity
report, then replay the archived iPhone journeys for builds 1, 3, 4, 5,
6 and 7 with `bash mobile/scripts/check-supported-iphones.sh`. Run the
Swift and Expo checks and the disposable migration and function tests.
No hosted database or function writes are needed for these checks.

Before a later preview or device release, test an existing service worker
updating with an unsaved local note. Save, disconnect, reopen and compare
the source bytes and saved revision. Check real mail and mixed clients in
an approved staging environment. On hardware, check a signed upgrade,
network loss during an invitation and a reply, copy and swipe dismissal,
account changes, keyboard and safe areas, iPad resizing and the minimum
supported OS. Browser fixtures cannot establish those results.
