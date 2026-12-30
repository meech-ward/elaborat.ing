import { cornerRadius } from "./drawingCorners.ts"
import rough from 'npm:roughjs@4.6.6'
import type { RoughGenerator } from 'npm:roughjs@4.6.6/bin/generator.js'

// Reading the scene is shared with search's indexing.
export { parseDrawing } from '../../_shared/drawing.ts'

// Draws a saved Excalidraw scene as SVG on the server, for the file view.
// The view runs in the host's sandbox with no network, so it gets finished
// SVG markup, not a renderer. Shapes go through roughjs, the library
// Excalidraw draws with, with the element's own seed and options, so they
// keep their hand-drawn look. Text names Excalifont, which the view carries
// for Latin text, then the reader's system fonts. A frame gets an outline
// in a diagram, where it represents a container. In a diagram, a shape the
// generator left without a fill (as
// the app saves it, src/features/structured/emitter.ts) is filled as the app
// shows it: the fill carries a class, `d2-fill` (`d2-fill2` inside a
// container), that the view paints in its palette's diagram colour.
// The options mirror Excalidraw 0.18's renderer (element/src/shape.ts).

export type RasterImage = {dataURL:string;width:number;height:number}
type Element = Record<string, unknown>
type Point = [number, number]

// The package's CommonJS entry is the rough object itself; its types describe it as a default export.
const generator = (rough as unknown as { generator(): RoughGenerator }).generator()
type Drawable = ReturnType<typeof generator.rectangle>
type Options = NonNullable<Parameters<typeof generator.rectangle>[4]>
type OpSet = Drawable['sets'][number]

/** Elements drawn at most; a bigger scene is not drawn. */
export const MAX_ELEMENTS = 3000
/**
 * Characters of SVG markup at most; a bigger drawing is not shown. Under the
 * file view's cap on a result's `_meta` (fileView.ts MAX_META_CHARS), with
 * room for what JSON adds to it, so one drawing fits in a result of its own.
 */
export const MAX_SVG_CHARS = 110_000

const INK = '#1e1e1e'
const PADDING = 10

/** A shape the D2 generator made (src/features/structured/generated.ts). */
const GENERATED = /^d2:/
/** Shapes the app fills (src/features/structured/presentation.ts). */
const FILLED = new Set(['rectangle', 'ellipse', 'diamond'])
/** The default palette's diagram fills, until the view paints its own. */
const DIAGRAM_FILL = { 'd2-fill': '#dcf5e8', 'd2-fill2': '#edf0ee' } as const
type FillClass = keyof typeof DIAGRAM_FILL

/** The class for a generated diagram shape's fill, or null when it keeps its own. */
function diagramFill(element: Element): FillClass | null {
  if (!FILLED.has(String(element.type)) || !GENERATED.test(String(element.id ?? ''))) return null
  if (element.backgroundColor !== 'transparent') return null
  return element.frameId ? 'd2-fill2' : 'd2-fill'
}

const num = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const fmt = (value: number): string => String(Math.round(value * 100) / 100)
const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (text: string) => escapeText(text).replace(/"/g, '&quot;')

const COLOR = /^(#[0-9a-f]{3,8}|[a-z]{3,20}|(rgb|rgba|hsl|hsla)\([\d\s.,%/-]{1,60}\))$/i

/** A colour safe to write into an attribute, or null for none. */
function color(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.toLowerCase() === 'transparent' || !COLOR.test(trimmed)) return null
  return trimmed
}

/** The element's ink: its stroke colour, none when transparent, else Excalidraw's default. */
function ink(element: Element): string {
  const value = element.strokeColor
  if (typeof value === 'string' && value.trim().toLowerCase() === 'transparent') return 'none'
  return color(value) ?? INK
}

function points(element: Element): Point[] {
  const raw = Array.isArray(element.points) ? element.points : []
  return raw
    .filter((point): point is unknown[] => Array.isArray(point) && point.length >= 2)
    .map((point) => [num(point[0]), num(point[1])] as Point)
}

function adjustRoughness(element: Element, width: number, height: number, linear: boolean): number {
  const roughness = num(element.roughness, 1)
  const max = Math.max(width, height)
  const min = Math.min(width, height)
  if ((min >= 20 && max >= 50) || (min >= 15 && !!element.roundness && !linear) || (linear && max >= 50)) return roughness
  return Math.min(roughness / (max < 10 ? 3 : 2), 2.5)
}

const FILL_STYLES = new Set(['hachure', 'cross-hatch', 'solid', 'zigzag', 'dots', 'dashed', 'zigzag-line'])

function roughOptions(element: Element, width: number, height: number, linear: boolean, fillClass: FillClass | null = null): Options {
  const strokeWidth = num(element.strokeWidth, 2)
  const style = element.strokeStyle
  const solid = style !== 'dashed' && style !== 'dotted'
  const roughness = adjustRoughness(element, width, height, linear)
  return {
    seed: Math.max(1, Math.floor(num(element.seed, 1))),
    strokeLineDash: style === 'dashed' ? [8, 8 + strokeWidth] : style === 'dotted' ? [1.5, 6 + strokeWidth] : undefined,
    disableMultiStroke: !solid,
    strokeWidth: solid ? strokeWidth : strokeWidth + 0.5,
    fillWeight: strokeWidth / 2,
    hachureGap: strokeWidth * 4,
    roughness,
    stroke: ink(element),
    preserveVertices: roughness < 2,
    fill: fillClass ? DIAGRAM_FILL[fillClass] : (color(element.backgroundColor) ?? undefined),
    fillStyle: FILL_STYLES.has(String(element.fillStyle)) ? String(element.fillStyle) : 'hachure',
  }
}

function drawableSvg(drawable: Drawable, fillClass: FillClass | null = null): string {
  const options = drawable.options
  const marked = fillClass ? ` class="${fillClass}"` : ''
  return drawable.sets
    .map((set: OpSet) => {
      const d = generator.opsToPath(set, 1)
      if (set.type === 'path') {
        const dash = options.strokeLineDash ? ` stroke-dasharray="${options.strokeLineDash.join(' ')}"` : ''
        return `<path d="${d}" stroke="${escapeAttr(options.stroke)}" stroke-width="${fmt(options.strokeWidth)}" fill="none"${dash}/>`
      }
      if (set.type === 'fillPath') {
        const rule = drawable.shape === 'curve' || drawable.shape === 'polygon' ? ' fill-rule="evenodd"' : ''
        return `<path d="${d}" stroke="none" fill="${escapeAttr(options.fill ?? 'none')}"${rule}${marked}/>`
      }
      const weight = options.fillWeight < 0 ? options.strokeWidth / 2 : options.fillWeight
      return `<path d="${d}" stroke="${escapeAttr(options.fill ?? 'none')}" stroke-width="${fmt(weight)}" fill="none"${fillClass ? ` class="${fillClass}-sketch"` : ''}/>`
    })
    .join('')
}

/** Excalidraw's elbow arrow: straight segments with rounded corners. */
function elbowPath(pts: Point[], radius: number): string {
  const horizontal = (a: Point, b: Point) => Math.abs(a[0] - b[0]) >= Math.abs(a[1] - b[1])
  const step = (point: Point, toward: Point, corner: number): Point =>
    horizontal(point, toward)
      ? [point[0] + (toward[0] < point[0] ? -corner : corner), point[1]]
      : [point[0], point[1] + (toward[1] < point[1] ? -corner : corner)]
  const d = [`M ${pts[0][0]} ${pts[0][1]}`]
  for (let i = 1; i < pts.length - 1; i++) {
    const [prev, point, next] = [pts[i - 1], pts[i], pts[i + 1]]
    const corner = Math.min(radius, Math.hypot(next[0] - point[0], next[1] - point[1]) / 2, Math.hypot(prev[0] - point[0], prev[1] - point[1]) / 2)
    const before = step(point, prev, corner)
    const after = step(point, next, corner)
    d.push(`L ${before[0]} ${before[1]}`, `Q ${point[0]} ${point[1]}, ${after[0]} ${after[1]}`)
  }
  const last = pts[pts.length - 1]
  d.push(`L ${last[0]} ${last[1]}`)
  return d.join(' ')
}

const rotate = ([x, y]: Point, [cx, cy]: Point, angle: number): Point => [
  (x - cx) * Math.cos(angle) - (y - cy) * Math.sin(angle) + cx,
  (x - cx) * Math.sin(angle) + (y - cy) * Math.cos(angle) + cy,
]

/** A bound label follows the middle vertex or middle segment of its arrow.
 * Excalidraw can leave the text's stored coordinates behind when a box moves. */
function arrowCenter(arrow: Element): Point | null {
  const pts = points(arrow)
  if (pts.length < 2) return null
  const i = Math.floor(pts.length / 2)
  const a = pts[i]
  const b = pts[pts.length % 2 ? i : i - 1]
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
  const center: Point = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
  let middle: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  if (pts.length > 2 && pts.length % 2 === 0 && arrow.roundness && !arrow.elbowed) {
    // The middle of the drawn curve can be well outside the chord.
    // Use the same cubic as the body, without the random pen offsets.
    const segment = generator.curve(pts, { roughness: 0 }).sets[0]?.ops[i]
    if (segment?.op === 'bcurveTo') {
      const [x1, y1, x2, y2] = segment.data
      middle = [(b[0] + 3 * x1 + 3 * x2 + a[0]) / 8, (b[1] + 3 * y1 + 3 * y2 + a[1]) / 8]
    }
  }
  const [x, y] = rotate(middle, center, num(arrow.angle))
  return [num(arrow.x) + x, num(arrow.y) + y]
}

/** The arrowhead's tip and the point it points from, as Excalidraw finds them on the drawn curve. */
function arrowAxis(body: Drawable, pts: Point[], position: 'start' | 'end'): [Point, Point] {
  const ops = body.sets.find((set: OpSet) => set.type === 'path')?.ops ?? []
  const index = position === 'start' ? 1 : ops.length - 1
  const op = ops[index]
  const prev = ops[index - 1]
  if (op?.op === 'bcurveTo' && op.data.length === 6 && prev) {
    const p3: Point = [op.data[4], op.data[5]]
    const p2: Point = [op.data[2], op.data[3]]
    const p1: Point = [op.data[0], op.data[1]]
    const p0: Point = prev.op === 'bcurveTo' ? [prev.data[4], prev.data[5]] : [prev.data[0], prev.data[1]]
    const at = (t: number, i: 0 | 1) =>
      (1 - t) ** 3 * p3[i] + 3 * t * (1 - t) ** 2 * p2[i] + 3 * t ** 2 * (1 - t) * p1[i] + p0[i] * t ** 3
    return [position === 'start' ? p0 : p3, [at(0.3, 0), at(0.3, 1)]]
  }
  return position === 'start' ? [pts[0], pts[1]] : [pts[pts.length - 1], pts[pts.length - 2]]
}

function arrowhead(element: Element, body: Drawable, pts: Point[], position: 'start' | 'end', base: Options): Drawable[] {
  const kind = element[position === 'start' ? 'startArrowhead' : 'endArrowhead']
  if (typeof kind !== 'string' || pts.length < 2) return []
  const [[x2, y2], [x1, y1]] = arrowAxis(body, pts, position)
  const distance = Math.hypot(x2 - x1, y2 - y1)
  if (distance === 0) return []
  const [nx, ny] = [(x2 - x1) / distance, (y2 - y1) / distance]
  const size = kind === 'arrow' ? 25 : kind.startsWith('diamond') ? 12 : kind.startsWith('crowfoot_') ? 20 : 15
  const [tip, from] = position === 'end' ? [pts[pts.length - 1], pts[pts.length - 2]] : [pts[0], pts[1]]
  const segment = Math.hypot(tip[0] - from[0], tip[1] - from[1])
  const length = Math.min(size, segment * (kind.startsWith('diamond') ? 0.25 : 0.5))
  const back: Point = [x2 - nx * length, y2 - ny * length]
  const stroke = ink(element)
  const options: Options = { ...base, strokeLineDash: undefined, roughness: Math.min(1, base.roughness ?? 0) }
  if (kind === 'dot' || kind === 'circle' || kind === 'circle_outline') {
    const diameter = length + num(element.strokeWidth, 2) - 2
    const fill = kind === 'circle_outline' ? undefined : stroke
    return [generator.circle(x2, y2, diameter, { ...options, fill, fillStyle: 'solid', roughness: Math.min(0.5, base.roughness ?? 0) })]
  }
  const angle = ((kind === 'bar' ? 90 : kind === 'arrow' ? 20 : 25) * Math.PI) / 180
  if (kind === 'crowfoot_one' || kind === 'crowfoot_many' || kind === 'crowfoot_one_or_many') {
    const ends: Drawable[] = []
    if (kind !== 'crowfoot_one') {
      for (const side of [-angle, angle]) {
        const [x, y] = rotate([x2, y2], back, side)
        ends.push(generator.line(back[0], back[1], x, y, options))
      }
    }
    if (kind !== 'crowfoot_many') {
      const [x, y] = rotate(back, [x2, y2], -angle)
      const [u, v] = rotate(back, [x2, y2], angle)
      ends.push(generator.line(x, y, u, v, options))
    }
    return ends
  }
  const left = rotate(back, [x2, y2], -angle)
  const right = rotate(back, [x2, y2], angle)
  const fill = kind.endsWith('_outline') ? undefined : stroke
  if (kind.startsWith('triangle')) {
    return [generator.polygon([[x2, y2], left, right, [x2, y2]], { ...options, fill, fillStyle: 'solid' })]
  }
  if (kind.startsWith('diamond')) {
    const far = rotate([x2 - length * 2, y2], [x2, y2], Math.atan2(ny, nx))
    return [generator.polygon([[x2, y2], left, far, right, [x2, y2]], { ...options, fill, fillStyle: 'solid' })]
  }
  return [generator.line(left[0], left[1], x2, y2, options), generator.line(right[0], right[1], x2, y2, options)]
}

const HAND = "Excalifont, Virgil, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
const SANS = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"

function fontFamily(value: unknown): string {
  if (value === 3 || value === 8) return MONO
  if (value === 1 || value === 5) return HAND
  return SANS
}

function textSvg(element: Element, width: number, height: number, onArrow: boolean): string {
  // An arrow's label hides the arrow behind it, as in Excalidraw. The view
  // paints this box in its own panel colour.
  const cutout = onArrow
    ? `<rect class="label-bg" x="-3" y="-3" width="${fmt(width + 6)}" height="${fmt(height + 6)}" rx="4" fill="#ffffff"/>`
    : ''
  const fontSize = num(element.fontSize, 20)
  const lineHeight = fontSize * num(element.lineHeight, 1.25)
  const align = element.textAlign === 'center' ? 'middle' : element.textAlign === 'right' ? 'end' : 'start'
  const x = align === 'middle' ? width / 2 : align === 'end' ? width : 0
  const fill = escapeAttr(ink(element))
  return cutout + String(element.text ?? '')
    .split('\n')
    .map(
      (line, i) =>
        `<text x="${fmt(x)}" y="${fmt(i * lineHeight + lineHeight / 2)}" font-family="${fontFamily(element.fontFamily)}" ` +
        `font-size="${fmt(fontSize)}" fill="${fill}" text-anchor="${align}" dominant-baseline="central" style="white-space:pre">${escapeText(line)}</text>`
    )
    .join('')
}

/** One element's SVG in its own coordinates, and its box there. */
function elementSvg(element: Element, types: Map<unknown, unknown>, diagram: boolean, images:Record<string,RasterImage>): { body: string; box: Box; extent?: Box } | null {
  const width = Math.abs(num(element.width))
  const height = Math.abs(num(element.height))
  const box: [number, number, number, number] = [0, 0, width, height]
  const fillClass = diagram ? diagramFill(element) : null
  switch (element.type) {
    case 'frame': {
      if (!diagram) return null
      const options = { ...roughOptions(element, width, height, false), fill: undefined }
      return { body: drawableSvg(generator.rectangle(0, 0, width, height, options)), box }
    }
    case 'rectangle':
    case 'embeddable':
    case 'iframe': {
      const options = roughOptions(element, width, height, false, fillClass)
      if (!element.roundness) return { body: drawableSvg(generator.rectangle(0, 0, width, height, options), fillClass), box }
      const r = cornerRadius(Math.min(width, height), element)
      const d = `M ${r} 0 L ${width - r} 0 Q ${width} 0, ${width} ${r} L ${width} ${height - r} Q ${width} ${height}, ${width - r} ${height} L ${r} ${height} Q 0 ${height}, 0 ${height - r} L 0 ${r} Q 0 0, ${r} 0`
      return { body: drawableSvg(generator.path(d, options), fillClass), box }
    }
    case 'diamond': {
      const options = roughOptions(element, width, height, false, fillClass)
      const [tx, ty, rx, ry, bx, by, lx, ly] = [Math.floor(width / 2) + 1, 0, width, Math.floor(height / 2) + 1, Math.floor(width / 2) + 1, height, 0, Math.floor(height / 2) + 1]
      if (!element.roundness) return { body: drawableSvg(generator.polygon([[tx, ty], [rx, ry], [bx, by], [lx, ly]], options), fillClass), box }
      const v = cornerRadius(Math.abs(tx - lx), element)
      const h = cornerRadius(Math.abs(ry - ty), element)
      const d = `M ${tx + v} ${ty + h} L ${rx - v} ${ry - h} C ${rx} ${ry}, ${rx} ${ry}, ${rx - v} ${ry + h} L ${bx + v} ${by - h} C ${bx} ${by}, ${bx} ${by}, ${bx - v} ${by - h} L ${lx + v} ${ly + h} C ${lx} ${ly}, ${lx} ${ly}, ${lx + v} ${ly - h} L ${tx - v} ${ty + h} C ${tx} ${ty}, ${tx} ${ty}, ${tx + v} ${ty + h}`
      return { body: drawableSvg(generator.path(d, options), fillClass), box }
    }
    case 'ellipse': {
      const options = { ...roughOptions(element, width, height, false, fillClass), curveFitting: 1 }
      return { body: drawableSvg(generator.ellipse(width / 2, height / 2, width, height, options), fillClass), box }
    }
    case 'line':
    case 'arrow': {
      const pts = points(element)
      if (pts.length < 2) return null
      const xs = pts.map((p) => p[0])
      const ys = pts.map((p) => p[1])
      const lineBox: [number, number, number, number] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      const options = roughOptions(element, lineBox[2] - lineBox[0], lineBox[3] - lineBox[1], true)
      const first = pts[0]
      const last = pts[pts.length - 1]
      const loop = element.type === 'line' && pts.length > 2 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= 8
      if (!loop) options.fill = undefined
      let body: Drawable
      if (element.type === 'arrow' && element.elbowed === true) body = generator.path(elbowPath(pts, 16), { ...options, fill: undefined })
      else if (element.roundness) body = generator.curve(pts, options)
      else body = loop && options.fill ? generator.polygon(pts, options) : generator.linearPath(pts, options)
      const heads = element.type === 'arrow' ? [...arrowhead(element, body, pts, 'start', options), ...arrowhead(element, body, pts, 'end', options)] : []
      // A Bézier curve stays inside its control polygon. Include the
      // generated paths and both heads without moving the rotation pivot.
      const paths = [body, ...heads]
      const extent: Box = [...lineBox]
      for (const path of paths) for (const set of path.sets) for (const op of set.ops) {
        for (let i = 0; i < op.data.length; i += 2) {
          const x = op.data[i], y = op.data[i + 1]
          extent[0] = Math.min(extent[0], x)
          extent[1] = Math.min(extent[1], y)
          extent[2] = Math.max(extent[2], x)
          extent[3] = Math.max(extent[3], y)
        }
      }
      // Keep the element's original box when the ordinary margin covers the ink.
      const margin = PADDING - num(element.strokeWidth, 2) / 2
      const fits = !element.angle && extent.every((value, index) => Math.abs(value - lineBox[index]) <= margin)
      return { body: paths.map((drawable) => drawableSvg(drawable)).join(''), box: lineBox, extent: fits ? undefined : extent }
    }
    case 'freedraw': {
      const pts = points(element)
      if (pts.length === 0) return null
      const xs = pts.map((p) => p[0])
      const ys = pts.map((p) => p[1])
      const d = pts.length === 1
        ? `M ${fmt(pts[0][0])} ${fmt(pts[0][1])} l 0.01 0`
        : 'M ' + pts.map(([x, y]) => `${fmt(x)} ${fmt(y)}`).join(' L ')
      const stroke = escapeAttr(ink(element))
      const last = pts[pts.length - 1]
      const closed = pts.length > 2 && Math.hypot(pts[0][0] - last[0], pts[0][1] - last[1]) <= 8
      const box: Box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      const fill = closed && color(element.backgroundColor)
        ? drawableSvg(generator.polygon(pts, { ...roughOptions(element, box[2] - box[0], box[3] - box[1], true), stroke: 'none' }))
        : ''
      const body = fill + `<path d="${d}" stroke="${stroke}" stroke-width="${fmt(num(element.strokeWidth, 2) * 3)}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
      return { body, box }
    }
    case 'text':
      return { body: textSvg(element, width, height, types.get(element.containerId) === 'arrow'), box }
    case 'image': {
      const image=typeof element.fileId==='string'?images[element.fileId]:undefined
      if(image && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(image.dataURL) && image.dataURL.length<=44000) {
        const crop=element.crop&&typeof element.crop==='object'?element.crop as Record<string,unknown>:null
        const naturalWidth=num(crop?.naturalWidth,image.width),naturalHeight=num(crop?.naturalHeight,image.height)
        const cropX=Math.max(0,num(crop?.x)),cropY=Math.max(0,num(crop?.y))
        const cropWidth=num(crop?.width,naturalWidth),cropHeight=num(crop?.height,naturalHeight)
        if(naturalWidth>0&&naturalHeight>0&&cropWidth>0&&cropHeight>0&&cropX+cropWidth<=naturalWidth+0.01&&cropY+cropHeight<=naturalHeight+0.01) {
          const scale=Array.isArray(element.scale)?element.scale:[]
          const sx=scale[0]===-1?-1:1,sy=scale[1]===-1?-1:1
          const body=`<g transform="translate(${fmt(sx<0?width:0)} ${fmt(sy<0?height:0)}) scale(${sx} ${sy})"><svg width="${fmt(width)}" height="${fmt(height)}" viewBox="${fmt(cropX)} ${fmt(cropY)} ${fmt(cropWidth)} ${fmt(cropHeight)}" preserveAspectRatio="none" overflow="hidden"><image width="${fmt(naturalWidth)}" height="${fmt(naturalHeight)}" href="${escapeAttr(image.dataURL)}" preserveAspectRatio="none"/></svg></g>`
          return {body,box}
        }
      }
      return { body: `<rect width="${fmt(width)}" height="${fmt(height)}" rx="8" stroke="#868e96" stroke-width="1.5" stroke-dasharray="6 6" fill="none"/>`, box }
    }
    default:
      return null
  }
}

export type DrawingSvg = { svg: string } | { problem: 'empty' | 'too_big' }

/** The box an element covers in the scene, turned with it: [minX, minY, maxX, maxY]. */
export type Box = [number, number, number, number]

/**
 * One element as drawn in the scene: its `<g>`, placed and turned, and the
 * box it covers there; null when it draws nothing. `types` maps the scene's
 * element ids to their types (a text on an arrow gets a backing). The chat
 * card's live view draws with this too, so what it draws is what the saved
 * card shows.
 */
export function drawElement(element: Element, types: Map<unknown, unknown>, diagram = false, images:Record<string,RasterImage>={}): { part: string; box: Box } | null {
  const drawn = elementSvg(element, types, diagram, images)
  if (!drawn) return null
  const x = num(element.x)
  const y = num(element.y)
  const angle = num(element.angle)
  const [bx1, by1, bx2, by2] = drawn.extent ?? drawn.box
  const center: Point = [(drawn.box[0] + drawn.box[2]) / 2, (drawn.box[1] + drawn.box[3]) / 2]
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const corner of [[bx1, by1], [bx2, by1], [bx2, by2], [bx1, by2]] as Point[]) {
    const [cx, cy] = rotate(corner, center, angle)
    box[0] = Math.min(box[0], x + cx)
    box[1] = Math.min(box[1], y + cy)
    box[2] = Math.max(box[2], x + cx)
    box[3] = Math.max(box[3], y + cy)
  }
  const turn = angle ? ` rotate(${fmt((angle * 180) / Math.PI)} ${fmt(center[0])} ${fmt(center[1])})` : ''
  const opacity = num(element.opacity, 100)
  const fade = opacity < 100 ? ` opacity="${fmt(Math.max(0, opacity) / 100)}"` : ''
  return { part: `<g transform="translate(${fmt(x)} ${fmt(y)})${turn}"${fade}>${drawn.body}</g>`, box }
}

/** The SVG around drawn parts that cover `box`, with a margin. */
function svgAround(parts: string, [minX, minY, maxX, maxY]: Box, background?: string): string {
  const [vx, vy] = [minX - PADDING, minY - PADDING]
  const [vw, vh] = [maxX - minX + PADDING * 2, maxY - minY + PADDING * 2]
  const paint = color(background)
  const canvas = paint ? `<rect class="canvas" x="${fmt(vx)}" y="${fmt(vy)}" width="${fmt(vw)}" height="${fmt(vh)}" fill="${escapeAttr(paint)}"/>` : ''
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${fmt(vx)} ${fmt(vy)} ${fmt(vw)} ${fmt(vh)}" ` +
    `width="${fmt(vw)}" height="${fmt(vh)}">${canvas}${parts}</svg>`
  )
}

/**
 * The scene as one SVG on a transparent or saved background, or why it is not drawn.
 * A diagram's canvas (`diagram`) gets its generated shapes filled.
 */
export function drawingSvg(elements: Element[], maxChars = MAX_SVG_CHARS, { diagram = false, images = {}, background }: { diagram?: boolean; background?: string; images?:Record<string,RasterImage> } = {}): DrawingSvg {
  if (elements.length > MAX_ELEMENTS) return { problem: 'too_big' }
  const types = new Map(elements.map((element) => [element.id, element.type]))
  const centers = new Map(elements.filter(element => element.type === 'arrow' && typeof element.id === 'string')
    .map(arrow => [arrow.id, arrowCenter(arrow)]))
  const parts: { id: unknown; box: Box; part: string }[] = []
  const labels: { placed: Element; box: Box; part: string }[] = []
  const bounds: Box = [Infinity, Infinity, -Infinity, -Infinity]
  let size = 0
  for (const element of elements) {
    const center = element.type === 'text' && centers.get(element.containerId)
    const placed = center ? { ...element, x: center[0] - num(element.width) / 2, y: center[1] - num(element.height) / 2 } : element
    const drawn = drawElement(placed, types, diagram, images)
    if (!drawn) continue
    bounds[0] = Math.min(bounds[0], drawn.box[0])
    bounds[1] = Math.min(bounds[1], drawn.box[1])
    bounds[2] = Math.max(bounds[2], drawn.box[2])
    bounds[3] = Math.max(bounds[3], drawn.box[3])
    size += drawn.part.length
    if (size > maxChars) return { problem: 'too_big' }
    if (center) labels.push({ placed, ...drawn })
    else parts.push({ id: element.id, ...drawn })
  }
  if (parts.length === 0) return { problem: 'empty' }
  // A label on an empty canvas can use the panel colour. Over any other
  // artwork, cut its gap in just the arrow, in scene coordinates.
  for (const label of labels) {
    const arrow = parts.find(part => part.id === label.placed.containerId)
    if (!arrow) continue
    const [x, y, right, bottom] = label.box
    if (!background && !parts.some(part => part !== arrow &&
      part.box[2] >= x - 3 && part.box[0] <= right + 3 && part.box[3] >= y - 3 && part.box[1] <= bottom + 3)) continue
    const id = 'gap-' + crypto.randomUUID()
    const [a, b, c, d] = arrow.box
    const area = `x="${fmt(a - PADDING)}" y="${fmt(b - PADDING)}" width="${fmt(c - a + 2 * PADDING)}" height="${fmt(d - b + 2 * PADDING)}"`
    const mask = `<mask id="${id}" maskUnits="userSpaceOnUse" ${area}><rect ${area} fill="white"/>` +
      `<rect x="${fmt(x - 3)}" y="${fmt(y - 3)}" width="${fmt(right - x + 6)}" height="${fmt(bottom - y + 6)}" rx="4" fill="black"/></mask>`
    const masked = `${mask}<g mask="url(#${id})">${arrow.part}</g>`
    const words = drawElement({ ...label.placed, containerId: null }, types, diagram, images)!.part
    size += masked.length - arrow.part.length + words.length - label.part.length
    if (size > maxChars) return { problem: 'too_big' }
    arrow.part = masked
    label.part = words
  }
  const svg = svgAround([...parts, ...labels].map(item => item.part).join(''), bounds, background)
  return svg.length > maxChars ? { problem: 'too_big' } : { svg }
}
