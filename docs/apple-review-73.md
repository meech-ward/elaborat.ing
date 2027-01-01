# Native review follow-up for build 6

Local changes on `codex/c6-ios`, based on `8363f80a74be`. The review
covers Swift 0.3.0 (6). The changes below are absent from the distributed
binary. No hosted service, distributed binary or real account was changed.

This record covers the first local pass through `faece25c`. See the
[second pass](apple-review-78.md) for the conditional writer, recovery
when a thread disappears, navigation and list updates.

## Findings

### Incoming links and comments

**Fixed locally.** The original scene forwarded the new URL immediately.
The editor could replace a new selection's draft key before the sheet
closed. With the original Swift code, delivering B to the open composer
made the simulator show “B.md opened 1 time” before Close.

[Navigation](../apple/App/Navigation.swift) holds one incoming project URL
in the owning scene, replacing a duplicate. [Comments](../apple/App/Comments.swift)
keeps the draft and quote through a refused close, even when WebKit
publishes a closed state before replying. The scene waits for UIKit
dismissal, checks the original route, scene and account, consumes the URL
once and runs it through normal validation and project-window routing.
Changing accounts or replacing the workspace clears pending navigation.
An uncertain send keeps the original ID and body. If the user closes
with that post still unresolved or hands the draft to the full panel,
the app stays with the discussion instead of leaving on the pending link.

The [iPhone tests](../apple/UITests/Journeys.swift) send app URLs through the
real scene and SwiftUI composer. [The local page](../apple/QA/c6-navigation.html)
supplies a saved passage, controlled acknowledgements and a visit counter.
`testIncomingLinkWaitsForCommentClose` checks the quote, exact text, refusal,
a repeated link and a single arrival. `testIncomingLinkWaitsForUncertainComment`
requires the original post ID and text on retry. Existing tests cover
offline reopening, thread replies, interactive dismissal and document drafts.
A separate WebKit check adapted the review's two-note experiment. It
selected “Walk the ridge.” in the real Source editor, checked the exact
quote, passed the draft to Close and only then opened B once. All three
repetitions passed. Normal Close and reopen retained the key and text,
and an existing thread kept its key across the link in three runs each.
The WebKit check supplies the order of operations. The simulator verifies
the Swift decision using a synthetic passage. The combined flow with
native selection handles and a signed-in account still needs a device check.

### Back and the departure guard

**Fixed locally.** The old reply meant the event reached the router.
UIKit had already popped the project when a later refusal arrived.
[Navigation](../apple/App/Navigation.swift) starts the departure only
after a committed pop. It retains the source controller and request ID.
[The bridge](../apple/App/Workspace.js), [router entry](../src/lib/mobileNavigation.ts)
and [guard](../src/features/projects/useDepartureGuard.ts) associate that
ID with the route or refusal. The matching refusal restores the project
and presents the reason there. Obsolete refusals cannot restore an old
screen.

`testRefusedBackRestoresProject` checks a cancelled swipe, refusal, visible
reason, restored controls, retry and an obsolete refusal. The
[mobile browser suite](../tests/mobile/apple-workbench.spec.ts) separately
holds a rendered edit in the real workbench, checks the refused request
and URL, releases the edit and observes the retry's committed history entry.

### Invitations and role changes

**Fixed locally.** The Swift sheet previously used Invite as its only
write. Existing accounts reached an upsert through `share_project`. The
new-account recorder could update a pending role too. A duplicate email
could therefore alter membership even when a client precheck passed.

- [Project access](../apple/App/ProjectActions.swift) and the
  [web dialog](../src/features/projects/MembersDialog.tsx) confirm role
  changes and explain editor permissions, including agent access.
  The current role is visible on the tappable member row. An invitation
  acknowledges the invitation without claiming that mail was delivered.
- [ProjectLibrary](../src/features/project-storage/library.ts) checks
  trimmed, case-insensitive emails against accepted and pending members.
  [The workbench](../src/features/workbench/mobileProject.ts) rechecks
  the member ID and previous role for a separate, intentional change.
  At `faece25c`, explicit role changes still used `share_project`.
- The [share function](../supabase/functions/share/handler.ts) sends both
  account paths through [record_email_invitation](../supabase/schemas/email_invitations.sql).
  It checks ownership under the project lock and only inserts. A duplicate
  returns HTTP 409, preserving the role, acceptance and project revision.
  In a two-connection local Postgres check a Viewer request waited on
  an uncommitted Editor invitation, then failed with `PT409`. Exactly one
  Editor invitation remained.

`testConfirmChangeToEditor` exercises Cancel and Confirm. See the
[shared tests](../src/features/project-storage/library.test.ts),
[web tests](../tests/browser/members.spec.ts),
[simulated mail](../supabase/functions/share/handler.test.ts) and
[database checks](../supabase/tests/database/email_invitations.test.sql).
The database guarantees duplicate-invitation safety. That role
change operation did not offer an atomic comparison of two simultaneous
intentional changes.

### Browsing history and favourites

**Fixed locally.** A direct project visit used to start without the
account until Projects appeared. [ProjectPage](../src/features/projects/ProjectPage.tsx)
now supplies the confirmed profile to the file catalog.
[Workbench](../apple/App/Workbench.swift) selects the origin and account
before recording that visit. Unidentified activity stays separate.
[BrowsingHistory](../apple/App/BrowsingHistory.swift) applies the desired
saved state against the current store. Menus recheck the target and
account. Two Add actions leave one favourite. A host without identity
cannot offer a persistent favourite.

`testFavouriteFromDirectProject`, `testFavouriteAfterProjects` and
`testFavouriteSurvivesRelaunch` compare the synthetic account paths.
[BridgeSample](../apple/QA/BridgeSample.swift) uses the actual shared
Swift store to check two windows, origin and account isolation, stale
actions, sort preferences, saved-file history and forgetting an account.
This is separate from the guest iPad document recovery test.

### Missing files

**Fixed locally.** Link-created editors had a timeout but lacked the
terminal read result. [The workbench](../src/features/workbench/mobileFiles.ts)
now exposes a failure for the requested path and a retry scoped to the
current inventory. [Editor](../apple/App/Editor.swift) checks the active
route, path and current editor before showing the failure. Opening a valid
document dismisses obsolete alerts. A pending read keeps the slow alert.

`testMissingFileLinkCanRetryAndReturn` cold-opens an absent note in the
bundled guest, retries, returns to files and opens a valid note.
`testSwipeWhileOpening` holds a real read through the slow alert and
cancellation. The link fixture also delivers an old failure for A on B's
route before B becomes ready.

### Search

**Fixed locally.** [Projects](../apple/App/Projects.swift) displays usable
rows as pages arrive. It distinguishes an incomplete snapshot, failed read
and completed empty result. Clearing and cancelling are local title filter
tests. The account test selects a named project and checks the old response
cannot affect the new account.

**Already addressed in build 6.** The All files operation already rejected
out-of-order replies. The old title-filter tests could not demonstrate
this. [The gated fixture](../apple/QA/c6-library.html) now holds the second
page at 24 of 77. Only a real All files request for Trip 76 releases it.
The test switches to Projects, finds Trip 76, and requests the same file
query again. The fixture requires cancellation and replies with
`current.mdx` before `obsolete.mdx`. Only the current file remains.
A separate test fails page two while Garden plans remains usable.

## Verification and remaining checks

| Check | Local evidence |
| --- | --- |
| Apple builds | Xcode 27.3, Swift 6.4, strict formatting and bridge checks. Debug guest, unsigned Release device and Release simulator builds passed. Device minimum remains 16.4. |
| WorkspaceKit | 27 tests passed in Debug and 27 in Release, with warnings as errors. |
| Phone | 20 distinct journeys passed on disposable iPhone 16 Pro Max simulators with iOS 27.3. See the [guest instructions](../apple/README.md#isolated-on-device-editor) and the named tests above. |
| Tablet | Browser and recovery passed on iPad mini with iPadOS 18.6 and 27.3. In 18.6 Split View both windows restored together. With stacked windows on 27.3, iPadOS reconnected the editor and the test reopened Projects over it. In both layouts the link reused the editor and the draft survived interruption, Save and reopen. |
| Web and mobile | TypeScript in both projects, ESLint, parity inventory, 2,013 standard tests, all 13 opt-in compiler checks, 65 mobile tests and 8 release-verifier tests passed. The production bundle check passed without changing budgets. |
| Browsers | The initial mobile suite passed 220 cases. With stale Retry coverage added in both engines, 221 of 222 passed together. The remaining case queried a bridge during sign-in reload. After waiting for Projects it passed six repeats and the full 60-case Swift bridge suite passed. Desktop membership passed all 9 cases in Chromium and 9 in Firefox. Build 6’s original JavaScript bridge and test file passed 27 WebKit cases against the updated workbench. |
| Backend | Deno type check and 12 simulated-mail cases passed. The pinned Supabase CLI 2.118.0 generated the [migration](../supabase/migrations/20261231002014_insert_only_email_invitations.sql). All 1,424 pgTAP checks in 24 files passed locally. A second strict declarative comparison found no changes. |

The browser and simulator checks exercise complementary parts of the
same flow. No physical device, hosted login, real invitation, signed
upgrade, memory-pressure event or iOS 16.4 runtime was exercised.
A JavaScript bridge check cannot verify a TestFlight installation.
The [original distribution record](apple-c6.md) remains separate.

### Apple design and style decisions

The local Swift guide and its Apple supplement informed these changes.
UIKit keeps one navigation owner per scene. SwiftUI still owns the project
form. Its typed commands separate user intent from the bridge dictionary.
The editor still owns file reads and selections. The native layer waits
for the corresponding result and makes it visible. The shared store is
isolated to the main actor. The two-window favourite check uses the real
store and no duplicate implementation. No new dependency, storage origin
or deployment target was introduced.

## Coordinated release after review

1. Integrate the schema change with the then-current migration history.
   Compare the declarative schema, rerun the database and function tests,
   then apply the insert-only recorder first. Deploy the matching `share`
   function immediately afterwards. The old function still routes existing
   accounts through the upsert until replaced. Keep the new recorder in
   place when rolling back a client.
2. Integrate the shared library, dialog and workbench changes with the
   current web branch. Validate a staging account with accepted and pending
   editors, mixed-case duplicates, concurrent invitations, mail delivery
   and explicit changes. Verify the hosted function and RLS as both owner
   and non-owner. Test the existing Swift and Expo clients against the
   updated mobile preview before promoting those assets. Preserve the
   storage origin and test a service worker update with unsynced work.
3. Distribute a new Swift build only after the workbench is available.
   Cached earlier editors can still open their supported routes but
   cannot report a tagged refusal, provide a direct-visit profile or
   distinguish a terminal file failure. Role controls need member IDs.
   Verify upgrading from build 6 without a storage reset. Check the
   actual selection menu, swipe cancellation, interrupted posts and
   multi-window account switching on hardware before wider distribution.

Use separate authorization for any hosted check or deployment.
