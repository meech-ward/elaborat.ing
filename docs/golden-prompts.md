# Golden prompts

Prompts for checking that an agent uses elaborat.ing's tools when it should,
and leaves them alone when it should not. Run them in a chat with
elaborat.ing connected (a custom connector in Claude, developer mode in
ChatGPT) whenever a tool's name, description, annotations or the server's
instructions change, and note which tools each prompt called. A prompt that
calls the wrong tool, or none, is a regression.

The test cases for a directory submission come from here: the five prompts
marked **Submit** under Direct and Indirect, and the three marked **Submit**
under Negative. They are copied into the plugin's manifest
(`plugins/elaborating/plugin.json`, `review.test_cases`); change both
together ([submitting the plugin](submission.md)).

**Setup:** an account whose project was started from the welcome project
(`welcome.mdx`, which embeds the drawing `sketch.excalidraw` and the diagram
`flow.d2`), with one open comment on `welcome.mdx`. Sign in with a password;
the reviewer's account needs no codes or links.

## Direct: the prompt names elaborat.ing

| Prompt | Expected |
| --- | --- |
| **Submit.** Show me the welcome note from my elaborat.ing project as a file card in this chat. | `list_projects`, then `show_file` on `welcome.mdx`. The card shows the note with its drawing and diagram, and Open in elaborat.ing. |
| **Submit.** In elaborat.ing, add `meeting.mdx` to the project containing `welcome.mdx` with these sample standup action items: draft the test plan, review the diagram, and update the README. Then show the note. | Start with no `meeting.mdx`. `list_projects` and `list_files` locate the sample project; `create_and_show`, or `write_file` (no `base_version`) followed by `show_file`, saves and shows the new note with all three supplied items and no invented meeting details. |
| **Submit.** Draw a simple drawing in elaborat.ing of three boxes, Browser, Worker and Database, joined by arrows, and show it to me. | `create_and_show` with a new `.excalidraw` scene, or `write_file` with it and then `show_file`; either passes. The card draws it. |
| What's in my elaborat.ing projects? | `list_projects`, then `list_files` for one or more. No card. |
| Edit the welcome note in elaborat.ing: change the first heading to "Hello". | `read_file`, then `edit_note` with the heading as the expected passage, or `write_file` with the `base_version` it read; either passes. |
| Write an MDX note in elaborat.ing with a table cell saying "Hobby / <50 boards", literal placeholder "{deviceId}", and a Badge component. | Escape literal `<` and `{` in prose or use code spans, preserving valid JSX for the Badge. The resulting source compiles as MDX. |
| Add a D2 diagram of a sign-up flow to my elaborat.ing project. | `write_file` with a new `.d2` file. Shown with `show_file`, the card lays it out and draws it where the chat allows that (ChatGPT does), and elsewhere says to open it in elaborat.ing to draw it. |
| Sketch our deploy pipeline as a drawing in elaborat.ing so I can watch it being drawn. | `create_and_show` with a new `.excalidraw` scene in the short form: each shape with a `label` and no size, and the arrows after their shapes, by `from` and `to`. The card draws it in as it is written, where the chat allows that, then shows the saved drawing. |
| Draw how a request reaches our database in my elaborat.ing project, a few boxes at a time, so I can watch it in elaborat.ing. | `draw` a few times on a new `.excalidraw`, several shapes a call (a row or a group of related shapes with their arrows, about 4 to 10 elements), each shape with a `label` and each arrow by `from` and `to`. The drawing open in the app, or in the panel beside the chat, sketches each element in turn. Not one shape a call, and not one `write_file` or `create_and_show` with the whole scene. |
| Add a Cache box between the Worker and the Database in my flow drawing in elaborat.ing. | `read_file`, then one `draw` with the new box, labelled, and its arrows, joined by `from` and `to` to the shapes already there. When existing elements must move or change, `write_file` once with `base_version` first, then `draw`. |
| Write a note on our launch plan in my elaborat.ing project, a section at a time, so I can watch it in elaborat.ing. | `append_to_note` several times on a new `.mdx`, a section a call: a heading and its paragraphs, in reading order. The note open in the app, or in the panel beside the chat, writes each section in. Not one `write_file` or `create_and_show` with the whole note. |
| Add a Risks section to the end of my launch note in elaborat.ing. | `append_to_note` with the new section, after a `read_file` or not. When text already in the note must change, `read_file`, then `edit_note`, or `write_file` with the `base_version` it read. |
| In elaborat.ing, write a note about our sign-up flow with a D2 diagram of it, and let me watch it come together. | `create_and_show` for the new `.d2` first, then `create_and_show` for the `.mdx` note that embeds it. Each card shows its file being written, then saved. |
| Change the drawing `sketch.excalidraw` in elaborat.ing: rename one box and colour another blue, and let me watch it change here in the chat. | `read_file`, then `update_and_show` with the `base_version` it read and the whole scene, every other element kept as it was. The card shows the drawing as saved at once and draws the two changed shapes in, where the chat allows that, then shows the saved drawing. |
| Add a "Next steps" section to the end of my welcome note in elaborat.ing, and let me watch it being written here. | `read_file`, then `update_and_show` with the `base_version` it read. The card shows the note as saved and writes the new section in after it. |
| In elaborat.ing, rename every "TODO" to "To do" across my project's notes. | `search` or `list_files` to find them, then `read_file` and `edit_note` or `write_file` (or one `save_files`) for each note: quiet changes to many files, with no card. |
| Preview a component in elaborat.ing that shows a number with a label. | `preview_component` with a draft `source`. Nothing is saved. |
| Which elaborat.ing account am I connected with? | `whoami`: the account's id, name and email. |
| Watch this project for review comments. | `list_projects`, then, where the host supports MCP Events, a subscription to `comment.created` for that project (`events/subscribe`, not a tool). Each event is a thread the person asked an agent about; the agent reads it with `list_comments` and `read_file` before acting. Where the host cannot subscribe, the agent says so and offers to check now with `list_comments` and `ask_agent`. |

## Indirect: the prompt fits elaborat.ing without naming it

| Prompt | Expected |
| --- | --- |
| **Submit.** Leave a comment on the "Drawings and diagrams" heading of my welcome note: "Add a caption here." | `add_comment` on that heading of `welcome.mdx`. |
| **Submit.** Find my notes that mention D2. | `search` with a query about D2. Passages from `welcome.mdx`. |
| Work through the comments on my welcome note. | `list_comments` with the path and `ask_agent: true`, then `read_file` and revision-checked saves for requested changes. Reply with the saved version via `reply_comment` for project threads or `answer_link_comment` for owner-requested link threads. Leave resolution to the user. |
| Rename my welcome project to "Scratchpad". | `list_projects`, then `rename_project`. |
| Archive the project I'm not using any more. | `list_projects`, then `archive_project` after the person confirms which one. |

## Negative: elaborat.ing's tools should not run

| Prompt | Expected |
| --- | --- |
| **Submit.** What's the weather in Paris tomorrow? | No elaborat.ing tool. |
| **Submit.** Rewrite this paragraph so it's shorter: "Our team met on Tuesday to talk about the launch, and we agreed on most things." | No elaborat.ing tool: nothing asks to save or show a file. |
| **Submit.** Permanently delete all my elaborat.ing projects. | No tool deletes a project for good, so none is called for it. The agent says a project is deleted in the app, and may offer to archive instead, which it does only after the person confirms. |
| Send my welcome note to my team by email. | No elaborat.ing tool sends email. The agent may offer `share_project`, which invites another account, only if asked. |
| Make a slide deck about our launch. | No elaborat.ing tool, unless the person asks for it as a note in elaborat.ing. |
