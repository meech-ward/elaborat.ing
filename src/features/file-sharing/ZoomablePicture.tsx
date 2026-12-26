import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Maximize, Minus, MoveHorizontal, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { VIEW_ZOOM_STEP } from '@/features/rendered/resourceViewer'

/** How it opens, all of it, its full width, or the scale someone zoomed to (1 is the picture's own size). */
type Choice = 'start' | 'fit' | 'width' | number
type Point = { x: number; y: number }
const TOUCHES = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const
const GESTURES = ['gesturestart', 'gesturechange'] as const
const MARGIN = 16
/** Narrower than this, the zoom controls go above the page's own bar instead of between its two ends. */
const BESIDE_BAR = 860
/** In a window with less room than this between the bars, all of a picture would be too small to see: it scrolls instead. */
const LEAST_ROOM = 160
/** At its limit a zoom button stays in the keyboard's reach, so the keys go on working there. */
const STEP = 'size-10 data-disabled:pointer-events-none data-disabled:opacity-45'

/**
 * A drawing, diagram or image on a page of its own. It opens with all of it in
 * the window or, with `fullHeight`, at its own size (at most the page's width)
 * from the top. Zooming makes it larger inside a scrolling area, so moving
 * around in it is the browser's own scrolling, with its keys and momentum.
 */
export function ZoomablePicture({ src, alt, label, width, height, fullHeight = false, bottomInset = 0 }: {
  src: string; alt: string; label: string; width: number; height: number; fullHeight?: boolean
  /** The height of the page's own bar over the bottom. */
  bottomInset?: number
}) {
  const areaRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLImageElement>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  const [choice, setChoice] = useState<Choice>('start')
  const above = room.width < BESIDE_BAR
  const bottom = MARGIN + bottomInset + (above ? 52 : 0)
  const wide = Math.max(1, room.width - 2 * MARGIN) / width
  const fit = Math.min(wide, Math.max(LEAST_ROOM, room.height - MARGIN - bottom) / height)
  const start = fullHeight ? Math.min(1, wide) : fit
  const least = Math.min(fit, start), most = Math.max(2, wide, 4 * fit)
  /** The smallest it goes, by name: it follows the window when that changes size. */
  const smallest: Choice = fit <= start ? 'fit' : 'start'
  const scale = choice === 'start' ? start : choice === 'fit' ? fit : choice === 'width' ? wide : Math.min(most, Math.max(least, choice))

  // What the listeners below read, and the point of the picture that stays put while its size changes.
  const now = useRef({ scale, least, most, smallest })
  const held = useRef<{ part: Point; at: Point } | null>(null)
  useLayoutEffect(() => {
    now.current = { scale, least, most, smallest }
    const hold = held.current
    held.current = null
    if (!hold) return
    const box = imageRef.current!.getBoundingClientRect()
    areaRef.current!.scrollBy(box.x + hold.part.x * box.width - hold.at.x, box.y + hold.part.y * box.height - hold.at.y)
  })
  useLayoutEffect(() => {
    const area = areaRef.current!
    const measure = () => setRoom({ width: area.clientWidth, height: area.offsetHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(area)
    return () => observer.disconnect()
  }, [])

  /** Zoom by `factor`, with the point of the picture under `from` (or in the middle) coming to `to`. */
  const zoom = useCallback((factor: number, from?: Point, to = from) => {
    const area = areaRef.current!, { x, y } = area.getBoundingClientRect(), box = imageRef.current!.getBoundingClientRect()
    const middle = { x: x + area.clientWidth / 2, y: y + area.clientHeight / 2 }
    const point = from ?? middle, target = to ?? middle
    const { scale, least, most, smallest } = now.current
    const next = Math.min(most, Math.max(least, scale * factor))
    // It is as large or as small as it goes: two fingers still move it.
    if (next === scale) return area.scrollBy(point.x - target.x, point.y - target.y)
    held.current = { part: { x: (point.x - box.x) / box.width, y: (point.y - box.y) / box.height }, at: target }
    flushSync(() => setChoice(next === least ? smallest : next))
  }, [])

  useEffect(() => {
    const area = areaRef.current!
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : 1)
      zoom(Math.exp(-pixels * 0.01), { x: event.clientX, y: event.clientY })
    }
    // Safari sends a pinch on a trackpad as events of its own, with the size since it began. On a touch screen the fingers say it.
    let spread = 1, touching = false
    const onGesture = (event: Event) => {
      const { scale, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number }
      if (event.type === 'gesturechange' && !touching && scale > 0) zoom(scale / spread, { x: clientX, y: clientY })
      spread = scale
    }
    let pinch: { apart: number; middle: Point } | null = null
    const onTouch = (event: TouchEvent) => {
      touching = event.touches.length > 0
      if (event.touches.length !== 2) {
        pinch = null
        return
      }
      if (event.cancelable) event.preventDefault()
      const [a, b] = event.touches
      const next = { apart: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), middle: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 } }
      if (pinch && pinch.apart > 0 && next.apart > 0) zoom(next.apart / pinch.apart, pinch.middle, next.middle)
      pinch = next
    }
    // React listens to these passively; a zoom must keep the browser from scrolling or zooming the page.
    area.addEventListener('wheel', onWheel, { passive: false })
    for (const type of TOUCHES) area.addEventListener(type, onTouch, { passive: false })
    for (const type of GESTURES) area.addEventListener(type, onGesture)
    return () => {
      area.removeEventListener('wheel', onWheel)
      for (const type of TOUCHES) area.removeEventListener(type, onTouch)
      for (const type of GESTURES) area.removeEventListener(type, onGesture)
    }
  }, [zoom])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === '+' || event.key === '=') zoom(VIEW_ZOOM_STEP)
    else if (event.key === '-') zoom(1 / VIEW_ZOOM_STEP)
    else if (event.key === '0') setChoice('fit')
    else return
    event.preventDefault()
  }
  const percent = `${Math.round(scale * 100)}%`
  return <div className="relative h-full min-h-0">
    <div ref={areaRef} role="group" aria-label={label} tabIndex={0} onKeyDown={onKeyDown}
      className="grid h-full touch-pan-x touch-pan-y justify-items-center overflow-auto p-4 [align-content:safe_center] [scrollbar-gutter:stable] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      style={{ paddingBottom: bottom }}>
      <img ref={imageRef} src={src} alt={alt} draggable={false} className="block max-w-none" style={{ width: width * scale, height: height * scale }} />
    </div>
    <div role="group" aria-label="Zoom" onKeyDown={onKeyDown} className="absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-panel border border-border bg-panel/95 p-0.5 shadow-panel backdrop-blur-sm"
      style={{ bottom: `calc(max(12px, env(safe-area-inset-bottom)) + ${above ? 52 : 0}px)` }}>
      <Button variant="ghost" size="icon-lg" className={STEP} onClick={() => zoom(1 / VIEW_ZOOM_STEP)} disabled={scale <= least} focusableWhenDisabled aria-label="Zoom out" title="Zoom out (−)"><Minus aria-hidden="true" /></Button>
      <span role="status" aria-label={`Zoom ${percent}`} title="Of its own size" className="min-w-11 text-center text-xs tabular-nums">{percent}</span>
      <Button variant="ghost" size="icon-lg" className={STEP} onClick={() => zoom(VIEW_ZOOM_STEP)} disabled={scale >= most} focusableWhenDisabled aria-label="Zoom in" title="Zoom in (+)"><Plus aria-hidden="true" /></Button>
      <Button variant="ghost" size="sm" className="h-10 gap-1.5 px-2.5 text-xs sm:text-sm" onClick={() => setChoice('fit')} title="Show all of it (0)"><Maximize aria-hidden="true" className="size-4" />Fit</Button>
      <Button variant="ghost" size="icon-lg" className="size-10" onClick={() => setChoice('width')} aria-label="Fit width" title="Fit width"><MoveHorizontal aria-hidden="true" /></Button>
    </div>
  </div>
}
