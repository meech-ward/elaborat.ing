/**
 * The tool results the chat card reads, parsed at the bridge: show_file's
 * view of one file (supabase/functions/mcp-server/tools/fileView.ts),
 * card_embed's drawing or diagram that did not fit in it (fileView.ts),
 * preview_component's view of a component file (componentPreview.ts),
 * write_file's outcome, and read_file's content (projects.ts). The host passes them on from the server, so every
 * field is checked; links count only when they go to elaborat.ing, and a
 * drawing only when it is SVG markup the server drew. Zod Mini, which the
 * card's small script tree-shakes, where full Zod would all come along.
 */
import { z } from "zod/mini"
import type { CardEmbed, DiagramSource, EmbedStatus, FileKind } from "./embedText"
import type { CardImagePixels, CardImageRef } from './cardImages';
import { cardImageBytes } from './cardImages';

/** The app's origin: the only place the card links to. */
export const APP_ORIGIN = "https://elaborat.ing/"

/**
 * The result `_meta` keys (fileView.ts): the note's HTML, its source, each
 * drawn file's SVG by path, what each diagram the card draws itself is drawn
 * from, by path, and the component files to preview.
 */
const HTML_KEY = "elaborat.ing/html"
const SOURCE_KEY = "elaborat.ing/source"
const SVG_KEY = "elaborat.ing/svg"
const D2_KEY = "elaborat.ing/d2"
const COMPONENTS_KEY = "elaborat.ing/components"
const IMAGES_KEY = 'elaborat.ing/images';

export type { CardEmbed, DiagramSource, EmbedStatus, FileKind } from "./embedText"
export { EMBED_NOTES, FILE_NOTES, KIND_NAMES, svgFor } from "./embedText"

/** One file as the card shows it. */
export type CardFile = {
  /** Passed back as it came, to save and reload the file. */
  projectId: unknown
  path: string
  kind: FileKind
  version: number | null
  /** The file's page in the app. */
  url: string | null
  /** Only the start of a long note is shown. */
  truncated: boolean
  /** The note's embeds in the order of its figures' data-embed; null where one is unreadable. */
  embeds: Array<CardEmbed | null>
  /** SVG markup by path, for the embeds that were drawn. */
  svgs: Record<string, string>
  /**
   * What each diagram the app has not drawn from its source yet (not_drawn,
   * stale) is drawn from, by path, for the card to draw it (cardDiagrams.ts).
   */
  diagrams: Record<string, DiagramSource>
  /** A note's sanitized HTML, rendered by the server. */
  html: string | null
  /** The whole note's source, when it can be edited here. */
  source: string | null
  /**
   * The source of each component file (.mdx) the note or component imports,
   * by path, when the card previews its components (preview/compile.ts);
   * null when there is nothing to preview.
   */
  components: Record<string, string> | null
  /** For a component file: which component to show (every one when null) and its sample props. */
  preview: ComponentPreviewRequest | null
  /** The file is in a project shared with the person, not their own: its custom component code runs only when they say so. */
  shared: boolean
  /** Who last changed each file whose code the preview runs, by path ("you" for the person), where the server says. */
  editors: Record<string, string>
  images?: Record<string,CardImagePixels>
  imageRefs?: CardImageRef[]
}

export type ComponentPreviewRequest = {
  component: string | null
  props: Record<string, unknown> | null
  /** The source is a draft the agent sent, not the saved file. */
  draft: boolean
}

export type ShowOutcome = { ok: true; file: CardFile } | { ok: false; message: string }
export type WriteOutcome = { kind: "saved"; version: number | null } | { kind: "conflict" } | { kind: "failed"; message: string }

const STATUSES = ["drawn", "stale", "not_drawn", "missing", "unreadable", "empty", "too_big", "deferred", "not_shown", "unsupported"] as const
const kindSchema = z.catch(z.enum(["note", "drawing", "diagram", "image", "file", "component"]), "file")
const appUrl = z.catch(z.nullable(z.string().check(z.startsWith(APP_ORIGIN))), null)

const embedSchema = z.catch(
  z.nullable(z.object({ kind: kindSchema, path: z.string(), url: appUrl, status: z.catch(z.enum(STATUSES), "drawn") })),
  null,
)

const viewSchema = z.object({
  project_id: z.unknown(),
  path: z.string(),
  kind: kindSchema,
  version: z.catch(z.nullable(z.number()), null),
  url: appUrl,
  truncated: z.catch(z.boolean(), false),
  embeds: z.catch(z.array(embedSchema), []),
  component: z.optional(z.catch(z.nullable(z.string()), null)),
  props: z.optional(z.catch(z.nullable(z.record(z.string(), z.unknown())), null)),
  draft: z.optional(z.catch(z.boolean(), false)),
  shared: z.optional(z.catch(z.boolean(), true)),
  images:z.optional(z.catch(z.array(z.object({
    key:z.string().check(z.minLength(1),z.maxLength(2048)),path:z.string().check(z.minLength(1),z.maxLength(512)),
    status:z.catch(z.enum(['ready','deferred','missing']),'missing'),asset:z.optional(z.unknown()),
    revision:z.optional(z.int().check(z.positive())),
  })).check(z.maxLength(4096)),[])),
})

const componentsSchema = z.catch(
  z.nullable(z.object({ modules: z.record(z.string(), z.string()), editors: z.optional(z.catch(z.record(z.string(), z.string()), {})) })),
  null,
)

const metaSchema = z.catch(z.record(z.string(), z.unknown()), {})

const diagramSourceSchema = z.object({ source: z.string(), canvas: z.optional(z.string()), layout: z.optional(z.string()), compressed: z.optional(z.literal(true)),
  images: z.optional(z.record(z.string(), z.object({
    dataURL: z.string().check(z.maxLength(80_000), z.regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z\d+/]+={0,2}$/)),
    width: z.int().check(z.positive()), height: z.int().check(z.positive()),
  }))),
})
const imagePixelsSchema = z.strictObject({
  dataURL:z.string().check(z.maxLength(Math.ceil(32 * 1024 / 3) * 4 + 64),z.regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z\d+/]+={0,2}$/)),
  width:z.int().check(z.positive(),z.maximum(480)),height:z.int().check(z.positive(),z.maximum(480)),
});
/** Drop invented keys, malformed pixels and anything beyond one bounded initial payload. */
function imagePixels(raw: unknown,keys:ReadonlySet<string>,budget=256 * 1024): Record<string,CardImagePixels> {
  const out:Record<string,CardImagePixels> = Object.create(null);
  let bytes = 0;
  for (const [key,value] of Object.entries(metaSchema.parse(raw ?? {}))) {
    if (!keys.has(key)) continue;
    const pixels = imagePixelsSchema.safeParse(value);
    if (!pixels.success) continue;
    const cost = cardImageBytes(pixels.data);
    if (bytes + cost > budget) continue;
    out[key] = pixels.data;
    bytes += cost;
  }
  return out;
}

const showSchema = z.object({ structuredContent: viewSchema, _meta: z.optional(z.unknown()) })

const firstTextSchema = z.object({ content: z.tuple([z.object({ text: z.string() })], z.unknown()) })

/** The message a failed result gives, if it gives one. */
function firstText(raw: unknown): string | null {
  const parsed = firstTextSchema.safeParse(raw)
  return parsed.success ? parsed.data.content[0].text : null
}

const isError = (raw: unknown) => z.object({ isError: z.literal(true) }).safeParse(raw).success

/**
 * show_file's result as the card shows it. `fallbackMeta` is what ChatGPT
 * hands the card on window.openai, used when the result came without `_meta`.
 */
export function parseShowResult(raw: unknown, fallbackMeta?: unknown): ShowOutcome {
  const parsed = isError(raw) ? null : showSchema.safeParse(raw)
  if (!parsed?.success) return { ok: false, message: firstText(raw) ?? "Something went wrong." }
  const view = parsed.data.structuredContent
  const meta = metaSchema.parse(parsed.data._meta ?? fallbackMeta ?? {})
  const svgs = Object.fromEntries(
    Object.entries(metaSchema.parse(meta[SVG_KEY] ?? {})).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].startsWith("<svg"),
    ),
  )
  const diagrams: Record<string, DiagramSource> = {}
  for (const [path, sent] of Object.entries(metaSchema.parse(meta[D2_KEY] ?? {}))) {
    const parsed = diagramSourceSchema.safeParse(sent)
    if (parsed.success) diagrams[path] = parsed.data
  }
  const note = view.kind === "note"
  const component = view.kind === "component"
  const html = meta[HTML_KEY]
  const source = meta[SOURCE_KEY]
  const noteSource = note && !view.truncated && typeof source === "string" ? source : null
  const components = componentsSchema.parse(meta[COMPONENTS_KEY] ?? null)
  const imageRefs = view.images ?? [];
  const imageKeys = new Set(imageRefs.map(reference => reference.key));
  if (view.kind === 'image') imageKeys.add(view.path);
  const images = imagePixels(meta[IMAGES_KEY],imageKeys);
  return {
    ok: true,
    file: {
      projectId: view.project_id,
      path: view.path,
      kind: view.kind,
      version: view.version,
      url: view.url,
      truncated: view.truncated,
      embeds: view.embeds,
      svgs,
      diagrams,
      html: note && typeof html === "string" ? html : null,
      source: noteSource,
      // A note's components are previewed from its whole source; a component file's from its own.
      components: (noteSource !== null || component) && components ? components.modules : null,
      preview: component ? { component: view.component ?? null, props: view.props ?? null, draft: view.draft ?? false } : null,
      shared: view.shared ?? false,
      editors: components?.editors ?? {},
      images,
      imageRefs,
    },
  }
}

/**
 * A drawing or diagram card_embed sent: how it came out, its SVG where it was
 * drawn, and what the card draws a diagram from where the app has not drawn
 * it from its source.
 */
export type LoadedEmbed = { status: EmbedStatus; svg: string | null; diagram: DiagramSource | null }

// In structuredContent, which a host passes on where it may leave `_meta` out.
const embedResultSchema = z.object({
  structuredContent: z.object({
    path: z.string(),
    status: z.catch(z.enum(STATUSES), "drawn"),
    svg: z.catch(z.optional(z.string().check(z.startsWith("<svg"))), undefined),
    diagram: z.catch(z.optional(diagramSourceSchema), undefined),
  }),
})

/** card_embed's drawing or diagram at `path`, or null when the result is not one of it. */
export function parseEmbedResult(raw: unknown, path: string): LoadedEmbed | null {
  const parsed = isError(raw) ? null : embedResultSchema.safeParse(raw)
  if (!parsed?.success || parsed.data.structuredContent.path !== path) return null
  const { status, svg, diagram } = parsed.data.structuredContent
  return { status, svg: svg ?? null, diagram: diagram ?? null }
}

/** The view's own image call can carry its bounded pixels in structuredContent where hosts drop _meta. */
export function parseImagePreviewResult(raw:unknown,path:string): CardImagePixels | null {
  if (isError(raw)) return null;
  const result = z.object({structuredContent:z.object({path:z.string(),imagePreviews:z.optional(z.unknown())}),_meta:z.optional(z.unknown())}).safeParse(raw);
  if (!result.success || result.data.structuredContent.path !== path) return null;
  const meta = metaSchema.parse(result.data._meta ?? {});
  return imagePixels(result.data.structuredContent.imagePreviews ?? meta[IMAGES_KEY],new Set([path]),32 * 1024)[path] ?? null;
}

/** Whether a raw result carried its own `_meta` (ChatGPT dropped it from the notification until May 2026). */
export const hasMeta = (raw: unknown) => z.object({ _meta: z.record(z.string(), z.unknown()) }).safeParse(raw).success

const writeSchema = z.object({
  structuredContent: z.object({
    status: z.string(),
    changes: z.catch(z.array(z.catch(z.nullable(z.object({ path: z.string(), version: z.number() })), null)), []),
  }),
})

/** write_file's outcome for the note at `path`. */
export function parseWriteResult(raw: unknown, path: string): WriteOutcome {
  const parsed = isError(raw) ? null : writeSchema.safeParse(raw)
  if (!parsed?.success) return { kind: "failed", message: firstText(raw) ?? "Saving failed." }
  const { status, changes } = parsed.data.structuredContent
  if (status === "conflict") return { kind: "conflict" }
  const change = changes.find((entry) => entry?.path === path)
  return { kind: "saved", version: change?.version ?? null }
}

const readSchema = z.object({ structuredContent: z.object({ path: z.string(), content: z.string() }) })

/** read_file's content of the file at `path`, or null when it did not read that file. */
export function parseReadResult(raw: unknown, path: string): string | null {
  const parsed = isError(raw) ? null : readSchema.safeParse(raw)
  if (!parsed?.success || parsed.data.structuredContent.path !== path) return null
  return parsed.data.structuredContent.content
}
