# Four local regressions at 927d6659

All four reproduced on `codex/c6-ios` before the product edits. The last
case had only been suspected. The [prior fixes and rollout checklist](apple-review-78.md)
remain in force.

| Case | Observed at 927d6659 | Corrected result |
| --- | --- | --- |
| Lost invitation acknowledgement inside the service | A simulated recorder committed once. The real handler returned 500. The browser showed “Not invited” and “Try again” beside the pending member. | Share server failures take the unconfirmed path, including an older response body. Access refreshes. Trying the same address again stops before another invitation. A 400 still shows the validation reason. |
| Replacement Viewer | Missing and empty stamps each changed the new invitation to Editor. A stale stamp already failed and a fresh one succeeded. | Both malformed commands refresh access with a conflict and make no role write. Only the fresh stamp updates the replacement. Build 6 only has Invite. |
| Same Garden query | With the new request received and held, a removed or blocked project hid the old file but showed “No matching files”. | Searching stays visible until Garden B.md arrives. If the previous hit remains accessible, Garden A.md stays visible instead. |
| Two replies in one sheet | Copy A, confirm it on retry and lose the response for B. The sheet already labelled B “Reply copied”. | Only the matching submission ID gets that acknowledgement. B offers Copy reply until tapped. |

## Focused checks

- The local membership harness used the real share handler, remote adapter,
  library and workbench commands with simulated I/O. The six cases covered
  a lost internal reply, validation and four stamp variants. The
  13 [handler tests](../supabase/functions/share/handler.test.ts), four
  [library tests](../src/features/project-storage/library.test.ts), four
  [Chromium dialog tests](../tests/browser/members.spec.ts) and two
  [iPhone WebKit tests](../tests/mobile/apple-workbench.spec.ts) passed.
- Seven [iPhone journeys](../apple/UITests/Journeys.swift) passed in the
  iOS 27.3 Swift simulator guest, including the prior empty search,
  cancellation and expired discussion tests. The fixture signals receipt before
  the pending search is inspected. The reply test uses the real workbench
  comment adapter with an in-memory store and checks the button states.
  See [guest setup](../apple/README.md).
- This pass changes no database schema. The earlier two-session database
  checks, full browser run and iPad checks are recorded in the previous
  report. This focused run does not repeat them.

## Still outstanding

Keep the [release order](apple-review-73.md#coordinated-release-after-review)
and [existing gates](apple-review-78.md#release-checks). Reconcile migrations,
install the insert-only recorder before the matching share function and have
the conditional RPC in place before any updated client. Validate permissions,
real mail and mixed clients on staging. Check the workbench with build 6,
Expo, cached editors, offline drafts and service worker updates on the same
origin before a signed upgrade. Hardware checks still include real network
loss, pasteboard contents, swipe dismissal, account changes, iPad resizing
and the minimum supported OS. No hosted service or distribution was changed.
