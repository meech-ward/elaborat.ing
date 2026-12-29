# Note suggestions

Open a saved Markdown or MDX file, then choose **File actions** and **Suggest changes**.
In the accountless project, choose **Suggest changes locally**. Source and Rendered
edit the proposed text. The suggestions panel shows the exact text added and removed.
Owners and editors can accept or reject one suggestion or all of them.

This is the review of a note whose text is not live. In a note that several people
edit at once, see [Suggesting in a live note](live-notes.md#suggesting-in-a-live-note).

A shared review uses the saved file’s stable server ID and a version for each edit.
Members can read the review. Commenters can propose changes and revise their own proposals.
Changing another contributor’s proposal or making a decision requires an owner or editor. Accepting checks the current project access, archive
state, file path, exact saved source, file version and review version. The same
transaction updates the note and records the decision. A retried mutation reuses
its receipt. A stale proposal remains available for export.

Suggestion metadata and imported provenance stay outside the Markdown or MDX.
A normal save, file export, project ZIP and public link use accepted content.
**Export proposed source** downloads the proposed text. **Export suggestions**
downloads a review JSON bundle that includes source patches and imported provenance.
**Import suggestions** checks the path, base source and patch ranges before opening
a bundle. Browser and opaque preview permissions stay the same during review.

A completed shared review retains the original imported details, decisions and
their authenticated actors. **Previous review** opens the latest completed review.
The accountless project keeps a bounded local sidecar with a checked identity and
a Web Lock for writes across tabs. Returning to editing clears the completed local
sidecar. Export suggestions first to retain it.

When you sign in, a pending review makes even an unchanged starter note part
of the project that moves to your account. Open the note to restore the
transferred suggestions to a shared review, or download its review bundle.
The recovery copy stays on the device until restoration succeeds. Existing
reviews and a changed saved base protect their own versions. Returning to
the destination account resumes an interrupted move.
