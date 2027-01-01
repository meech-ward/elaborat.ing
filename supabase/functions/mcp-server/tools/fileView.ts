import type { CallToolResult, McpServer } from 'npm:@modelcontextprotocol/server@2.3.1'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.108.2'
import LZString from 'npm:lz-string@1.5.0'
import { z } from 'npm:zod@4.6.7'

import { noteSyntaxProblems, withSyntaxAdvice } from './noteSyntax.ts'
import { COMPONENTS_META_KEY, componentEditors, componentSources, sharedWithUser } from './componentSources.ts'
import { completeFile, DrawError } from './drawingCompletion.ts'
import { parseDrawingScene } from '../../_shared/drawing.ts'
import { drawingSvg, MAX_SVG_CHARS, type RasterImage } from './drawingSvg.ts'
import { drawingRasters } from './drawingRaster.ts'
import { FILE_VIEW_HTML } from './fileViewHtml.ts'
import { IMAGES_META_KEY, imageReferences, imageViews } from './imageAssets.ts'
import { type EmbedRef, renderNote } from './markdown.ts'
import { baseVersion, mutationId, path, projectId, VIEW_CALLABLE } from './projects.ts'
import { errorResult, runtimeErrorResult } from './result.ts'
import { saveClient, saveMerging, textsNow } from './saveMerging.ts'
import type { ToolContext } from './types.ts'

// show_file and its MCP Apps view. Hosts that render MCP Apps (Claude and
// ChatGPT) read `_meta.ui.resourceUri` from the tool, load that ui:// resource
// with resources/read, render it in a sandboxed frame and pass it the tool
// result. Other clients get the text result. The view is on its own tool, not
// on read_file, because agents read files all the time to work on them; a
// view on every read would fill the chat. OpenAI's guidance says the same:
// keep data tools plain and put the view on a render tool.
//
// create_and_show is the one other tool with the view: it creates a new note,
// drawing or diagram and shows it, and the view draws it while the agent is
// still writing it (the host's partial tool input). It only creates, so it
// is not destructive, and the database refuses a put without a version on a
// path that exists. update_and_show changes one the same way, saving as
// write_file does: the view first reads the file as saved (read_file), shows
// what stays at once and draws in what changes. Quiet changes stay with
// write_file, which has no view. The view calls card_embed for a drawing
// or diagram that did not fit in show_file's result.
// https://modelcontextprotocol.io/docs/extensions/apps
// https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt

/** Change the URI when the HTML changes: hosts cache the view by it. */
export const FILE_VIEW_URI = 'ui://elaborating/file-view-v91.html'
/** Earlier URIs still served, with the current HTML, until hosts refresh the tool list. */
const OLD_FILE_VIEW_URIS = [
  'ui://elaborating/file-view-v90.html',
  'ui://elaborating/file-view-v89.html',
  'ui://elaborating/file-view-v88.html',
  'ui://elaborating/file-view-v87.html',
  'ui://elaborating/file-view-v86.html',
  'ui://elaborating/file-view-v85.html',
  'ui://elaborating/file-view-v84.html',
  'ui://elaborating/file-view-v83.html',
  'ui://elaborating/file-view-v82.html',
  'ui://elaborating/file-view-v81.html',
  'ui://elaborating/file-view-v80.html',
  'ui://elaborating/file-view-v79.html',
  'ui://elaborating/file-view-v78.html',
  'ui://elaborating/file-view-v77.html',
  'ui://elaborating/file-view-v76.html',
  'ui://elaborating/file-view-v75.html',
  'ui://elaborating/file-view-v74.html',
  'ui://elaborating/file-view-v73.html',
  'ui://elaborating/file-view-v72.html',
  'ui://elaborating/file-view-v71.html',
  'ui://elaborating/file-view-v70.html',
  'ui://elaborating/file-view-v69.html',
  'ui://elaborating/file-view-v68.html',
  'ui://elaborating/file-view-v67.html',
  'ui://elaborating/file-view-v66.html',
  'ui://elaborating/file-view-v65.html',
  'ui://elaborating/file-view-v64.html',
  'ui://elaborating/file-view-v63.html',
  'ui://elaborating/file-view-v62.html',
  'ui://elaborating/file-view-v61.html',
  'ui://elaborating/file-view-v60.html',
  'ui://elaborating/file-view-v59.html',
  'ui://elaborating/file-view-v58.html',
  'ui://elaborating/file-view-v1.html',
  'ui://elaborating/file-view-v2.html',
  'ui://elaborating/file-view-v3.html',
  'ui://elaborating/file-view-v4.html',
  'ui://elaborating/file-view-v5.html',
  'ui://elaborating/file-view-v6.html',
  'ui://elaborating/file-view-v7.html',
  'ui://elaborating/file-view-v8.html',
  'ui://elaborating/file-view-v9.html',
  'ui://elaborating/file-view-v10.html',
  'ui://elaborating/file-view-v11.html',
  'ui://elaborating/file-view-v12.html',
  'ui://elaborating/file-view-v13.html',
  'ui://elaborating/file-view-v14.html',
  'ui://elaborating/file-view-v15.html',
  'ui://elaborating/file-view-v16.html',
  'ui://elaborating/file-view-v17.html',
  'ui://elaborating/file-view-v18.html',
  'ui://elaborating/file-view-v19.html',
  'ui://elaborating/file-view-v20.html',
  'ui://elaborating/file-view-v21.html',
  'ui://elaborating/file-view-v22.html',
  'ui://elaborating/file-view-v23.html',
  'ui://elaborating/file-view-v24.html',
  'ui://elaborating/file-view-v25.html',
  'ui://elaborating/file-view-v26.html',
  'ui://elaborating/file-view-v27.html',
  'ui://elaborating/file-view-v28.html',
  'ui://elaborating/file-view-v29.html',
  'ui://elaborating/file-view-v30.html',
  'ui://elaborating/file-view-v31.html',
  'ui://elaborating/file-view-v32.html',
  'ui://elaborating/file-view-v33.html',
  'ui://elaborating/file-view-v34.html',
  'ui://elaborating/file-view-v35.html',
  'ui://elaborating/file-view-v36.html',
  'ui://elaborating/file-view-v37.html',
  'ui://elaborating/file-view-v38.html',
  'ui://elaborating/file-view-v39.html',
  'ui://elaborating/file-view-v40.html',
  'ui://elaborating/file-view-v41.html',
  'ui://elaborating/file-view-v42.html',
  'ui://elaborating/file-view-v43.html',
  'ui://elaborating/file-view-v44.html',
  'ui://elaborating/file-view-v45.html',
  'ui://elaborating/file-view-v46.html',
  'ui://elaborating/file-view-v47.html',
  'ui://elaborating/file-view-v48.html',
  'ui://elaborating/file-view-v49.html',
  'ui://elaborating/file-view-v50.html',
  'ui://elaborating/file-view-v51.html',
  'ui://elaborating/file-view-v52.html',
  'ui://elaborating/file-view-v53.html',
  'ui://elaborating/file-view-v54.html',
  'ui://elaborating/file-view-v55.html',
  'ui://elaborating/file-view-v56.html',
  'ui://elaborating/file-view-v57.html',
]
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app'

const APP_ORIGIN = 'https://elaborat.ing'

/**
 * The view's policy: the spec's default, plus scripts, styles and fonts from
 * the app's site, where the view loads its editor, component previews and
 * diagram engine when they are first needed (public/chat-card, served with
 * CORS). ChatGPT also reads its older `openai/widgetCSP`. A host that does
 * not allow the origin still shows the card, read-only.
 *
 * `openai/widgetDomain` gives the view a dedicated origin of its own in
 * ChatGPT, which a listed plugin needs. It is ChatGPT's name for the spec's
 * `ui.domain`, used instead of it because each host has its own format for
 * that field and Claude refuses to show a view whose `ui.domain` is not the
 * one it derives from the server's URL.
 */
export const FILE_VIEW_META = {
  ui: { prefersBorder: false, permissions: { clipboardWrite: {} }, csp: { connectDomains: [], resourceDomains: [APP_ORIGIN] } },
  'openai/widgetCSP': { connect_domains: [], resource_domains: [APP_ORIGIN] },
  'openai/widgetDomain': APP_ORIGIN,
}

/** The files create_and_show makes and update_and_show changes: notes, drawings and diagrams. */
const SHOWN_AS_MADE = /\.(md|mdx|excalidraw|d2)$/i

/** Maximum source length of a read-only excerpt when the whole note does not fit. */
const EXCERPT_LIMIT = 20_000
/** Different drawings and diagrams drawn for one note; later ones show as links. */
export const MAX_EMBEDS = 8
/**
 * Characters of `_meta` in one result, as JSON: the note's HTML, its source
 * and its component files (only where they fit with those two), then the SVG
 * of each file drawn here (each at most MAX_SVG_CHARS), then, in what is
 * left, what the view draws a diagram from (D2_META_KEY). A drawing or
 * diagram that does not fit in what is left is deferred: the view loads it
 * with card_embed. Claude keeps a result of more than about 150,000
 * characters as a file where its code execution is on, and the view then
 * gets no result to show, so this stays under that, with room for the rest
 * of the result.
 * https://claude.com/docs/connectors/building/mcp-apps/troubleshooting
 */
export const MAX_META_CHARS = 120_000
/** A drawing file longer than this is not read to draw it. */
const MAX_SCENE_CHARS = 5_000_000
/** The result `_meta` key holding each drawn file's SVG by path. `_meta` reaches the view, not the model. */
export const SVG_META_KEY = 'elaborat.ing/svg'
/** The result `_meta` key holding a note's rendered HTML, which the model doesn't need to read. */
export const HTML_META_KEY = 'elaborat.ing/html'
/** The result `_meta` key holding a note's source, which the view edits. */
export const SOURCE_META_KEY = 'elaborat.ing/source'
/**
 * The result `_meta` key holding, by path, what the view draws a diagram
 * from when its canvas is missing (not_drawn) or out of date (stale): its D2
 * source, and the canvas and layout record the app saved, if it did. The
 * view lays the diagram out with the app's own D2 engine and keeps what the
 * canvas changed by hand, as the app does when it opens it.
 */
export const D2_META_KEY = 'elaborat.ing/d2'

/** What the view draws a diagram from (D2_META_KEY). */
export type DiagramSource = { source: string; canvas?: string; layout?: string; compressed?: true; images?: Record<string, RasterImage> }

/**
 * The callout a note's HTML starts with when its component files would take
 * `_meta` past MAX_META_CHARS: they are not sent, so the view shows the HTML,
 * with the components as text, as it shows a note's own callouts.
 */
const COMPONENTS_TOO_BIG =
  '<aside class="callout" data-tone="warn"><p>The components in this note could not be shown here: with the files they come from, ' +
  'the note is too big for a chat card. Open it in elaborat.ing to see them.</p></aside>\n'

/** A value's characters in `_meta` as JSON, with its key, a colon and a comma. */
const metaSize = (key: string, value: unknown) => JSON.stringify(key).length + JSON.stringify(value).length + 2
/** The characters of MAX_META_CHARS left for drawings beside the rest of `_meta`, once their two keys are in. */
const roomBeside = (meta: Record<string, unknown>) => MAX_META_CHARS - JSON.stringify(meta).length - JSON.stringify({ [SVG_META_KEY]: {}, [D2_META_KEY]: {} }).length
/** The room a drawing or diagram has in a result of its own, as when the view loads one that was deferred. */
const ALONE = roomBeside({})

export type FileKind = 'note' | 'drawing' | 'diagram' | 'file' | 'component' | 'image'

export function fileKind(path: string): FileKind {
  const lower = path.toLowerCase()
  if (/\.(?:png|jpe?g|webp|svg|gif)$/.test(lower)) return 'image'
  if (lower.endsWith('.excalidraw') || lower.endsWith('.excalidraw.md')) return 'drawing'
  if (lower.endsWith('.d2')) return 'diagram'
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'note'
  return 'file'
}

/** The file's page in the app, with each path segment percent-encoded. */
export function fileUrl(projectId: string, path: string): string {
  return `${APP_ORIGIN}/projects/${projectId}/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** The project's page in the app. */
export function projectUrl(projectId: string): string {
  return `${APP_ORIGIN}/projects/${projectId}`
}

/** A diagram's generated canvas, drawn by the app next to its `.d2` source. */
export function companionPath(path: string): string {
  return path.replace(/\.d2$/i, '.excalidraw')
}

/** The diagram's layout record, which holds the hash of the source its canvas was drawn from. */
export function sidecarPath(path: string): string {
  return `${path}.json`
}

/** The app's fingerprint of a diagram's source (src/features/structured/sourceHash.ts). */
export function sourceHash(source: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return ('0000000' + (hash >>> 0).toString(16)).slice(-8)
}

/** True when the diagram's layout record says its canvas was drawn from other source. */
function drawnFromOtherSource(path: string, files: Map<string, string>): boolean {
  const record = files.get(sidecarPath(path))
  if (record === undefined) return false
  try {
    const hash = JSON.parse(record)?.sourceHash
    return typeof hash === 'string' && hash !== sourceHash(files.get(path) ?? '')
  } catch {
    return false
  }
}

/** How a drawing or diagram came out; `deferred`: it did not fit in this result, and the view loads it with card_embed. */
export type EmbedStatus = 'drawn' | 'stale' | 'not_drawn' | 'missing' | 'unreadable' | 'empty' | 'too_big' | 'deferred' | 'not_shown' | 'unsupported'
export type EmbedView = EmbedRef & { url: string; status: EmbedStatus }

async function drawOne(path: string, files: Map<string, string>): Promise<{ status: EmbedStatus; svg?: string; images?: Record<string, RasterImage> }> {
  const kind = fileKind(path)
  if (kind !== 'drawing' && kind !== 'diagram') return { status: 'unsupported' }
  if (!files.has(path)) return { status: 'missing' }
  const content = files.get(kind === 'diagram' ? companionPath(path) : path)
  if (content === undefined) return { status: 'not_drawn' }
  const stale = kind === 'diagram' && drawnFromOtherSource(path, files)
  if (content.length > MAX_SCENE_CHARS) return { status: stale ? 'stale' : 'too_big' }
  let scene
  try {
    scene = parseDrawingScene(content)
  } catch {
    return { status: 'unreadable' }
  }
  const images=await drawingRasters(content)
  const drawn = drawingSvg(scene.elements, MAX_SVG_CHARS, { diagram: kind === 'diagram', images, background: scene.background })
  if (!('svg' in drawn)) return { status: stale ? 'stale' : drawn.problem }
  return { status: stale ? 'stale' : 'drawn', svg: drawn.svg, images }
}

/** What the view draws a diagram from: its source, with its canvas and layout record where they exist. */
function diagramSource(path: string, files: Map<string, string>): DiagramSource {
  const canvas = files.get(companionPath(path))
  if (canvas && canvas.length > MAX_SCENE_CHARS) return { source: files.get(path) ?? '' }
  const layout = files.get(sidecarPath(path))
  return { source: files.get(path) ?? '', ...(canvas !== undefined ? { canvas } : {}), ...(layout !== undefined ? { layout } : {}) }
}

/**
 * Draws the first MAX_EMBEDS different files the refs name, reading them
 * (and each diagram's companion) as the user in one query. `known` holds
 * contents already read. Their SVG goes in `room`, the characters of `_meta`
 * left for drawings, in the order the refs name them. A diagram whose canvas
 * is missing or out of date goes to the view to draw from its source
 * (`diagrams`), in what is left once the SVG is in. A drawing, or a diagram
 * with no canvas, that does not fit in what is left but would on its own is
 * deferred, for the view to load; one too big for that is not shown.
 */
async function drawEmbeds(
  supabase: SupabaseClient,
  projectId: string,
  refs: EmbedRef[],
  room: number,
  known: Record<string, string> = {}
): Promise<{ embeds: EmbedView[]; svgs: Record<string, string>; diagrams: Record<string, DiagramSource> }> {
  const drawn = [...new Set(refs.map((ref) => ref.path))].slice(0, MAX_EMBEDS)
  const files = new Map(Object.entries(known))
  const wanted = new Set(drawn.flatMap((path) => (fileKind(path) === 'diagram' ? [path, companionPath(path), sidecarPath(path)] : [path])))
  for (const path of files.keys()) wanted.delete(path)
  if (wanted.size > 0) {
    const { data, error } = await supabase
      .from('project_files')
      .select('path, content')
      .eq('project_id', projectId)
      .in('path', [...wanted])
    if (error) throw error
    for (const row of data ?? []) files.set(row.path, String(row.content ?? ''))
  }
  const svgs: Record<string, string> = {}
  const statuses = new Map<string, EmbedStatus>()
  const rasters = new Map<string, Record<string, RasterImage>>()
  let left = room
  for (const path of drawn) {
    const { status, svg, images } = await drawOne(path, files)
    if (status === 'stale' && images && Object.keys(images).length) rasters.set(path, images)
    const size = svg === undefined ? 0 : metaSize(path, svg)
    if (svg === undefined) statuses.set(path, status)
    else if (size > ALONE) statuses.set(path, 'too_big')
    else if (size > left) statuses.set(path, 'deferred')
    else {
      statuses.set(path, status)
      svgs[path] = svg
      left -= size
    }
  }
  const diagrams: Record<string, DiagramSource> = {}
  for (const path of drawn) {
    const status = statuses.get(path)
    if (status !== 'not_drawn' && status !== 'stale') continue
    let sent = diagramSource(path, files)
    if (rasters.has(path)) sent.images = rasters.get(path)
    let size = metaSize(path, sent)
    // The old SVG and the source needed to update it share one budget.
    // Keep hand edits in the canvas and layout together, even for a redraw.
    if (size > left && sent.canvas && sent.layout && size <= MAX_SCENE_CHARS) {
      const packed: DiagramSource = {
        ...sent, compressed: true,
        canvas: LZString.compressToBase64(sent.canvas),
        layout: LZString.compressToBase64(sent.layout),
      }
      const packedSize = metaSize(path, packed)
      if (packedSize < size) {
        sent = packed
        size = packedSize
      }
    }
    if (size <= left) {
      diagrams[path] = sent
      left -= size
    } else if (size <= ALONE && (!svgs[path] || room < ALONE)) {
      // The view can request the file on its own, with a fresh budget.
      statuses.set(path, 'deferred')
    }
  }
  const embeds = refs.map((ref) => ({ ...ref, url: fileUrl(projectId, ref.path), status: statuses.get(ref.path) ?? 'not_shown' }))
  return { embeds, svgs, diagrams }
}

/** show_file's and card_embed's answer for a path with no file the user can read. */
const noFile = (path: string) => errorResult(`No file at ${path} in this project. Use list_files to see what exists.`)

function notePreview(content: string, limit = content.length <= MAX_META_CHARS ? content.length : EXCERPT_LIMIT, prefix = '') {
  for (;;) {
    const truncated = limit < content.length
    const cut = truncated ? content.lastIndexOf('\n', limit) : -1
    const source = truncated ? content.slice(0, cut > 0 ? cut : limit) : content
    const meta: Record<string, unknown> = truncated ? {} : { [SOURCE_META_KEY]: source }
    const room = MAX_META_CHARS - JSON.stringify(meta).length
    const rendered = room > 0 ? renderNote(source, room) : null
    if (rendered) {
      meta[HTML_META_KEY] = prefix + rendered.html
      if (JSON.stringify(meta).length <= MAX_META_CHARS) return { source, truncated, rendered, meta }
    }
    // An excerpt has HTML only. A dense table can take several attempts, even under EXCERPT_LIMIT.
    limit = !truncated && source.length > EXCERPT_LIMIT ? EXCERPT_LIMIT : Math.floor(source.length / 2)
  }
}

/**
 * show_file's result for one file: the card's view of it, with the note's
 * HTML and source, the drawings drawn, and a component preview's sources.
 * `made`: create_and_show just created it, or update_and_show saved it,
 * which the model's text says.
 */
export async function showFilePayload(
  { supabase, userClaims }: ToolContext,
  project_id: string,
  path: string,
  { made, merged = false }: { made?: 'created' | 'updated'; merged?: boolean } = {}
): Promise<CallToolResult> {
  try {
    const { data, error } = await supabase
      .from('project_files')
      .select('path, content, kind, asset, version, updated_at')
      .eq('project_id', project_id)
      .eq('path', path)
      .maybeSingle()
    if (error) throw error
    if (!data) return noFile(path)
    const kind = data.kind === 'image' ? 'image' : fileKind(data.path)
    const url = fileUrl(project_id, data.path)
    const content = String(data.content ?? '')
    let note = kind === 'note' ? notePreview(content) : null
    // An MDX note shown whole whose components the HTML shows as text: the view previews them from these.
    const previewed = note?.rendered.mdx && !note.truncated && data.path.toLowerCase().endsWith('.mdx')
    const modules = previewed ? await componentSources(supabase, project_id, content) : null
    // Only a previewed note's custom components ask first, naming who last changed the files they come from.
    const shared = modules ? await sharedWithUser(supabase, project_id, userClaims?.id) : false
    const editors = shared && modules ? await componentEditors(supabase, project_id, [data.path, ...Object.keys(modules)], userClaims?.id) : null
    // The view's part of the result, which the drawings fit beside.
    let meta = note?.meta ?? {}
    // Component files that would take it past the cap, where a chat may show no card at all, stay out:
    // the view then shows the HTML, which starts by saying why.
    const components = modules && { modules, ...(editors ? { editors } : {}) }
    const componentsSent = components !== null && JSON.stringify({ ...meta, [COMPONENTS_META_KEY]: components }).length <= MAX_META_CHARS
    if (componentsSent) meta[COMPONENTS_META_KEY] = components
    else if (components && note) {
      meta[HTML_META_KEY] = COMPONENTS_TOO_BIG + note.rendered.html
      if (JSON.stringify(meta).length > MAX_META_CHARS) {
        note = notePreview(content, Math.min(EXCERPT_LIMIT, content.length - 1), COMPONENTS_TOO_BIG)
        meta = note.meta
      }
    }
    const refs: EmbedRef[] = note?.rendered.embeds ?? (kind === 'drawing' || kind === 'diagram' ? [{ kind, path: data.path }] : [])
    const { embeds, svgs, diagrams } =
      refs.length > 0 ? await drawEmbeds(supabase, project_id, refs, roomBeside(meta), { [data.path]: content }) : { embeds: [], svgs: {}, diagrams: {} }
    if (Object.keys(svgs).length > 0) meta[SVG_META_KEY] = svgs
    if (Object.keys(diagrams).length > 0) meta[D2_META_KEY] = diagrams
    const imageRefs=kind==='image'?[{key:data.path,path:data.path}]:note?await imageReferences(note.source,data.path,componentsSent?modules??{}:{}):[]
    const imageResult=imageRefs.length?await imageViews(supabase,project_id,imageRefs,Math.max(0,MAX_META_CHARS-JSON.stringify(meta).length-100),kind==='image'?data.version:undefined):null
    if(imageResult&&Object.keys(imageResult.previews).length) meta[IMAGES_META_KEY]=imageResult.previews
    return {
      content: [
        {
          type: 'text',
          text:
            made === 'created'
              ? `Created ${data.path} (version ${data.version}) and showed it to the user. Open it in elaborat.ing: ${url}`
              : made === 'updated'
                ? `Saved ${data.path} as version ${data.version} and showed it to the user. ${
                    merged ? 'Others changed it at the same time, and their changes were kept beside the new ones. Read it again before changing it. ' : ''
                  }Open it in elaborat.ing: ${url}`
                : `Showing ${data.path} (version ${data.version}) to the user. Open it in elaborat.ing: ${url}`,
        },
      ],
      structuredContent: {
        project_id,
        path: data.path,
        ...(merged ? { merged } : {}),
        kind,
        version: data.version,
        updated_at: data.updated_at ?? null,
        url,
        truncated: note?.truncated ?? false,
        embeds,
        ...(imageResult?{images:imageResult.images}:{}),
        ...(kind==='image'?{asset:data.asset}:{}),
        ...(componentsSent ? { shared } : {}),
      },
      ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
    }
  } catch (error) {
    return runtimeErrorResult(error)
  }
}

/**
 * card_embed's result: the drawing or diagram at `path` as show_file draws it
 * shown on its own, read as the user with the same limits, for the view to
 * show where a note's link to it was (`deferred`). Its SVG, or what the view
 * draws a diagram from, goes in structuredContent, not `_meta`: a host may
 * leave `_meta` out of the result of a call the view makes (ChatGPT left it
 * out of the result it passes the view until May 2026). Only the view calls
 * this tool, so the model never reads its result.
 */
export async function cardEmbedPayload({ supabase }: ToolContext, project_id: string, path: string): Promise<CallToolResult> {
  const kind = fileKind(path)
  if (kind !== 'drawing' && kind !== 'diagram') return errorResult(`${path} is not a drawing or a diagram.`)
  try {
    const { data, error } = await supabase.from('project_files').select('path, content').eq('project_id', project_id).eq('path', path).maybeSingle()
    if (error) throw error
    if (!data) return noFile(path)
    const drawn = await drawEmbeds(supabase, project_id, [{ kind, path: data.path }], ALONE, { [data.path]: String(data.content ?? '') })
    const svg = drawn.svgs[data.path]
    const diagram = drawn.diagrams[data.path]
    return {
      content: [{ type: 'text', text: `Sent ${data.path} to the card that shows it.` }],
      structuredContent: { path: data.path, status: drawn.embeds[0].status, ...(svg ? { svg } : {}), ...(diagram ? { diagram } : {}) },
    }
  } catch (error) {
    return runtimeErrorResult(error)
  }
}

export function registerFileView(server: McpServer, context: ToolContext): void {
  for (const [index, uri] of [FILE_VIEW_URI, ...OLD_FILE_VIEW_URIS].entries()) {
    server.registerResource(
      index === 0 ? 'file_view' : `file_view_${index}`,
      uri,
      {
        title: 'File view',
        description:
          'A view of one file with a link to open it in elaborat.ing; notes can be edited in it, and components are previewed. ' +
          'Used by show_file, preview_component, create_and_show and update_and_show.',
        mimeType: MCP_APP_MIME_TYPE,
      },
      () => ({
        contents: [
          {
            uri,
            mimeType: MCP_APP_MIME_TYPE,
            text: FILE_VIEW_HTML,
            // The view draws its own card, so the host adds no frame of its own.
            _meta: FILE_VIEW_META,
          },
        ],
      })
    )
  }

  server.registerTool(
    'show_file',
    {
      title: 'Show file',
      description:
        'Show one file to the user in the chat as a card with a link to open it in elaborat.ing. ' +
        'Notes are rendered, and drawings and diagrams are drawn, also where a note embeds them. ' +
        "An MDX note's components, built in or imported from the project's files, are previewed where the chat allows it. " +
        'Where the chat allows it, the user can edit a note in the card and save it.',
      inputSchema: z.object({ project_id: projectId, path }),
      annotations: { title: 'Show file', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      _meta: { ...VIEW_CALLABLE, ui: { ...VIEW_CALLABLE.ui, resourceUri: FILE_VIEW_URI } },
    },
    ({ project_id, path }) => showFilePayload(context, project_id, path)
  )

  server.registerTool(
    'create_and_show',
    {
      title: 'Create and show',
      description:
        'Create a new note (.mdx or .md), drawing (.excalidraw) or diagram (.d2) and show it to the user in the chat as a card, ' +
        'which renders incoming content while it is being written where the chat allows that. It only creates: a file already at the path is not changed. ' +
        "Drawings accept short-form elements: a shape with a label and no size, or an arrow with from and to. These become full saved elements: the shape sized to its label, " +
        'the label a text bound to it, and the arrow placed and bound. ' +
        'Existing file content is never overwritten.',
      inputSchema: z.object({
        project_id: projectId,
        path,
        content: z.string().describe('The complete content of the new file.'),
        mutation_id: mutationId,
      }),
      annotations: { title: 'Create and show', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // The model's tool only: the view never calls it.
      _meta: { ui: { resourceUri: FILE_VIEW_URI, visibility: ['model'] } },
    },
    async ({ project_id, path, content, mutation_id }) => {
      if (!SHOWN_AS_MADE.test(path)) return errorResult('Use write_file for this file.')
      try {
        // A put without base_version only creates: the database refuses it where a file exists.
        const { data, error } = await context.supabase.rpc('save_files', {
          project_id,
          mutation_id: mutation_id ?? crypto.randomUUID(),
          changes: [{ op: 'put', path, content: completeFile(path, content) }],
        })
        if (error) throw error
        if (data?.status === 'conflict') {
          return errorResult(`A file already exists at ${path}. Nothing was saved. To change it, read it and use update_and_show or write_file with base_version.`)
        }
        return withSyntaxAdvice(await showFilePayload(context, project_id, path, { made: 'created' }), noteSyntaxProblems([{ path, content }]))
      } catch (error) {
        if (error instanceof DrawError) return errorResult(error.message)
        return runtimeErrorResult(error)
      }
    }
  )

  server.registerTool(
    'update_and_show',
    {
      title: 'Change and show',
      description:
        'Change a note (.mdx or .md), drawing (.excalidraw) or diagram (.d2) and show it to the user in the chat as a card, ' +
        'which renders incoming changes where the chat allows that: unchanged content appears at once, followed by the changes. ' +
        'The complete replacement content and current base_version are required. A stale base_version returns a conflict without saving changes. ' +
        'The exception is a note people are typing in: what they changed since base_version is kept beside the new content, ' +
        'merged is true in the result, and only a passage changed on both sides is a conflict.',
      inputSchema: z.object({
        project_id: projectId,
        path,
        base_version: baseVersion,
        content: z.string().describe('The complete new content of the file.'),
        mutation_id: mutationId,
      }),
      // It overwrites the file, so it is destructive, as write_file is.
      annotations: { title: 'Change and show', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      // The model's tool only: the view never calls it.
      _meta: { ui: { resourceUri: FILE_VIEW_URI, visibility: ['model'] } },
    },
    async ({ project_id, path, base_version, content, mutation_id }) => {
      if (!SHOWN_AS_MADE.test(path)) return errorResult('Use write_file for this file.')
      try {
        // The same save as write_file's: a put with the version the agent read.
        const data = await saveMerging(
          saveClient(context.supabase, project_id),
          [{ op: 'put', path, content: completeFile(path, content), base_version }],
          mutation_id
        )
        if (data?.status === 'conflict') {
          const current = data.conflicts?.[0]?.current
          // A version for a file that is not there: nothing to change.
          if (!current) return errorResult(`No file at ${path} in this project. Nothing was saved. To make a new file, use create_and_show.`)
          // write_file's conflict result, after a line the card shows the person.
          return {
            content: [
              { type: 'text', text: `Someone changed ${path} first: it is now version ${current.version}. Nothing was saved. Read it again, merge, and retry.` },
              { type: 'text', text: JSON.stringify(data) },
            ],
            structuredContent: data,
          }
        }
        const merged = data?.merged ?? []
        const shown = await showFilePayload(context, project_id, path, { made: 'updated', merged: merged.length > 0 })
        return withSyntaxAdvice(shown, noteSyntaxProblems(await textsNow(context.supabase, project_id, merged, [{ path, content }])))
      } catch (error) {
        if (error instanceof DrawError) return errorResult(error.message)
        return runtimeErrorResult(error)
      }
    }
  )

  // For the view only: one drawing or diagram a note embeds that did not fit
  // in show_file's result, which the view loads to show where its link was.
  server.registerTool(
    'card_embed',
    {
      title: 'Card embed',
      description:
        'Read one drawing or diagram embedded in a note for the file view when it did not fit in the initial result. This app-only tool supplies deferred embedded content.',
      inputSchema: z.object({ project_id: projectId, path }),
      annotations: { title: 'Card embed', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { visibility: ['app'] }, 'openai/widgetAccessible': true },
    },
    ({ project_id, path }) => cardEmbedPayload(context, project_id, path)
  )
}
