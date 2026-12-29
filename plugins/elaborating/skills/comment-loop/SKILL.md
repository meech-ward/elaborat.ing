---
name: comment-loop
description: Address review comments in elaborat.ing. Make requested changes, reply in the appropriate project or private link thread, and leave resolution to the user unless requested.
---

# Work through comments

1. Find the intended project. Unless the user specifies a different scope,
   call `list_comments` with `ask_agent: true` for their active requests and
   follow each `agent_ask.note`. If none are returned, report that and stop.
   For an explicit request to review all comments, omit `path` to discover
   files, then list each file's threads by `path`.
2. Read each affected file and its version. Use `anchor` to locate the issue;
   for a detached thread (`attached: false`), use its original quote, heading
   or label.
   Check earlier agent answers (`via_agent` for project threads,
   `private_answers` for link threads). Do not answer again unless a new
   human reply or updated ask needs attention.
3. Make the requested change. In a note, use `edit_note` with exact passages,
   so what others are typing stays. Otherwise save with the current
   `base_version`; after a conflict, reread and merge before retrying. Diagram
   comments attach to the
   generated `.excalidraw` canvas, but diagram changes belong in its `.d2`
   source.
4. Reply briefly with what changed and pass the saved file's `version` so the
   answer links to it. For unclear or disputed requests, explain the issue
   in the answer instead of guessing at an edit.
   - `source: "project"`: use `reply_comment`, visible to project readers.
   - `source: "link"`: use `answer_link_comment`, visible only to the owner
     and their agents. It requires the owner's active ask. Other link threads
     can be discussed in chat, but cannot receive a private answer. Agents
     cannot post to or modify the public link discussion.
5. Leave threads open for review unless the user asks to resolve project
   threads with `resolve_comment`. Public link threads remain person-managed.
   Summarize changed files and outstanding threads; use `show_file` when a
   view would help.

For a later pass, use the returned `revision` as `since` with `ask_agent: true`
to retrieve updated requests. When watching for requests, use MCP
`comment.created` events if available. Owners can also review `retired_link`
threads without reopening their public links.
