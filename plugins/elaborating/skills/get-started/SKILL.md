---
name: get-started
description: Set up elaborat.ing after installation or when the user asks how to get started. Check the connection, find projects and introduce the available workflows.
---

# Get started with elaborat.ing

1. Call `whoami`. If authentication fails, direct the user to connect the
   elaborat.ing server and sign in. Accounts can be created at
   https://elaborat.ing.
2. Call `list_projects` and suggest a relevant project. If there are none,
   offer to create one. Create a project or sample content only when the
   user's request authorizes it.
3. For a requested starter workspace, use `create_project`, then `draw` a
   small `drawings/overview.excalidraw` before writing the MDX note with
   `<Drawing src="drawings/overview.excalidraw" />`. Use `show_file` and return
   the note's link.

Briefly introduce writing notes and drawings, searching projects, and
addressing review comments. Continue any task the user already requested.
