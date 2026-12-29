---
name: drawings
description: Create or edit Excalidraw drawings in elaborat.ing. Use for sketches, flows, architecture and other diagrams unless the user requests D2 or needs layout from code.
---

# Drawings

## Files

- Save Excalidraw JSON as `.excalidraw`. Preserve Obsidian `.excalidraw.md`
  files in their existing format; edit those with `write_file`.
- Drawings are the default. Use D2 for an explicit request or layout from
  code: database relationships, sequence diagrams or large connected graphs.
- For progress visible in the app or its panel, use `draw` in groups of about
  4 to 10 elements. It only adds, requires new IDs and fills omitted fields
  and bindings. The limit is 50 elements per call, including generated labels.
- To change or remove elements, `read_file`, preserve unrelated elements and
  fields, then save the complete scene with its `version` as `base_version`.
  Use `write_file` for quiet changes or `update_and_show` for a live chat card.
  Further additions can use `draw`.
- Use `create_and_show` for a new drawing watched in the chat. In complete
  scenes, put `elements` before `appState` and shapes before their arrows so
  the card can draw them as they arrive.
- Create the drawing before embedding it in MDX with
  `<Drawing src="drawings/idea.excalidraw" />`. `src` is a project-root path.
  Use `show_file` to present it.
- To comment on one element, pass its `element_id` to `add_comment`.

## Short form and scene fields

`draw`, `create_and_show`, `update_and_show` and `write_file` expand this short
form into full Excalidraw elements. Pass the `elements` array to `draw`; other
tools take the serialized scene as `content`:

```json
{
  "type": "excalidraw",
  "version": 2,
  "elements": [
    {"id": "draft", "type": "rectangle", "x": 0, "y": 0, "label": "Draft", "backgroundColor": "#fff3bf", "fillStyle": "solid"},
    {"id": "review", "type": "ellipse", "x": 300, "y": 0, "label": "Review"},
    {"id": "draft-to-review", "type": "arrow", "from": "draft", "to": "review"}
  ],
  "appState": {"viewBackgroundColor": "#ffffff"},
  "files": {}
}
```

- A rectangle, ellipse or diamond needs `x` and `y`. With `label` and no size,
  it fits the text, wrapping at about 240 px. The generated text has ID
  `<shape id>-label`. Space shapes roughly 300 px apart, left edge to left edge.
- An arrow's `from` and `to` name two shapes; omit explicit coordinates,
  points and bindings. It connects their outlines and binds both ends.
  Keep arrow labels to a word or two so they fit the gap.
- When replacing a scene, a shape or arrow's `label` replaces its old label
  text; the old text element can be omitted. Full elements can be mixed with
  short form. For explicit bindings, labels use `containerId`; arrows use
  `startBinding` and `endBinding` (`{"elementId": "draft"}`), and shapes list
  both in `boundElements`. Arrow `points` are relative to `x` and `y`.
- `draw` supports rectangle, ellipse, diamond, text, arrow, line and freedraw.
  Style fields include `strokeColor`, `backgroundColor`, `fillStyle`
  (`solid` or `hachure`), `strokeWidth` (1, 2 or 4) and `roughness` (0 or 1).
  Short-form rectangles default to `roundness: {"type": 3}`; `null` makes
  square corners. Text uses `text`, `fontSize` and `fontFamily`
  (5 hand-drawn, 6 plain, 8 code).

## Images and inspection

Preserve image data URLs in the scene's `files` map, including legacy entries
that previews cannot display. Project images inserted into a scene are copies.
The complete serialized drawing, including images, must fit 2 MiB.

After creation or a visual change, inspect the saved pixels with
`get_file_preview`. A `show_file` card alone does not mean you saw the result.
For detail, pass a `region` normalized to 0 to 1 within the overview and its
`snapshot` as `expected_snapshot`; a conflict needs a fresh overview. Crops
use the stored resolution. Saves prepare previews in the background; reads
never start rendering. For `pending`, wait for `retry_after` before reading
again. If unavailable or failed, state what remains visually unchecked.
