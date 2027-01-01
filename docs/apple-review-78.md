# Native review follow-up after faece25c

Local work on `codex/c6-ios`. The [six earlier fixes](apple-review-73.md)
remain in place. This pass covers the independent review and its reports
on invitations, scenes and the store. Distribution remains at build 6.
See the [next focused pass](apple-review-82.md) for findings at `927d6659`.

## Membership

At `faece25c`, a stale member detected before the client read was refused.
Removing the member **after** that read could create a pending Editor
invitation. A concurrent change could also be overwritten.

The [final writer](../supabase/schemas/project_functions.sql) now checks
ownership under the project lock. Its single update matches the member,
previous role and original invitation timestamp. A missing or changed
membership gives a conflict. Acceptance is preserved. The timestamp
distinguishes a replacement invitation. It is not a counter for every
intermediate role change. A role changed away and back on the same
membership still matches.

In a local two-connection PostgreSQL check I read Viewer, held a competing
transaction open, started the delayed change to Editor and waited for
`pg_blocking_pids` to confirm it was blocked before committing the competitor.

| Competing transaction | Delayed change | Final state |
| --- | --- | --- |
| Remove | PT409 | Zero members and zero pending invitations |
| Change to Commenter | PT409 | Pending Commenter |
| Remove and invite again as Viewer | PT409 | New pending Viewer |

The [database tests](../supabase/tests/database/change_member_role.test.sql)
also exercise owner checks and intentional changes to accepted and pending
members. Email invitations still use the insert-only recorder. Legacy
`share_project` remains available to existing clients. Current role
changes never fall back to it.

The [shared library](../src/features/project-storage/library.ts) distinguishes
a lost response from a refusal. The [dialog](../src/features/projects/MembersDialog.tsx)
and [workbench](../src/features/workbench/mobileProject.ts) refresh access
before another decision. If the read fails, Check access is available and
old member actions are withheld. A matching role cannot prove who changed
it. The [Swift panel](../apple/App/ProjectActions.swift) derives the Editor
warning from the confirmed command. Namesakes get an address or a short
account ID. Rows without a usable identity and invitation time stay read-only.

## Interrupted replies and navigation

I reproduced both failures in the Swift app using the original app code
and new fixtures. See the [journeys](../apple/UITests/Journeys.swift)
and [reproduction instructions](../apple/README.md).

- An uncertain send followed by resolution left the composer stuck even
  after Close. The [fixture](../apple/QA/expired-reply.ts) exercises the
  real workbench adapter and Swift sheet with a simulated store. It expires
  the scope during Retry. The [composer](../apple/App/Comments.swift)
  cancels the deferred link and offers Copy reply and local Close.
  The test taps Copy, checks its acknowledgement, closes and reopens A,
  and verifies the same reply body and attempt ID on explicit retry.
  It would fail if B opened. Recovery is in the owning scene and account.
  It does not guarantee persistence across process death.
- Opening `Research/Plan.md` directly from All files preserved a live
  editor even on the old build. The next Back revealed the bug by showing
  Research. [Navigation](../apple/App/Navigation.swift) now reattaches the
  original editor without synthesising parents. The test interacts with
  the web view after refusal, then checks the Plan query and All files
  selection on return. Folder Back and live comment refusal still work.

## File requests and visible lists

- An unsaved local Draft.md produced an immediate collision. Repeating it
  could batch the cleared error with an identical error. The
  [catalog](../src/features/workbench/mobileFiles.ts) now keys a fresh
  failed attempt separately. [WebKit and Chromium](../tests/mobile/apple-workbench.spec.ts)
  observed the terminal error twice, rejected the old key and recorded
  no file write.
- [Projects](../apple/App/Projects.swift) clears stale empty results,
  errors and warnings while keeping useful rows stable. With the same
  Garden query, the test observed no results, a new search and Garden.md.
  A separate test switches scope only after the first request reaches
  the fixture, verifies cancellation and delivers the obsolete reply last.
- A [shared history](../apple/App/BrowsingHistory.swift) mutation refreshes
  visible lists using that same store. On iPadOS 18.6 two visible windows
  both gained Travel under Favourites and both lost it when the other
  window removed it. Each kept its ordinary project row.

## Verification notes

The local database passed 1,437 assertions across 25 files with no
declarative drift. Membership tests passed in Chromium and Firefox.
Seventeen distinct simulator journeys passed across focused runs on
iPhone 16 Pro Max (iOS 27.3) and iPad mini (iPadOS 18.6). The older iPad
runtime was chosen for simultaneous Split View windows. Both unsigned
Release builds and the Debug and Release WorkspaceKit suites passed.

An initial mobile browser run passed 222 of 224 tests. Import used a key
before inventory preparation had settled. Its test now waits for the
prepared catalog. An unrelated file-history test timed out waiting for
Version 3. Both passed three repeats per engine and all 70 tests in the
two affected files passed together. The complete mobile browser rerun
passed all 224 tests. A separate run with the build 6 bridge
lost its page context during sign-in navigation. All 27 checks passed on
a serial rerun. These are local compatibility checks with
simulated accounts. The web unit suite passed 2,026 tests with two
opt-in routing tests skipped. Both passed separately with
`STRUCTURED_ELBOW_LIVE=1`. All 65 mobile unit tests passed.

## Release checks

1. Follow the [existing release order](apple-review-73.md#coordinated-release-after-review).
   Reconcile migrations with current main. Apply the insert-only recorder
   before its matching share function. Ensure the conditional role RPC
   and grants are installed before deploying either updated client.
   Old clients can still use the original upsert. Test that mixed-version
   interval in staging with owner and non-owner accounts and real mail.
2. Validate the updated workbench with the distributed Swift and Expo
   shells, cached editors, pending drafts and service worker updates.
   Preserve the preview origin. A cached editor may lack the new expiry
   signal, role metadata or repeated failure keys.
3. Only then consider a signed upgrade. On hardware check pasteboard
   contents, swipe dismissal after interruption, cross-account isolation,
   iPad window resizing and the oldest supported iOS version. Verify
   real network interruption and recovery before broader distribution.

No live service, real account, distribution or publication was changed.
