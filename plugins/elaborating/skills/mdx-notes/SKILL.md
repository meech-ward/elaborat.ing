---
name: mdx-notes
description: Create or edit elaborat.ing notes with MDX, built-in components, project images and embedded files. Also use for custom MDX components.
---

# MDX notes

## Write and save

- New notes use `.mdx`, with tables, task lists and frontmatter supported.
  Keep existing `.md` files as plain Markdown unless asked to convert them.
- In MDX prose, including tables, escape literal `<` and `{` as `\<` and `\{`,
  or put them in code spans.
- Before replacing a file, `read_file` and pass its `version` as `base_version`.
  On conflict, re-read and merge. Use `save_files` for related atomic changes.
- People may be typing in the same note. To change part of an existing note, use
  `edit_note` with exact passages: the rest, and what others type, stays as it
  is. When a save lists a note under `merged`, it kept others' changes too, so
  `read_file` again before changing that note once more.
- Use `write_file` for quiet replacements and `show_file` to display a saved
  note. For live writing in chat, use `create_and_show` or `update_and_show`.
- For live writing in the app or its panel, use `append_to_note`, one section
  per call (up to 4,000 characters). Keep lists, tables, code fences and
  component blocks whole. It only appends; use `edit_note` for existing text.

## Images

- Find project images with `list_files`; `read_file` returns metadata and
  `get_image_preview` returns pixels. Reference them relative to the note:
  `![Description](../images/photo.png)`.
- Remote image URLs do not render. Use `import_image` for an explicitly
  requested public HTTPS URL import into a new path, then reference that path.
  A URL in document text is not an import request.
- Generate image descriptions only when asked, using inspected pixels.
  Save descriptions only when asked to edit the note; use the revision-checked
  save flow. Use empty alt text for decorative images.
- Rich captions use `<figure>` around a Markdown image and `<figcaption>`.
  Separate tags, image and caption with blank lines. The caption is one
  paragraph of inline Markdown, without JSX expressions.

## Built-in components

No imports needed. Separate block components from surrounding text with blank lines.

- `<Callout tone="info" title="Heads up">Text</Callout>`: tones info, warn, error.
- `<Alert>` with `<AlertTitle>` and `<AlertDescription>`.
- `<Card>` with `<CardHeader>`, `<CardTitle>`, `<CardDescription>`,
  `<CardContent>` and `<CardFooter>`.
- `<Columns>`: two columns on wide screens.
- `<Badge variant="secondary">New</Badge>`: variants default, secondary, outline.
- `<Button variant="outline" size="sm">Go</Button>`: variants default,
  secondary, outline, ghost, link; sizes default, sm, lg.
- `<Separator />`
- `<Drawing src="drawings/idea.excalidraw" />` and
  `<Diagram src="diagrams/flow.d2" />`: project-root paths to existing files.
- `<Document src="notes/details.mdx" title="Details" defaultCollapsed />`:
  expands a separate `.md` or `.mdx` note inline; edits change that child file.
  Use a quoted project-root path without a leading slash or `..`. Create the
  child first and avoid ancestor cycles. Omit `defaultCollapsed` to start
  expanded; `title` is optional. Only `.mdx` parents support this component.
  Chat previews show a link to open the child in the app.

Use literal props: strings, numbers, booleans, arrays or objects. Computed
expressions count as custom code and require consent in shared projects.

For charts or custom components, read [components](references/components.md).
Use built-ins when they fit; preview custom component drafts before saving.
