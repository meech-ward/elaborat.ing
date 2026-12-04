---
name: d2-diagrams
description: Create or edit D2 diagrams in elaborat.ing when the user requests D2 or needs layout from code, such as database relationships, sequence diagrams or large connected graphs.
---

# D2 diagrams

Use Excalidraw for other diagrams, flows and sketches.

## Files

- Author only the `.d2` source, such as `diagrams/sign-in.d2`. Opening it in
  the app generates `sign-in.excalidraw` and `sign-in.d2.json`. Do not author
  those generated files; layout preserves manual canvas changes.
- For edits, `read_file` and save the source with its `base_version` using
  `write_file`, or `update_and_show` for a live chat card. Use `create_and_show`
  for a new diagram watched in chat.
- Move, rename or delete all three existing files together in one `save_files`
  call. Use `list_files` to find which exist and read their versions first.
  Include updates to referencing notes in that batch; moves do not rewrite
  references automatically.
- Embed in MDX with `<Diagram src="diagrams/sign-in.d2" />`, using its
  project-root path. Create the source first or in the same `save_files` call.
- `show_file` and live cards lay out new or changed source where the chat
  supports it; otherwise give the user the returned elaborat.ing link.
- Shape comments use the `.excalidraw` path and `element_id` with `add_comment`.

## Inspect the rendered diagram

After creation or a visual change, inspect `get_file_preview` on the saved
`.d2` path. Background preparation preserves manual canvas changes and can
project missing or stale generated files without saving them. An old canvas
does not verify new source; syntax errors and merge conflicts remain explicit.

For detail, pass a `region` normalized to 0 to 1 within the overview and its
`snapshot` as `expected_snapshot`. Crops use the stored resolution; conflicts
need a new overview. For `pending`, wait for `retry_after` before reading again.
Reads never render or change files. `show_file` presents a card to the user;
it does not show you pixels. If unavailable or failed, state what remains unchecked.

## Writing D2

Layout is automatic: choose `direction: right` or `direction: down`, without
positions. The native canvas supports rectangle, square, oval, circle,
diamond, text and `sql_table`; containers become frames. Other shapes use
fallbacks, such as boxes for cylinder and person.
