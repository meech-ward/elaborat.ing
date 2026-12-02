import { toSvg } from 'html-to-image'
import { withExportSignal } from '../withExportSignal'
import { skipSnapshotChrome } from '../snapshotChrome'

const MAX_NODES = 1500
const MAX_DEPTH = 48
const MAX_EDGE = 4096
const MAX_PIXELS = 8_000_000
const MAX_BYTES = 5 * 1024 * 1024
const MAX_STYLE_BYTES = 2 * 1024 * 1024
const PNG = /^data:image\/(?:png|jpeg|webp|gif);base64,[\w+/]+=*$/i
const SVG_NS = 'http://www.w3.org/2000/svg'
const SVG_TAGS = new Set(
  'svg g path rect circle ellipse line polyline polygon text tspan defs clippath lineargradient radialgradient stop pattern mask title desc use'.split(
    ' ',
  ),
)
const SVG_ATTRS = new Set(
  'xmlns viewbox d x y x1 x2 y1 y2 cx cy r rx ry width height points fill fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-opacity opacity transform preserveaspectratio text-anchor dominant-baseline offset stop-color stop-opacity gradientunits gradienttransform patternunits patterntransform clippathunits maskunits maskcontentunits id clip-path mask href'.split(
    ' ',
  ),
)
const BLOCKED = new Set(
  'script style link meta base iframe object embed template noscript dialog option source track'.split(' '),
)
const FORM_CONTROL = new Set(['input', 'select', 'textarea'])
const HTML_TAGS = new Set(
  'div span p h1 h2 h3 h4 h5 h6 br hr figure figcaption section article aside header footer main strong b em i u s sub sup small code pre blockquote ul ol li dl dt dd table thead tbody tfoot tr th td'.split(
    ' ',
  ),
)
const STYLE =
  'display box-sizing position top right bottom left z-index width height min-width min-height max-width max-height padding margin border border-radius border-collapse border-spacing background-color background-image background-size background-position background-repeat box-shadow color font-family font-size font-weight font-style font-variant line-height letter-spacing word-spacing white-space word-break overflow-wrap text-align text-decoration text-transform text-indent text-shadow vertical-align list-style-type list-style-position opacity overflow overflow-x overflow-y align-items align-self align-content justify-content justify-items justify-self flex-direction flex-wrap flex-grow flex-shrink flex-basis order gap grid-template-columns grid-template-rows grid-auto-flow grid-auto-columns grid-auto-rows grid-column grid-row object-fit object-position transform transform-origin filter clip-path mask-image mask-size mask-position mask-repeat fill stroke stroke-width'.split(
    ' ',
  )
const encoder = new TextEncoder()

function problem(reason: string): never {
  const error = new Error(reason)
  error.name = 'ComponentCaptureError'
  throw error
}

function imageSource(image: HTMLImageElement): string {
  const url = image.currentSrc || image.getAttribute('src') || ''
  if (url.length > Math.ceil(MAX_BYTES / 3) * 4 + 64 || !PNG.test(url) || !image.complete || !image.naturalWidth)
    problem('An image was not available as embedded pixels.')
  return url
}

/** Read only the bundled, data-only @font-face declarations in the frame shell. */
function frameFonts(): string {
  const sheet = document.querySelector<HTMLStyleElement>('style[data-export-fonts]')?.textContent || ''
  if (
    sheet.length > MAX_STYLE_BYTES ||
    (sheet &&
      !/^(?:@font-face\{font-family:'[\w -]+';font-weight:[\d ]+;font-style:normal;font-display:swap;src:url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\('woff2'\)\})+$/.test(
        sheet,
      ))
  ) {
    problem('The embedded font could not be included safely.')
  }
  return sheet
}

let drawing = false

export async function captureComponent(island: HTMLElement, check: () => void, signal?: AbortSignal) {
  // Ignore the workbench's surrounding property controls when measuring a
  // component with one authored visual root. Multiple siblings keep their layout.
  const wrapper = island.querySelector(':scope > .custom-component') ?? island
  const children = [...wrapper.children].filter((child) => !skipSnapshotChrome(child))
  // Standalone SVG already has a validated vector-to-PNG export path.
  if (children.length === 1 && children[0] instanceof SVGSVGElement) return null
  const root =
    island.hasAttribute('data-fluid-object') && children.length === 1 && children[0] instanceof HTMLElement
      ? children[0]
      : island
  if (drawing) problem('The previous image is still being drawn.')
  check()
  const rect = root.getBoundingClientRect()
  const width = Math.ceil(rect.width),
    height = Math.ceil(rect.height)
  if (!(width > 0 && height > 0 && width <= MAX_EDGE && height <= MAX_EDGE && width * height <= MAX_PIXELS)) {
    problem('The component does not fit within the image dimensions.')
  }
  if (height > 1200 || height > Math.max(700, width * 2.5))
    problem('The component is too tall for a readable static image.')
  const ratio = Math.min(2, MAX_EDGE / width, MAX_EDGE / height, Math.sqrt(MAX_PIXELS / (width * height)))
  let nodes = 0,
    resources = 0,
    pixels = 0,
    styleBytes = 0,
    hasVisual = false
  const measure = (w: number, h: number, bytes: number) => {
    pixels += w * h
    resources += bytes
    if (!(w > 0 && h > 0) || pixels > MAX_PIXELS || resources > MAX_BYTES)
      problem('The component has too many image pixels or bytes.')
  }
  const copyStyle = (style: CSSStyleDeclaration, target: HTMLElement | SVGElement) => {
    for (const prop of STYLE) {
      const value = style.getPropertyValue(prop)
      if (!value) continue
      // Gradients and current computed colors are portable. External CSS
      // resources and generated content from DOM attributes are never copied.
      if (/(?:url|image|image-set|cross-fade|paint|-moz-element|element)\(/i.test(value)) {
        if (!(target instanceof SVGElement && /^url\(["']?#[\w.:-]+["']?\)$/.test(value))) {
          problem('The component uses a CSS resource that cannot be captured.')
        }
      }
      styleBytes += value.length
      if (styleBytes > MAX_STYLE_BYTES) problem('The component styles exceed the capture limit.')
      target.style.setProperty(prop, value)
    }
  }
  const pseudo = (source: Element, target: Element, kind: '::before' | '::after') => {
    const style = getComputedStyle(source, kind)
    if (!style.content || style.content === 'none' || style.content === 'normal' || style.display === 'none') return
    if (style.content !== '""' && style.content !== "''")
      problem('Text generated by CSS is kept in the interactive document.')
    const decoration = document.createElement('span')
    copyStyle(style, decoration)
    target.append(decoration)
  }
  const copy = (source: Node, depth: number): Node | null => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) problem('The component is too complex to capture.')
    if (nodes % 32 === 0) check()
    if (source.nodeType === Node.TEXT_NODE) {
      const text = source.nodeValue ?? ''
      styleBytes += encoder.encode(text).length
      if (styleBytes > MAX_STYLE_BYTES) problem('The component text exceeds the capture limit.')
      return document.createTextNode(text)
    }
    if (!(source instanceof Element)) return null
    const tag = source.localName.toLowerCase()
    if (
      BLOCKED.has(tag) ||
      skipSnapshotChrome(source) ||
      source.hasAttribute('hidden') ||
      (source.getAttribute('aria-hidden') === 'true' && tag !== 'svg') ||
      (tag === 'button' && source.parentElement?.localName === 'figcaption')
    )
      return null
    const style = getComputedStyle(source)
    if (style.display === 'none' || style.visibility === 'hidden') return null
    if (
      source instanceof HTMLElement &&
      ((style.overflowX === 'visible' && source.scrollWidth > source.clientWidth + 2) ||
        (style.overflowY === 'visible' && source.scrollHeight > source.clientHeight + 2)) &&
      source === root &&
      source.clientWidth &&
      source.clientHeight
    ) {
      problem('The component content extends beyond its image bounds.')
    }
    if (source.hasAttribute('contenteditable') && source.getAttribute('contenteditable') !== 'false')
      problem('An editable control cannot be captured safely.')
    if (source === root && style.transform !== 'none')
      problem('A transformed capture region cannot be measured reliably.')
    if (
      style.position === 'fixed' ||
      style.position === 'sticky' ||
      source.shadowRoot ||
      ['video', 'audio'].includes(tag)
    )
      problem('The component uses content outside the capture area.')
    let target: HTMLElement | SVGElement
    if (source instanceof HTMLImageElement) {
      const src = imageSource(source)
      measure(source.naturalWidth, source.naturalHeight, src.length * 0.75)
      target = document.createElement('img')
      ;(target as HTMLImageElement).src = src
    } else if (source instanceof HTMLCanvasElement) {
      measure(source.width, source.height, 0)
      const data = source.toDataURL('image/png')
      resources += data.length * 0.75
      if (resources > MAX_BYTES) problem('The component images exceed the capture limit.')
      target = document.createElement('img')
      ;(target as HTMLImageElement).src = data
    } else if (source.namespaceURI === SVG_NS) {
      if (!SVG_TAGS.has(tag)) problem('The component uses unsupported SVG content.')
      target = document.createElementNS(SVG_NS, source.localName)
      for (const attr of source.attributes) {
        const key = attr.localName.toLowerCase()
        if (!SVG_ATTRS.has(key)) continue
        if (
          (key === 'href' && !/^#[\w.:-]+$/.test(attr.value)) ||
          (/url\(/i.test(attr.value) && !/^url\(#[\w.:-]+\)$/.test(attr.value))
        )
          problem('The component uses an external SVG resource.')
        styleBytes += attr.value.length
        if (styleBytes > MAX_STYLE_BYTES) problem('The component SVG exceeds the capture limit.')
        target.setAttribute(attr.name, attr.value)
      }
    } else {
      target = document.createElement(HTML_TAGS.has(tag) ? tag : 'span')
    }
    copyStyle(style, target)
    if (FORM_CONTROL.has(tag)) {
      hasVisual = true
      // An empty, inert shape has neither form state nor browser autofill.
      // Read only layout and computed styling; never clone a live control.
      target.style.display = style.display === 'inline' ? 'inline-block' : style.display
      return target
    }
    if (
      ['form', 'canvas', 'svg'].includes(tag) ||
      style.display.includes('grid') ||
      style.display.includes('flex') ||
      (tag !== 'button' && (style.boxShadow !== 'none' || parseFloat(style.borderTopWidth) > 0))
    )
      hasVisual = true
    if (target instanceof HTMLImageElement) return target
    if (target instanceof HTMLElement) pseudo(source, target, '::before')
    for (const child of source.childNodes) {
      const kept = copy(child, depth + 1)
      if (kept) target.appendChild(kept)
    }
    if (target instanceof HTMLElement) pseudo(source, target, '::after')
    return target
  }
  const inert = copy(root, 0)
  if (!(inert instanceof HTMLElement) || !hasVisual) return null
  inert.style.margin = '0'
  inert.style.position = 'relative'
  inert.style.inset = 'auto'
  inert.style.boxSizing = 'border-box'
  inert.style.width = width + 'px'
  inert.style.height = height + 'px'
  check()
  // The staging tree stays detached. Computed styles have already been copied
  // from the live elements; the library must keep them while cloning again.
  // The library has no cancel method. Keep one in-flight canvas per frame,
  // and discard it as soon as it finishes if the owning request has ended.
  drawing = true
  // The package's toCanvas waits for requestAnimationFrame. Offscreen
  // cross-origin preview frames can suspend that clock indefinitely.
  const render = (async () => {
    const data = await toSvg(inert, {
      width,
      height,
      includeStyleProperties: [],
      fontEmbedCSS: frameFonts(),
      skipFonts: true,
    })
    check()
    const image = new Image()
    image.src = data
    await image.decode()
    check()
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(width * ratio)
    canvas.height = Math.floor(height * ratio)
    const context = canvas.getContext('2d')
    if (!context) problem('The component image could not be drawn.')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas
  })().finally(() => {
    drawing = false
  })
  let canvas: HTMLCanvasElement
  try {
    canvas = await withExportSignal(render, signal)
  } catch (error) {
    void render.then(
      (canvas) => {
        canvas.width = canvas.height = 0
      },
      () => {},
    )
    throw error
  }
  try {
    check()
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The PNG was unavailable.'))), 'image/png'),
    )
    if (!blob.size || blob.size > MAX_BYTES) problem('The captured component exceeds the PNG size limit.')
    check()
    return {
      png: new Uint8Array(await blob.arrayBuffer()),
      width,
      height,
      pixelWidth: canvas.width,
      pixelHeight: canvas.height,
    }
  } finally {
    canvas.width = canvas.height = 0
  }
}
