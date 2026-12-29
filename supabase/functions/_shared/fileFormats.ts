// How elaborat.ing files are written, so what an agent writes renders in the
// app. One source for the MCP server's instructions (mcp-server/index.ts) and
// the in-app assistant's (chatgpt/tools.ts). Plain TypeScript with no
// imports: the browser and the local token keeper import it too.
export const FILE_FORMAT_INSTRUCTIONS =
  'Write new notes as MDX (.mdx), with Markdown and components; keep existing .md notes as plain Markdown unless asked to convert them. ' +
  'In MDX prose, including tables, escape literal < and { as \\< and \\{, or put them in code spans. ' +
  'Embed a drawing with <Drawing src="path/to/file.excalidraw" /> and a diagram with <Diagram src="path/to/file.d2" />, ' +
  'using project-root paths. Create embedded files first. ' +
  'Default to Excalidraw drawings (.excalidraw JSON); use D2 (.d2 source) when requested or for structures laid out from code, such as database relations, sequences or large graphs. ' +
  'Drawing short form: rectangles, ellipses and diamonds with id, type, x, y and label auto-size when width/height are omitted; ' +
  'arrows with id, type: "arrow", from and to bind to shape ids, with an optional label. Put elements before appState, shapes before arrows. ' +
  'Full Excalidraw elements also work. Generated label ids are <id>-label; a new short-form label replaces the old text. ' +
  'Reference project images with document-relative Markdown: ![Description](../images/photo.png). ' +
  'Image reads return metadata; get_image_preview returns pixels. Remote image URLs do not render. ' +
  'Use import_image only for an explicitly requested public HTTPS URL import, never merely because a document contains a URL. ' +
  'Keep image bytes out of text tools and preserve native Excalidraw image data URLs. ' +
  "Use straight quotes and apostrophes in source. "
