---
name: comment-loop
description: Work through the open comments people left on notes, drawings and diagrams in an elaborat.ing project. Makes each requested change and replies in the thread; the person resolves it. Use when the user asks to address, answer or work through comments, review feedback or requested changes in elaborat.ing.
---

# Work through comments

The user's instructions win over this skill when they differ, for example when
they ask you to resolve threads or to handle only some of them.

1. Find the project with `list_projects`. Ask when more than one could be meant.
2. Call `list_comments` with the `project_id` and `ask_agent: true`. It returns
   the open threads the user asked an agent about ("Ask an agent" in the app),
   whoever started them, with `agent_ask` naming the asker and their optional
   instruction `note`. It includes project threads and, for the project owner,
   link threads. Each has its `source`, `path` and the file's `version`, and a
   `revision`. Follow the asker's note when deciding how to address the review.
   When the user asks again later, pass that `revision` as `since`
   for only the threads asked about after it. If there are none, tell the user
   nothing is asked (or nothing new since last time) and stop. Threads the user
   has not asked about are not yours to work on. Only when the user
   explicitly asks for every comment, call `list_comments` with no `path` for
   open and resolved counts split between project and link threads, then with
   each file's `path` for its threads. Retired link discussions remain readable
   to the owner, labelled `retired_link`; this does not reopen the public link.
   If you can subscribe to MCP events, you can watch the project for
   `comment.created` instead of calling `list_comments` again and again.
3. For each file, `read_file` for its content and `version`.
   - `anchor` says what a thread is about: quoted text and its line, a note's
     heading, a drawing element, or the whole file.
   - `attached: false` means that text or element is gone. Judge from
     `original_quote`, and ask the user when the intent is unclear.
   - On a project thread, an earlier agent reply (`via_agent`) is waiting on
     the person unless they replied or updated their ask after that answer.
     For a link thread, check `private_answers` for the earlier answer instead
     of its public `comments`. A new ask or instruction can need a new answer.
4. Make the change each comment asks for, and nothing else. Save with
   `write_file` and the `base_version` you read. A save returns the file's new
   version: use it for your next save of that file. If the result is a
   conflict, read the file again, merge your change in and save again.
   - Diagram comments sit on the `.excalidraw` canvas; change the diagram by
     editing its `.d2` source.
5. Answer with one or two plain sentences on what you changed, and `version`:
   the file's new version from your save, so the answer links to the change.
   - For `source: "project"`, use `reply_comment`. People who can read the
     project see that reply.
   - For `source: "link"`, use `answer_link_comment`. It requires the owner's
     active ask. The answer appears only in the owner's workbench and agent
     reads, under `private_answers`. It never reaches the shared page. Agents
     cannot post, edit, resolve or delete in the public link discussion.
   - If a request is unclear, or you think it is wrong, ask or say so in the
     appropriate answer instead of changing the file. An unasked link thread
     can be read and discussed in the chat, but cannot receive a private answer
     until the owner asks an agent about it.
6. Leave the threads open. The person resolves each one after checking your
   change. Use `resolve_comment` only for project threads when the user asks
   you to. A person manages the public link thread on its shared page, or
   withdraws their agent ask in the workbench.
7. End with a short summary: what changed in each file, and which threads are
   waiting for the person. Offer to show a changed file with `show_file`.
