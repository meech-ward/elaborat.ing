/**
 * Parent/child frame protocol for the isolated MDX preview.
 *
 * Child runs in an opaque-origin iframe with scripts and local form events:
 * the frame's page on the sandbox domain (worker/sandbox.ts gives it this
 * policy, with its own folder's scripts), or a self-contained `srcdoc`
 * document (inline bootstrap, no network).
 * The frame says `ready` with a window post and the parent answers with one
 * MessagePort (`connect`); later messages go over that port except clicked
 * links and code-copy requests, which preserve WebKit's user activation as
 * window posts. Every message is checked for sender, session, revision and
 * Zod shape. Stale revisions are
 * rejected visibly, never applied.
 *
 * This module also owns the small context-aware prop-literal codec shared by
 * the parent validator and the child editors. It stays free of the MDX
 * compiler so the child bundle (which imports this file) does not drag the
 * parser into the frame.
 */
import { z } from "zod/mini";
import { PALETTE_IDS } from "../appearance/palettes";
import { readingPreferencesSchema } from "../appearance/reading";
import { FRAME_MODULES } from "../../preview/frameModuleList";
import { MAX_IMAGE_DATA_URL_LENGTH, MAX_IMAGE_INTENT_FILES, MAX_IMAGE_INTENT_BYTES } from '../images/transport';
import { MAX_IMAGE_PIXELS, ImageMediaTypeSchema } from '../images/types';
import { MAX_DOCUMENT_EMBED_HEIGHT } from './documentEmbeds';

/** Native component form events work; CSP form-action 'none' blocks every submission. */
export const PREVIEW_SANDBOX = "allow-scripts allow-forms";

/**
 * Restrictive child content-security-policy for the self-contained srcdoc
 * frame. The bootstrap is an inline classic script and `run()` from
 * `@mdx-js/mdx` compiles document code with `new Function`, so inline
 * scripts and eval are allowed. Images are allowed from `data:` only, so the
 * images inside a drawing's picture show: a `data:` image is bytes already
 * in the document and makes no request, so the frame still has no way to
 * send anything out. Everything else (including `'self'`, `blob:` and any
 * remote host) is denied.
 */
export const PREVIEW_CHILD_CSP =
  "default-src 'none'; " +
  "script-src 'unsafe-inline' 'unsafe-eval'; " +
  "style-src 'unsafe-inline'; " +
  "font-src data:; " +
  "img-src data:; " +
  "media-src 'none'; " +
  "connect-src 'none'; " +
  "form-action 'none'; " +
  "frame-src about:; " +
  "object-src 'none'; " +
  "base-uri 'none';";

/**
 * Where a literal prop value sits in source. Quoted attributes
 * (`title="..."`, `title='...'`) decode HTML entities and never JSON
 * escapes; braced attributes (`title={...}`) hold a JS expression literal
 * with JSON-style escaping. The encoder must know which one it rewrites.
 */
export const propSyntaxSchema = z.enum([
  "quoted-double",
  "quoted-single",
  "braced",
]);

export type PropSyntax = z.infer<typeof propSyntaxSchema>;

export type LiteralPropKind = "number" | "string" | "boolean";

/** Parse the inside of a braced `{...}` attribute to a plain literal. */
export function parseExpressionLiteral(
  raw: string,
): { kind: LiteralPropKind; value: number | string | boolean } | null {
  const text = raw.trim();
  if (/^-?\d+(\.\d+)?$/.test(text))
    return { kind: "number", value: Number(text) };
  if (text === "true") return { kind: "boolean", value: true };
  if (text === "false") return { kind: "boolean", value: false };
  // Double-quoted strings must be exactly one JSON string: concatenation,
  // member access or trailing garbage fails the parse instead of matching
  // a greedy outer-quote pair. The value keeps the raw inner literal
  // (escapes intact); the JS engine decodes it at render time.
  if (text.startsWith('"')) {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof value !== "string") return null;
    return { kind: "string", value: text.slice(1, -1) };
  }
  // Single-quoted strings must be exactly one string literal with only
  // backslash escapes inside; anything else (concatenation, code) is out.
  const single = /^'(?:[^'\\\n\r]|\\.)*'$/.exec(text);
  if (single) return { kind: "string", value: text.slice(1, -1) };
  return null;
}

function escapeQuotedAttrText(value: string, quote: '"' | "'"): string {
  return [...value]
    .map((ch) => {
      if (ch === "&") return "&amp;";
      if (ch === "<") return "&lt;";
      if (ch === ">") return "&gt;";
      if (ch === '"') return quote === '"' ? "&quot;" : '"';
      if (ch === "'") return quote === "'" ? "&#39;" : "'";
      if (ch === "\n") return "&#10;";
      if (ch === "\r") return "&#13;";
      return ch;
    })
    .join("");
}

/**
 * Literal source text replacing a prop's `[from, to)` range for a new value.
 * Quoted attributes keep their quote style and use HTML entities (never
 * backslash escapes); braced attributes use JSON literal escaping. Only the
 * prop's own range is rewritten, never the surrounding tag.
 */
export function encodePropLiteral(
  syntax: PropSyntax,
  kind: LiteralPropKind,
  next: string | number | boolean,
): string {
  if (kind === "number") {
    if (typeof next !== "number" || !Number.isFinite(next)) {
      throw new Error("Prop value must be a finite number.");
    }
    return String(next);
  }
  if (kind === "boolean") {
    if (typeof next !== "boolean")
      throw new Error("Prop value must be a boolean.");
    return next ? "true" : "false";
  }
  if (typeof next !== "string") throw new Error("Prop value must be a string.");
  if (syntax === "braced") return JSON.stringify(next);
  const quote = syntax === "quoted-double" ? '"' : "'";
  return `${quote}${escapeQuotedAttrText(next, quote)}${quote}`;
}

/**
 * Strict entity decoding for quoted attribute values. Only the entities the
 * encoder emits are recognised; anything else survives verbatim so the
 * re-encode comparison below rejects it.
 */
const QUOTED_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&#34;": '"',
  "&#10;": "\n",
  "&#13;": "\r",
  "&#xA;": "\n",
  "&#xa;": "\n",
  "&#xD;": "\r",
  "&#xd;": "\r",
};

function decodeQuotedAttrText(inner: string): string {
  return inner.replace(
    /&(?:amp|lt|gt|quot|#39|#x27|#34|#10|#13|#xA|#xa|#xD|#xd);/g,
    (entity) => {
      return QUOTED_ENTITIES[entity] ?? entity;
    },
  );
}

/**
 * Whether a child-supplied `literal` is a well-formed literal of the
 * declared kind in its source context. A quoted literal must be exactly one
 * literal in context: the matching surrounding quotes plus a body that
 * re-encodes byte-identically (so `"safe" other={x} title="again"`, stray
 * raw quotes, backslash-escaped quotes and raw markup are all refused).
 * Braced literals must parse to the same kind. Anything else (arbitrary JS,
 * a string where a number belongs) is rejected.
 */
export function literalMatchesKind(
  syntax: PropSyntax,
  kind: LiteralPropKind,
  literal: string,
): boolean {
  if (syntax === "quoted-double" || syntax === "quoted-single") {
    if (kind !== "string") return false;
    const quote = syntax === "quoted-double" ? '"' : "'";
    if (
      literal.length < 2 ||
      !literal.startsWith(quote) ||
      !literal.endsWith(quote)
    )
      return false;
    const inner = literal.slice(1, -1);
    // The delimiter may never appear raw inside: it would terminate the
    // value when the patch is parsed again (a backslash is literal text in
    // a quoted attribute, not an escape).
    if (inner.includes(quote)) return false;
    return (
      encodePropLiteral(syntax, "string", decodeQuotedAttrText(inner)) ===
      literal
    );
  }
  const parsed = parseExpressionLiteral(literal);
  return parsed != null && parsed.kind === kind;
}

/** A whole number from 0: an index, a position, a revision or an epoch. */
const whole = z.int().check(z.nonnegative());

export const MAX_NOTION_SNAPSHOT_ENTRIES = 128;
export const MAX_NOTION_SNAPSHOT_HTML_BYTES = 2 * 1024 * 1024;
export const MAX_NOTION_SNAPSHOT_TOTAL_BYTES = 8 * 1024 * 1024;
const snapshotId = z.string().check(z.minLength(1), z.maxLength(128));
const snapshotRequestId = z.string().check(z.minLength(8), z.maxLength(128));
const captureEdge = z.int().check(z.minimum(1), z.maximum(4096));
const captureRaster = z.strictObject({
  png: z.custom<Uint8Array<ArrayBuffer>>(value => value instanceof Uint8Array && value.buffer instanceof ArrayBuffer && value.byteLength > 0 && value.byteLength <= 5 * 1024 * 1024),
  width: captureEdge, height: captureEdge, pixelWidth: captureEdge, pixelHeight: captureEdge,
}).check(z.refine(r => r.pixelWidth * r.pixelHeight <= 8_000_000 && r.width <= r.pixelWidth && r.height <= r.pixelHeight &&
  Math.abs(r.height * r.pixelWidth - r.width * r.pixelHeight) <= Math.max(r.width, r.height)));
export type ComponentRaster = z.infer<typeof captureRaster>;
export const notionSnapshotEntriesSchema = z.array(z.strictObject({
  id: snapshotId,
  raster: z.optional(captureRaster),
  captureIssue: z.optional(z.string().check(z.minLength(1), z.maxLength(200))),
  html: z.string().check(z.maxLength(MAX_NOTION_SNAPSHOT_HTML_BYTES)),
})).check(z.maxLength(MAX_NOTION_SNAPSHOT_ENTRIES), z.refine(entries => {
  let total = 0;
  const ids = new Set<string>();
  for (const entry of entries) {
    const bytes = new TextEncoder().encode(entry.html).byteLength;
    total += bytes + (entry.raster?.png.byteLength ?? 0);
    if (ids.has(entry.id) || bytes > MAX_NOTION_SNAPSHOT_HTML_BYTES || total > MAX_NOTION_SNAPSHOT_TOTAL_BYTES) return false;
    ids.add(entry.id);
  }
  return true;
}));

export type SnapshotEntry = z.infer<typeof notionSnapshotEntriesSchema>[number];
export type StaticIsland = Omit<SnapshotEntry, 'id'> & {from: number; to: number};

/** Frame HTML is untrusted display data. Source ownership stays in the parent. */
export function matchNotionSnapshotEntries(
  expected: readonly {id: string; from: number; to: number}[],
  entries: readonly SnapshotEntry[],
): StaticIsland[] {
  const checked = notionSnapshotEntriesSchema.parse(entries);
  if (checked.length !== expected.length || new Set(expected.map(entry => entry.id)).size !== expected.length)
    throw new Error('The export snapshot did not match the requested document blocks.');
  const byId = new Map(checked.map(({id, ...payload}) => [id, payload]));
  return expected.map(entry => {
    const payload = byId.get(entry.id);
    if (!payload) throw new Error('The export snapshot did not match the requested document blocks.');
    return {from: entry.from, to: entry.to, ...payload};
  });
}
const embedId = z.string().check(z.minLength(1), z.maxLength(128));
export const documentEmbedStateSchema = z.strictObject({
  dirty: z.optional(z.boolean()), pending: z.optional(z.boolean()),
  error: z.optional(z.nullable(z.string().check(z.maxLength(2000)))),
  height: z.optional(z.int().check(z.positive(), z.maximum(MAX_DOCUMENT_EMBED_HEIGHT))),
  needsCodeConsent: z.optional(z.boolean()), readOnly: z.optional(z.boolean()),
  live: z.optional(z.string().check(z.maxLength(40))), savesItself: z.optional(z.boolean()),
});
export const documentEmbedReadySchema = z.strictObject({
  kind: z.literal('document-embed-ready'),
  nonce: z.string().check(z.regex(/^[a-f\d]{32}$/)),
});

/** Copy only bounded code text, never arbitrary clipboard data or reads. */
export const MAX_CODE_COPY_TEXT_LENGTH = 2_097_152;
/** The longest text, or HTML, the frame hands over as a paste. */
export const MAX_PASTE_LENGTH = 2_097_152;
/** What was on the clipboard: its text, its HTML, the language when it was copied in a code editor, and whether only the text is wanted. */
export type Clip = { text: string; html?: string; language?: string; plain?: true };
export const MAX_CODE_COPY_REQUEST = 2_147_483_647;
const codeCopyRequest = z.int().check(z.nonnegative(), z.maximum(MAX_CODE_COPY_REQUEST));

export const codeCopyResultSchema = z.strictObject({
  kind: z.literal('code-copy-result'),
  session: z.string().check(z.minLength(8)),
  request: codeCopyRequest,
  ok: z.boolean(),
});
export type CodeCopyResult = z.infer<typeof codeCopyResultSchema>;

/** A component slot lookup entry sent alongside compiled code. */
export const slotSchema = z.object({
  index: whole,
  element: z.string(),
  supported: z.boolean(),
  reason: z.optional(z.string()),
  titleInsertion: z.optional(z.object({ from: whole, to: whole, expected: z.literal('') })),
  props: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["number", "string", "boolean"]),
      syntax: propSyntaxSchema,
      from: whole,
      to: whole,
      expected: z.string(),
      value: z.optional(z.union([z.string(), z.number(), z.boolean()])),
      choices: z.optional(z.array(z.string().check(z.maxLength(256))).check(z.maxLength(32))),
    }),
  ),
});

export type SlotInfo = z.infer<typeof slotSchema>;

// The frame may propose vendor steps, never source ranges or executable code.
// The parent reparses them against its own schema and source projection.
const fluidJsonObject = z.record(z.string(), z.json());
const fluidSelection = z.object({
  anchor: whole,
  head: whole,
});
export const fluidSyntaxHintSchema = z.union([
  z.strictObject({ delimiter: z.enum(["*", "_", "**", "__"]) }),
  // A bullet, or what follows a list's numbers.
  z.strictObject({ marker: z.enum(["-", "*", "+", ")"]) }),
]);
export type FluidSyntaxHint = z.infer<typeof fluidSyntaxHintSchema>;
/** The most changes an offer lists: closer ones are joined first (offer.ts). */
export const MAX_OFFER_CHANGES = 256;
export const fluidRenderSchema = z.object({
  epoch: whole,
  operation: whole,
  reset: z.boolean(),
  runtimeKey: z.string(),
  /**
   * The note's code outside its islands (fluidProjection.ts). While it stays
   * the same, new code keeps the islands it did not change, with their state;
   * without it, every new code starts the note's components again.
   */
  scopeKey: z.optional(z.string().check(z.maxLength(64))),
  islands: z.array(
    // `source`: what a copy of it in the frame holds, for a paste.
    z.object({ id: z.string(), from: whole, source: z.optional(z.string()) }),
  ),
  doc: fluidJsonObject,
  selection: z.optional(fluidSelection),
  /**
   * The edit in flight was accepted in the nearest form Markdown can store:
   * `doc`, which differs from the document it made in the frame only by
   * whitespace Markdown cannot hold (nearestForm.ts). The frame takes it in
   * place of its own and redoes on it the edits made since.
   */
  nearest: z.optional(z.boolean()),
  /**
   * This answers the frame's paste: it is in `doc`, or could not be put in.
   * After any other new document the frame asks for its paste again.
   */
  answersPaste: z.optional(z.boolean()),
  /**
   * The last undo or redo the frame asked for that the note has here, by its
   * `step`. When the frame asked for another since, that one's version follows.
   */
  history: z.optional(whole),
  /**
   * The note is the one the frame has, and only its components were prepared
   * again. An edit sent meanwhile was left as it was: the frame sends it again.
   */
  again: z.optional(z.boolean()),
  /**
   * The document is a newer saved version that added to the end of the one
   * on screen (such as an agent's section): the position where the added
   * blocks start. The frame writes them in, unless the person prefers
   * reduced motion. Display only.
   */
  writeIn: z.optional(whole),
  /**
   * An offer (offer.ts): newer text for the document of `epoch` after exactly
   * `operation`. The frame takes it once nothing of its own is under way, and
   * says so with `rendered` and this render's epoch. Until then what the
   * person does is about the document on screen, and an edit makes the offer
   * out of date. `moved`: each change's range in the document on screen and in
   * this one, for the caret. `undone`: it holds what the frame's undo or redo
   * did, and `selection` is for a frame that asked for one. `answers`: the
   * edit `operation` is accepted with it, and the frame puts the edits it has
   * waiting on top. Its `render-ack` follows, for a frame that cannot.
   */
  over: z.optional(z.strictObject({
    epoch: whole,
    operation: whole,
    moved: z.array(z.tuple([whole, whole, whole, whole])).check(z.maxLength(MAX_OFFER_CHANGES)),
    undone: z.optional(z.boolean()),
    answers: z.optional(z.boolean()),
  })),
});

/**
 * Display positions for the parser-owned insertion boundaries after rendered
 * roots. Some source roots (imports, definitions, frontmatter) stay hidden,
 * while blank paragraphs can have no parsed end of their own.
 */
export function blockBoundariesFor(
  roots: readonly { pos: number; to: number }[],
  boundaries: readonly { id: string; offset: number }[],
): { position: number; boundary: string }[] {
  if (!boundaries.length) return [];
  let index = 0;
  return roots.map((root) => {
    while (index + 1 < boundaries.length && boundaries[index + 1].offset <= root.to)
      index++;
    return { position: root.pos, boundary: boundaries[index].id };
  });
}

/** What a render tells the frame's authoring controls about the source, except the component catalog. */
const authoringFields = {
  format: z.enum(["md", "mdx"]),
  boundaries: z.array(
    z.object({ id: z.string(), offset: whole }),
  ),
  /** Each rendered top-level root's start and its next safe insertion boundary. */
  blockBoundaries: z.optional(z.array(z.object({
    position: whole,
    boundary: z.string().check(z.maxLength(128)),
  }))),
  availableResourcePaths: z.array(z.string().check(z.maxLength(512))),
  focus: z.optional(whole),
  /** Rebase permission for this exact accepted local rendered edit only. Without a draft's id it was made in the note's prose. */
  editAck: z.optional(z.strictObject({
    fromRevision: whole,
    draftId: z.optional(whole),
    cellText: z.optional(z.string()),
    patches: z.array(z.strictObject({
      from: whole,
      to: whole,
      insertLength: whole,
      /** How much of what was inserted stands before and after the text itself: the lines a component's first text takes. */
      around: z.optional(z.tuple([whole, whole])),
    })).check(z.maxLength(MAX_OFFER_CHANGES)),
    /** Someone else's changes, not the person's own: text typed in a field they are in is kept beside them. */
    others: z.optional(z.boolean()),
  })),
};

/** Parent -> child: render this compiled document. */
const savedFocusHandoffSchema = z.strictObject({id:whole,capture:z.boolean()});

export const renderMessageSchema = z.object({
  kind: z.literal("render"),
  session: z.string().check(z.minLength(8)),
  revision: whole,
  /** JS from `compile(..., { outputFormat: 'function-body' })`. Never evaluated in the parent. */
  code: z.string().check(z.minLength(1)),
  modules: z.optional(z.array(z.object({ path: z.string().check(z.maxLength(512)), code: z.string().check(z.maxLength(4 * 1024 * 1024)) })).check(z.maxLength(32))),
  slots: z.array(slotSchema),
  fluid: z.optional(fluidRenderSchema),
  /** The person can read the document but not change it (a viewer, or an archived project). */
  readOnly: z.optional(z.boolean()),
  /** It is read-only just until a newer version of it shows: what is typed in its fields waits for that one. */
  preparing: z.optional(z.boolean()),
  /** Presentation-only focus continuity for an exact preparation handoff. */
  focusHandoff: z.optional(savedFocusHandoffSchema),
  /**
   * The size of each picture of the note whose pixels follow (`images`,
   * which a frame takes only after a render): the note's first paint keeps
   * the picture's box, so nothing below it moves when they come.
   */
  imageSizes: z.optional(z.array(z.strictObject({
    key: z.string().check(z.minLength(1), z.maxLength(2048)),
    width: z.int().check(z.positive(), z.maximum(MAX_IMAGE_PIXELS)),
    height: z.int().check(z.positive(), z.maximum(MAX_IMAGE_PIXELS)),
  })).check(z.maxLength(1024))),
  authoring: z.optional(
    z.object({
      ...authoringFields,
      components: z.optional(z.array(z.object({ name: z.string().check(z.maxLength(128), z.regex(/^[A-Z][A-Za-z0-9_]*(?:\.[A-Z][A-Za-z0-9_]*)?$/)), description: z.string().check(z.maxLength(1024)) })).check(z.maxLength(128))),
    }),
  ),
});

export type RenderMessage = z.infer<typeof renderMessageSchema>;

/**
 * Parent -> child: the answer to the frame's edit when the frame already has
 * the rest of its render. It follows a `render` on the same port with the
 * same session, epoch and runtimeKey, and is that render moved on by the
 * edit: the revision, and what each keystroke moves (island offsets, slots,
 * boundaries). It has no document (the frame's own is ahead of it), no code,
 * modules or component catalog (the frame keeps those from the render), and
 * is never a reset or a nearest form, which go as a whole `render`. A frame
 * that has no such render asks for one (`render-request`).
 */
export const renderAckMessageSchema = z.strictObject({
  kind: z.literal("render-ack"),
  session: z.string().check(z.minLength(8)),
  revision: whole,
  slots: z.array(slotSchema),
  fluid: z.strictObject({
    epoch: whole,
    operation: whole,
    runtimeKey: z.string(),
    islands: z.array(
      z.object({ id: z.string(), from: whole }),
    ),
  }),
  readOnly: z.optional(z.boolean()),
  preparing: z.optional(z.boolean()),
  focusHandoff: z.optional(savedFocusHandoffSchema),
  authoring: z.optional(z.strictObject(authoringFields)),
});

export type RenderAckMessage = z.infer<typeof renderAckMessageSchema>;

/**
 * Parent -> child: generated pixels for `<Drawing>`/`<Diagram>` embeds.
 * Only locally generated SVG for paths the parent parsed from the
 * authoritative source travels here — never tokens, filesystem handles, or
 * file bytes. The child renders them and can request an edit, which the
 * parent re-validates against the source refs before opening anything.
 */
export const resourcePayloadSchema = z.object({
  path: z.string().check(z.minLength(1), z.maxLength(512)),
  svg: z.string().check(z.minLength(1), z.maxLength(2 * 1024 * 1024)),
});

export const resourcesMessageSchema = z.object({
  kind: z.literal("resources"),
  session: z.string().check(z.minLength(1)),
  revision: whole,
  resources: z.array(resourcePayloadSchema),
});

export type ResourcesMessage = z.infer<typeof resourcesMessageSchema>;

const rasterDataURL = z.string().check(z.maxLength(MAX_IMAGE_DATA_URL_LENGTH), z.regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z\d+/]+={0,2}$/));
const originalImageDataURL = z.string().check(z.maxLength(MAX_IMAGE_DATA_URL_LENGTH), z.regex(/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z\d+/]+={0,2}$/));
export const imageFilePayloadSchema = z.strictObject({
  name: z.string().check(z.minLength(1), z.maxLength(255)),
  mediaType: ImageMediaTypeSchema,
  dataURL: originalImageDataURL,
});
/** Bounded batches replace/extend only the image table for this exact source revision. */
export const imagesMessageSchema = z.strictObject({
  kind: z.literal('images'), session: z.string().check(z.minLength(8)), revision: whole,
  reset: z.boolean(),
  images: z.array(z.strictObject({
    key: z.string().check(z.minLength(1), z.maxLength(2048)),
    dataURL: rasterDataURL,
    width: z.int().check(z.positive(),z.maximum(MAX_IMAGE_PIXELS)),
    height: z.int().check(z.positive(),z.maximum(MAX_IMAGE_PIXELS)),
  }).check(z.refine(image => image.width * image.height <= MAX_IMAGE_PIXELS))).check(z.maxLength(32),z.refine(images => images.reduce((total,image) => total + image.dataURL.length,0) <= 8 * 1024 * 1024)),
});
export type ImagesMessage = z.infer<typeof imagesMessageSchema>;
/** Metadata can reserve a pending image's box before any decoder finishes. */
export const imageDimensionsMessageSchema = z.strictObject({
  kind:z.literal('image-dimensions'),session:z.string().check(z.minLength(8)),revision:whole,
  keys:z.optional(z.array(z.string().check(z.minLength(1),z.maxLength(2048))).check(z.maxLength(1024),z.refine(keys => new Set(keys).size === keys.length))),
  sizes:z.array(z.strictObject({
    key:z.string().check(z.minLength(1),z.maxLength(2048)),
    width:z.int().check(z.positive(),z.maximum(MAX_IMAGE_PIXELS)),
    height:z.int().check(z.positive(),z.maximum(MAX_IMAGE_PIXELS)),
  }).check(z.refine(size => size.width * size.height <= MAX_IMAGE_PIXELS))).check(z.maxLength(1024)),
}).check(z.refine(message => message.keys === undefined || message.sizes.every(size => message.keys!.includes(size.key))));
export const imageOriginalMessageSchema = z.strictObject({
  kind:z.literal('image-original'),session:z.string().check(z.minLength(8)),revision:whole,
  key:z.string().check(z.minLength(1),z.maxLength(2048)),
  image:z.optional(z.strictObject({dataURL:originalImageDataURL,width:z.int().check(z.positive()),height:z.int().check(z.positive())}).check(z.refine(image => image.width * image.height <= MAX_IMAGE_PIXELS))),
  error:z.optional(z.string().check(z.maxLength(2000))),
}).check(z.refine(message => Boolean(message.image) !== Boolean(message.error)));

/** Presentation-only message: no CSS, URLs, document bytes or executable input. */
export const appearanceMessageSchema = z.object({
  kind: z.literal("appearance"),
  session: z.string().check(z.minLength(8)),
  theme: z.enum(PALETTE_IDS),
  scheme: z.enum(["light", "dark"]),
});
export type AppearanceMessage = z.infer<typeof appearanceMessageSchema>;

/**
 * Parent -> child: the commented text to mark, as ranges of the rendered
 * document (ProseMirror positions) for this revision, which the parent works
 * out from the source. Ids are the threads' (or "draft"), echoed back when
 * one is clicked. `canComment` turns on the selection and heading reports.
 */
export const commentMarksMessageSchema = z.strictObject({
  kind: z.literal("comments"),
  session: z.string().check(z.minLength(8)),
  revision: whole,
  canComment: z.boolean(),
  marks: z.array(z.strictObject({
    id: z.string().check(z.minLength(1), z.maxLength(300)),
    from: whole,
    to: whole,
    active: z.boolean(),
    /** Suggested words instead of commented ones, and who suggests them. */
    suggestion: z.optional(z.string().check(z.maxLength(400))),
  })).check(z.maxLength(1000)),
});
export type CommentMarksMessage = z.infer<typeof commentMarksMessageSchema>;

export const parentMessageSchema = z.union([
  z.strictObject({kind: z.literal('component-reveal'), session: z.string().check(z.minLength(8)),
    revision: whole, epoch: whole, request: snapshotRequestId, island: snapshotId, from: whole, expand: z.boolean(), focus: z.boolean(), inside: z.optional(whole)}),
  z.strictObject({
    kind: z.literal('export-snapshot-cancel'), session: z.string().check(z.minLength(8)),
    revision: whole, epoch: whole, request: snapshotRequestId,
  }),
  z.strictObject({
    kind: z.literal('export-snapshot'), session: z.string().check(z.minLength(8)),
    revision: whole, epoch: whole, request: snapshotRequestId,
    visualIds: z.optional(z.array(snapshotId).check(z.maxLength(MAX_NOTION_SNAPSHOT_ENTRIES))),
    ids: z.array(snapshotId).check(z.maxLength(MAX_NOTION_SNAPSHOT_ENTRIES), z.refine(ids => new Set(ids).size === ids.length)),
  }).check(z.refine(request => !request.visualIds || (new Set(request.visualIds).size === request.visualIds.length && request.visualIds.every(id => request.ids.includes(id))))),
  z.strictObject({
    kind: z.literal('document-embed-bootstrap'), session: z.string().check(z.minLength(8)),
    revision: whole, id: embedId,
    srcdoc: z.string().check(z.maxLength(10 * 1024 * 1024)),
  }),
  z.strictObject({
    kind: z.literal('document-embed-state'), session: z.string().check(z.minLength(8)),
    id: embedId, state: documentEmbedStateSchema,
  }),
  codeCopyResultSchema,
  z.strictObject({
    kind: z.literal('source-draft-settled'),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    draftId: whole,
    outcome: z.enum(['noop', 'rejected']),
    reason: z.optional(z.string().check(z.maxLength(2000))),
  }),
  z.object({
    kind: z.literal("reading-preferences"),
    installed: z.optional(z.boolean()),
    nativeControls: z.optional(z.boolean()),
    session: z.string().check(z.minLength(8)),
    preferences: readingPreferencesSchema,
    bottomInset: z.optional(whole.check(z.maximum(256))),
    phone: z.optional(z.enum(["reading", "focus"])),
    topInset: z.optional(whole.check(z.maximum(256))),
    immersive: z.optional(z.boolean()),
    textScale: z.optional(z.number().check(z.minimum(0.5), z.maximum(4))),
  }),
  z.object({ kind: z.literal("editing-history"), session: z.string().check(z.minLength(8)), direction: z.enum(["undo", "redo"]) }),
  z.object({ kind: z.literal("insert-menu"), session: z.string().check(z.minLength(8)), request: z.optional(z.uuid()) }),
  z.object({
    kind: z.literal("authoring-paths"),
    session: z.string().check(z.minLength(8)),
    paths: z.array(z.string().check(z.maxLength(512))),
    /** More of the project's files are still to come. */
    loading: z.optional(z.boolean()),
  }),
  z.object({
    kind: z.literal("resource-focus"),
    session: z.string().check(z.minLength(8)),
    /** Workspace path whose View action should regain focus in the frame. */
    path: z.string().check(z.minLength(1), z.maxLength(512)),
  }),
  renderMessageSchema,
  renderAckMessageSchema,
  // An edit a text in the note sent itself (not through the draft store)
  // changed nothing or was refused. The text, named as the edit named it (a
  // leaf's source range, or a block), can send again; refused, it shows the
  // note's own text again. An accepted edit is answered by the next render.
  z.strictObject({
    kind: z.literal("edit-settled"),
    session: z.string().check(z.minLength(8)),
    /** The revision the edit was made in. */
    revision: whole,
    target: z.union([
      z.strictObject({ from: whole, to: whole }),
      z.strictObject({ block: z.string().check(z.maxLength(100)) }),
    ]),
    outcome: z.enum(["noop", "rejected"]),
  }),
  resourcesMessageSchema,
  imagesMessageSchema,
  imageDimensionsMessageSchema,
  imageOriginalMessageSchema,
  appearanceMessageSchema,
  commentMarksMessageSchema,
  // A part of the frame's own code that it asked for (src/preview/frameModules.ts): its code, or why it could not load.
  z.strictObject({
    kind: z.literal("module"),
    session: z.string().check(z.minLength(8)),
    name: z.enum(FRAME_MODULES),
    code: z.optional(z.string().check(z.maxLength(16_000_000))),
    error: z.optional(z.string().check(z.maxLength(2000))),
  }),
  // Show commented text (a document range): scroll to it, flash it, and take the keyboard if asked.
  z.strictObject({
    kind: z.literal("comment-current-selection"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
  }),
  z.strictObject({
    kind: z.literal("comment-reveal"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    from: whole,
    to: whole,
    focus: z.boolean(),
  }),
  // Words someone else just wrote (document ranges), to be marked for a moment.
  z.strictObject({
    kind: z.literal("outside-changes"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    ranges: z.array(z.strictObject({ from: whole, to: whole })).check(z.maxLength(200)),
  }),
  // The view is switching to Source: say where the person is (`place`).
  z.strictObject({
    kind: z.literal("place-request"),
    session: z.string().check(z.minLength(8)),
  }),
  // The note's text is about to be read: send what is typed in an open code
  // block, table cell or component text, then `edits-finished`.
  z.strictObject({
    kind: z.literal("finish-edits"),
    session: z.string().check(z.minLength(8)),
  }),
  // Where the person was in Source, as document positions of this revision:
  // select `selection` and take the keyboard, or bring the text at `top` to
  // the top of the frame.
  z.strictObject({
    kind: z.literal("place-show"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    selection: z.optional(z.strictObject({ anchor: whole, head: whole })),
    top: z.optional(whole),
  }),
  // A press at this point of the frame closed one of the app's menus, and did
  // nothing else. The caret goes to the text there.
  z.strictObject({
    kind: z.literal("pressed"),
    session: z.string().check(z.minLength(8)),
    x: z.number(),
    y: z.number(),
  }),
]);

export type ParentMessage = z.infer<typeof parentMessageSchema>;

/**
 * Parent -> child, once, as a window post: the answer to the frame's first
 * `ready`, carrying one MessagePort and nothing else. Document messages,
 * both ways, go over that port; clicked links and code copies use window
 * posts for user activation. A port stays with the document it was
 * transferred to, so a page the frame navigates to (which the parent's
 * reference to the frame's window cannot tell apart from the frame) can
 * never receive or send on it, even one that never finishes loading.
 */
export const connectMessageSchema = z.strictObject({ kind: z.literal("connect") });
export type ConnectMessage = z.infer<typeof connectMessageSchema>;

/**
 * In the child: the parent's port, when this is the parent's `connect`: from
 * the embedding window, that exact shape, exactly one port, and only while
 * the frame has none. Anything else is null.
 */
export function checkConnectMessage<Port>(args: {
  data: unknown;
  source: unknown;
  parent: unknown;
  ports: readonly Port[];
  connected: boolean;
}): Port | null {
  if (args.connected || args.source == null || args.source !== args.parent) return null;
  if (!connectMessageSchema.safeParse(args.data).success || args.ports.length !== 1) return null;
  return args.ports[0] ?? null;
}

/** Where something is in the frame's viewport, in CSS pixels, for the parent to place a control by it. */
const frameRectSchema = z.strictObject({
  top: z.number(),
  left: z.number(),
  bottom: z.number(),
  right: z.number(),
});
export type FrameRect = z.infer<typeof frameRectSchema>;

/** A text of the note, by its range in the source, with what a field held in its place. */
const takenTextSchema = z.strictObject({ from: whole, to: whole, expected: z.string(), value: z.string() });
export type TakenText = z.infer<typeof takenTextSchema>;

/** Child -> parent: result or edit messages. */
/** The edit's field is still open: one that came too late for its version of the note is sent again for the next. */
const stillOpenField = z.optional(z.boolean());

export const childMessageSchema = z.discriminatedUnion("kind", [
  z.strictObject({kind: z.literal('component-reveal-result'), session: z.string().check(z.minLength(8)),
    revision: whole, epoch: whole, request: snapshotRequestId, visible: z.boolean(), pendingLayout: z.optional(z.literal(true)), child: z.optional(snapshotId), top: whole}),
  z.strictObject({
    kind: z.literal('export-snapshot-result'), session: z.string().check(z.minLength(8)),
    revision: whole, epoch: whole, request: snapshotRequestId,
    entries: z.optional(notionSnapshotEntriesSchema),
    error: z.optional(z.string().check(z.minLength(1), z.maxLength(1000))),
  }).check(z.refine(message => (message.entries === undefined) !== (message.error === undefined))),
  z.strictObject({
    kind: z.literal('document-embed-open'), session: z.string().check(z.minLength(8)),
    revision: whole, id: embedId, path: z.string().check(z.minLength(1), z.maxLength(512)), from: whole,
  }),
  z.strictObject({
    kind:z.literal('document-embed-visibility'),session:z.string().check(z.minLength(8)),revision:whole,id:embedId,visible:z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('document-embed-release'), session: z.string().check(z.minLength(8)),
    revision: whole, id: embedId,
  }),
  z.strictObject({
    kind: z.literal('document-embed-action'), session: z.string().check(z.minLength(8)),
    revision: whole, id: embedId, action: z.enum(['open', 'run', 'save']),
  }),
  z.strictObject({
    kind: z.literal('document-height'), session: z.string().check(z.minLength(8)),
    revision: whole, height: z.int().check(z.positive(), z.maximum(MAX_DOCUMENT_EMBED_HEIGHT)),
  }),
  z.strictObject({
    kind: z.literal('source-draft-pending'),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    pending: z.boolean(),
  }),
  z.object({
    kind: z.literal("fluid-pending"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    pending: z.boolean(),
  }),
  z.object({
    kind: z.literal("fluid-transaction"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    epoch: whole,
    operation: z.int().check(z.positive()),
    steps: z.array(fluidJsonObject).check(z.minLength(1), z.maxLength(100)),
    before: fluidSelection,
    after: fluidSelection,
    group: z.string().check(z.maxLength(100)),
    syntax: z.optional(fluidSyntaxHintSchema),
  }),
  z.object({
    kind: z.literal("fluid-history"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    epoch: whole,
    direction: z.enum(["undo", "redo"]),
    /** Which one the frame has asked for this is, counted from 1. */
    step: z.optional(whole),
    /** Undo went on from a field: what was typed there and taken back, for redo to bring back (takenText.ts). */
    taken: z.optional(takenTextSchema),
  }),
  // Enter after a typed code fence opening (```js): make the paragraph at
  // `pos` a code block. The parent checks the paragraph in its own projection.
  z.strictObject({
    kind: z.literal("fluid-code-fence"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    epoch: whole,
    pos: whole,
  }),
  // A component picked from the list a typed `<` opens: put it in place of the
  // paragraph at `pos`. The parent checks the paragraph in its own projection,
  // and the component and its file against its own lists.
  z.strictObject({
    kind: z.literal("fluid-component"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    epoch: whole,
    pos: whole,
    element: z.string().check(z.minLength(1), z.maxLength(100)),
    path: z.optional(z.string().check(z.maxLength(512))),
  }),
  // A paste over `from` to `to` of more than a line of plain text (`Clip`):
  // the parent reads it, and puts it in its own projection of the note.
  z.strictObject({
    kind: z.literal("fluid-paste"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    epoch: whole,
    from: whole,
    to: whole,
    cut: z.optional(z.strictObject({ from: whole, to: whole })),
    spaced: z.optional(z.literal(true)),
    before: fluidSelection,
    text: z.string().check(z.maxLength(MAX_PASTE_LENGTH)),
    html: z.optional(z.string().check(z.maxLength(MAX_PASTE_LENGTH))),
    language: z.optional(z.string().check(z.maxLength(100))),
    plain: z.optional(z.literal(true)),
  }),
  z.object({
    kind: z.literal("prose-enter"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    from: whole,
    to: whole,
    expected: z.string(),
    value: z.string().check(z.maxLength(100000)),
    caret: whole,
  }),
  z.object({
    kind: z.literal("block-edit"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    block: z.string().check(z.maxLength(100)),
    action: z.enum(["commit", "enter", "shortcut"]),
    value: z.string().check(z.maxLength(100000)),
    caret: whole,
  }),
  z.strictObject({
    kind: z.literal("insert-position"),
    session: z.string().check(z.minLength(8)),
    request: z.uuid(),
    revision: whole,
    boundary: z.string().check(z.minLength(1), z.maxLength(100)),
  }),
  z.object({
    kind: z.literal("insert-block"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    boundary: z.string().check(z.maxLength(100)),
    // The authoritative parent catalog, not this transport shape, grants insertion.
    element: z.string().check(z.minLength(1), z.maxLength(100)),
    path: z.optional(z.string().check(z.maxLength(512))),
  }),
  z.strictObject({
    kind: z.literal('insert-image'), session: z.string().check(z.minLength(8)), revision: whole,
    boundary: z.string().check(z.minLength(1), z.maxLength(100)),
    files: z.optional(z.array(imageFilePayloadSchema).check(z.minLength(1),z.maxLength(MAX_IMAGE_INTENT_FILES),z.refine(files => files.reduce((total,file) => total + file.dataURL.length,0) <= Math.ceil(MAX_IMAGE_INTENT_BYTES / 3) * 4 + 64 * MAX_IMAGE_INTENT_FILES))),
  }),
  z.strictObject({
    kind: z.literal('image-edit'),session:z.string().check(z.minLength(8)),revision:whole,
    from:whole,key:z.string().check(z.minLength(1),z.maxLength(2048)),
    action:z.enum(['describe','replace','remove','caption']),alt:z.optional(z.string().check(z.maxLength(2048))),caption:z.optional(z.string().check(z.maxLength(4096))),
  }),
  z.strictObject({
    kind:z.literal('view-image'),session:z.string().check(z.minLength(8)),revision:whole,
    key:z.string().check(z.minLength(1),z.maxLength(2048)),
  }),
  z.object({
    kind: z.literal("ready"),
    session: z.string().check(z.minLength(1)),
  }),
  // An app shortcut pressed inside the frame, or an Escape no control there
  // used, passed up so it works there too.
  z.strictObject({
    kind: z.literal("shortcut"),
    session: z.string().check(z.minLength(1)),
    key: z.enum(["s", "k", "p", "d", ".", "1", "2", "3", "m", "Escape"]),
    meta: z.boolean(),
    ctrl: z.boolean(),
    alt: z.boolean(),
    /** Save's: the frame's count of its presses, the same on both ways it is sent. */
    press: z.optional(whole),
  }),
  z.object({
    kind: z.literal("rendered"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    /** The projection actually mounted by the fluid preview, including module reloads at one revision. */
    epoch: z.optional(whole),
  }),
  // A `render-ack` came that does not follow the render the frame has: send
  // the whole render.
  z.strictObject({
    kind: z.literal("render-request"),
    session: z.string().check(z.minLength(8)),
    revision: whole,
  }),
  // The person used the frame (a key, a press, the wheel): the page around
  // it cannot see input there. In a chat's panel the workbench then leaves
  // the files on screen as they are for a few seconds. `press` marks a click
  // or a tap, never a scroll, which puts away a panel open over the note.
  z.strictObject({
    kind: z.literal("activity"),
    insertDialog: z.optional(z.boolean()),
    session: z.string().check(z.minLength(1)),
    scroll: z.optional(z.number().check(z.minimum(0), z.maximum(10000000))),
    editing: z.optional(z.boolean()),
    press: z.optional(z.literal(true)),
    reading: z.optional(z.enum(["down", "up", "edit"])),
  }),
  // The note needs a part of the frame's own code that loads on first use
  // (src/preview/frameModules.ts): charts, or code highlighting.
  z.strictObject({
    kind: z.literal("load-module"),
    session: z.string().check(z.minLength(1)),
    name: z.enum(FRAME_MODULES),
  }),
  // The selected text (document positions) and the box around it on screen, or none.
  // Positions are proposals: the parent maps them through its own projection.
  z.strictObject({
    kind: z.literal("comment-selection"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    range: z.nullable(z.strictObject({ from: whole, to: whole })),
    rect: z.nullable(frameRectSchema),
    /** Where the text column ends at the right, by the selection. */
    edge: z.nullable(z.number()),
  }),
  // The heading under the pointer (a position in it) and where its words are, or none.
  z.strictObject({
    kind: z.literal("comment-heading"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    pos: z.nullable(whole),
    rect: z.nullable(frameRectSchema),
    edge: z.nullable(z.number()),
  }),
  // Where the commented text is: for each line where marked threads start,
  // their ids (ones the parent sent) and the line's middle in the frame's
  // viewport, for the parent's marker column.
  z.strictObject({
    kind: z.literal("comment-markers"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    markers: z.array(z.strictObject({
      ids: z.array(z.string().check(z.minLength(1), z.maxLength(64))).check(z.minLength(1), z.maxLength(1000)),
      top: z.number(),
      active: z.boolean(),
    })).check(z.maxLength(1000)),
  }),
  // Commented text was clicked: open its thread (an id the parent sent).
  z.strictObject({
    kind: z.literal("comment-open"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    id: z.string().check(z.minLength(1), z.maxLength(300)),
  }),
  // The comment key in the frame: comment on the selection, or on the heading holding the caret (from = to).
  z.strictObject({
    kind: z.literal("comment-shortcut"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    from: whole,
    to: whole,
  }),
  // The answer to `place-request`: the caret or selection, once the person
  // has put one in the note's text, and the position of the text at the top
  // of the frame. Positions are proposals: the parent maps them through its
  // own projection.
  z.strictObject({
    kind: z.literal("place"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    selection: z.nullable(z.strictObject({ anchor: whole, head: whole })),
    top: z.nullable(whole),
  }),
  // The answer to `finish-edits`. It comes after the edits it sent, or after
  // `source-draft-pending` or `fluid-pending` for those still waiting.
  // `closed`: a text was being typed in, and lost the keyboard to it.
  z.strictObject({
    kind: z.literal("edits-finished"),
    session: z.string().check(z.minLength(1)),
    closed: z.optional(z.boolean()),
  }),
  z.object({
    kind: z.literal("render-error"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    /** Module rebuilds can change the projection without changing source revision. */
    epoch: z.optional(whole),
    message: z.string(),
  }),
  z.object({
    kind: z.literal("edit-rejected"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    message: z.string().check(z.minLength(1), z.maxLength(2000)),
  }),
  z.object({
    kind: z.literal("prose-edit"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    draftId: z.optional(whole),
    /** Source range the child was told the leaf occupies. */
    from: whole,
    to: whole,
    /** Exact source slice for the leaf (`SourceText expected` prop). */
    expected: z.string(),
    /** Raw edited text; the parent encodes it via the document module's encodeProseText. */
    value: z.string(),
    shortcut: z.optional(z.boolean()),
    caret: z.optional(whole),
    /** Edits with the same number are one stay in a code block's editor: one step to undo. */
    stay: z.optional(whole),
    open: stillOpenField,
  }),
  z.object({
    kind: z.literal("prop-edit"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    draftId: z.optional(whole),
    slot: whole,
    prop: z.string(),
    /** Literal source text for the new value, e.g. `4` or `"New title"`. */
    literal: z.string(),
    from: whole,
    to: whole,
    expected: z.string(),
    open: stillOpenField,
  }),
  z.strictObject({
    kind: z.literal('component-value-edit'),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    draftId: z.optional(whole),
    slot: whole,
    prop: z.enum(['title', 'ratio']),
    value: z.string().check(z.maxLength(32_000)),
    open: stillOpenField,
  }),
  z.object({
    kind: z.literal("edit-resource"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    /** Workspace path the child wants to edit (always re-checked by the parent). */
    path: z.string().check(z.minLength(1), z.maxLength(512)),
  }),
  z.object({
    kind: z.literal("view-resource"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    /** Workspace path the child wants to inspect (always re-checked by the parent). */
    path: z.string().check(z.minLength(1), z.maxLength(512)),
  }),
  // A link in the note was clicked: its href as written. The parent decides
  // what it opens, and only while the person's click is still active. It comes
  // as a window post, not on the port (postLinkToParent in src/preview/parentPort.ts).
  z.strictObject({
    kind: z.literal("open-link"),
    session: z.string().check(z.minLength(1)),
    revision: whole,
    href: z.string().check(z.minLength(1), z.maxLength(2048)),
  }),
  // A trusted Copy code click uses the window-post activation path, just
  // like a clicked link. The result returns on the existing private port.
  z.strictObject({
    kind: z.literal('copy-code'),
    session: z.string().check(z.minLength(8)),
    revision: whole,
    request: codeCopyRequest,
    text: z.string().check(z.maxLength(MAX_CODE_COPY_TEXT_LENGTH)),
  }),
]);

export type ChildMessage = z.infer<typeof childMessageSchema>;

/**
 * What the parent does with a frame message about an older revision of the
 * note. That is routine while the source changes under the frame, so it is
 * never a render error:
 * - `status`: a pending flag, informational, applied as it is;
 * - `drop`: an acknowledgement or render error, which the newer render
 *   replaces, or one that is never stale (`ANY_REVISION`);
 * - `refusal`: the frame refused a command, and its message still says why;
 * - `history`: undo or redo, which steps through the note's own history and
 *   says nothing about the revision the frame has, so it is done;
 * - `lost-edit`: an edit made against the older revision, which is lost.
 */
export function staleChildMessage(kind: ChildMessage["kind"]): "status" | "drop" | "refusal" | "history" | "lost-edit" {
  switch (kind) {
    case "fluid-history":
      return "history";
    case "source-draft-pending":
    case "fluid-pending":
      return "status";
    case "ready":
    case "load-module":
    case "rendered":
    case "render-request":
    case "activity":
    case "render-error":
    case "edit-resource":
    case "view-resource":
    case "view-image":
    case "shortcut":
    case "insert-position":
    case "comment-selection":
    case "comment-heading":
    case "comment-open":
    case "comment-shortcut":
    case "comment-markers":
    case "open-link":
    case "copy-code":
    case 'document-embed-open':
    case 'document-embed-release':
    case 'document-embed-visibility':
    case 'document-embed-action':
    case 'document-height':
    case "place":
    case "edits-finished":
    case 'component-reveal-result':
    case 'export-snapshot-result':
      return "drop";
    case "edit-rejected":
      return "refusal";
    default:
      return "lost-edit";
  }
}

/** The edit comes again by itself, for the version of the note on its way. */
export const comesAgain = (message: ChildMessage): boolean => "open" in message && message.open === true;

/**
 * Messages that mean the same whatever the note's text is by now, so none is
 * ever stale: the handshake, a key press, input, a request for the frame's own
 * code, the end of edits that are checked themselves, a height (how tall the
 * frame's page is, not sent again), and a press on something it names itself:
 * text to copy, an address, a file, a comment thread, an embedded document.
 * Such a press often comes right after typing in a code block, while the
 * version with that code is on its way to the frame.
 */
const ANY_REVISION: ReadonlySet<ChildMessage["kind"]> = new Set<ChildMessage["kind"]>([
  "ready", "shortcut", "activity", "load-module", "edits-finished", "document-height",
  "copy-code", "open-link", "edit-resource", "view-resource", "comment-open", "document-embed-action",
]);

export type CheckResult =
  { ok: true; message: ChildMessage } | { ok: false; error: string };

/**
 * Validate a child message in the parent: sender must be the known frame
 * (its port, or its window for the `ready` handshake), session must match,
 * revision must equal the current document revision
 * (stale renders can never overwrite a newer document) unless the message has
 * nothing to do with the text (`ANY_REVISION`), and the shape must validate.
 * Returns the parsed message or a visible error string.
 */
export function checkChildMessage(args: {
  data: unknown;
  source: unknown;
  expectedSource: unknown;
  session: string;
  revision: number;
  /** Exact current display-only projection: inspection/height, never edits or exports. */
  presentationRevision?: number;
}): CheckResult {
  if (args.source !== args.expectedSource || args.expectedSource == null) {
    return {
      ok: false,
      error: "Rejected frame message from an unknown sender.",
    };
  }
  const parsed = childMessageSchema.safeParse(args.data);
  if (!parsed.success) {
    return { ok: false, error: "Rejected malformed frame message." };
  }
  const message = parsed.data;
  // `ready` fires before the child has seen a session; the sender check
  // above is its only gate. Every other kind must match the session.
  if (message.kind !== "ready" && message.session !== args.session) {
    return { ok: false, error: "Rejected frame message for a stale session." };
  }
  const revision = message.kind === 'view-image'
    ? args.presentationRevision ?? args.revision : args.revision;
  if (!ANY_REVISION.has(message.kind) && "revision" in message && message.revision !== revision) {
    return {
      ok: false,
      error: `Rejected stale frame message (revision ${message.revision}, current ${revision}).`,
    };
  }
  return { ok: true, message };
}

/**
 * Validate a parent message in the child: it must come on the parent's port
 * (`source`), match the active session once initialised, and validate by shape.
 * The first accepted render message initialises the session. A resources
 * message never initialises a session: pixels without a document render
 * are ignored. The appearance and reading preferences may come first, so
 * that the note's first paint is already in them: they carry no document,
 * and only the parent holds the port.
 */
export function checkParentMessage(args: {
  data: unknown;
  source: unknown;
  activeSession: string | null;
}): { ok: true; message: ParentMessage } | { ok: false; error: string } {
  if (args.source == null) {
    return { ok: false, error: "Rejected message with no source." };
  }
  const parsed = parentMessageSchema.safeParse(args.data);
  if (!parsed.success) {
    return { ok: false, error: "Rejected malformed parent message." };
  }
  if (
    args.activeSession != null &&
    parsed.data.session !== args.activeSession
  ) {
    return { ok: false, error: "Rejected parent message for a stale session." };
  }
  if (args.activeSession == null && !["render", "appearance", "reading-preferences"].includes(parsed.data.kind)) {
    return { ok: false, error: "Rejected resources before a document render." };
  }
  return { ok: true, message: parsed.data };
}

/**
 * An edit-resource request names a path the parent parsed from the
 * authoritative source. Anything else (absolute, external, unlisted) is
 * refused even when it comes from the known frame.
 */
export function checkEditResource(
  allowedPaths: readonly string[],
  path: string,
): boolean {
  return allowedPaths.includes(path);
}

/**
 * A view-resource request additionally needs parent-owned pixels for the
 * path: the parent never fetches a path based solely on a frame message,
 * so a listed path with no generated SVG opens nothing (no broken View
 * action) instead of reaching for file bytes.
 */
export function checkViewResource(
  allowedPaths: readonly string[],
  resources: Record<string, string> | undefined,
  path: string,
): boolean {
  if (!allowedPaths.includes(path)) return false;
  const svg = resources?.[path];
  return typeof svg === "string" && svg.length > 0;
}

/** Minimal leaf shape the parent checks prose edits against. */
export type LeafRange = { from: number; to: number; expected: string };

/** Minimal slot shape the parent checks prop edits against. */
export type SlotRange = {
  index: number;
  supported: boolean;
  props: Array<{
    name: string;
    kind: LiteralPropKind;
    syntax: PropSyntax;
    from: number;
    to: number;
    expected: string;
  }>;
};

/**
 * A prose edit is allowed only when its range matches a leaf the parent
 * exposed for the current revision byte-for-byte. Ranges or `expected`
 * text forged by evaluated document code never match.
 */
export function checkProseEdit(
  leaves: readonly LeafRange[],
  message: { from: number; to: number; expected: string },
): boolean {
  return leaves.some(
    (leaf) =>
      leaf.from === message.from &&
      leaf.to === message.to &&
      leaf.expected === message.expected,
  );
}

/**
 * A prop edit is allowed only for a supported slot's documented literal
 * prop with exact range/`expected` match, and the new literal must be the
 * same literal kind in the same source context (no arbitrary JS where a
 * number belongs, no context switch).
 */
export function checkPropEdit(
  slots: readonly SlotRange[],
  message: {
    slot: number;
    prop: string;
    literal: string;
    from: number;
    to: number;
    expected: string;
  },
): boolean {
  const slot = slots.find((entry) => entry.index === message.slot);
  if (!slot || !slot.supported) return false;
  const prop = slot.props.find((entry) => entry.name === message.prop);
  if (
    !prop ||
    prop.from !== message.from ||
    prop.to !== message.to ||
    prop.expected !== message.expected
  ) {
    return false;
  }
  return literalMatchesKind(prop.syntax, prop.kind, message.literal);
}
