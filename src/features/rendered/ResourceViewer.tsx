/**
 * Resource viewer content (parent side).
 *
 * Rendered inside the parent's Base UI Dialog popup, so the overlay fills
 * the workbench instead of the isolated preview frame. A scoped callback can
 * keep a D2 draft on a writable project. No source enters the preview. The
 * SVG is shown through a Blob-backed `img`, never inserted as parent DOM.
 */
import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActionMenu, RoundIconButton } from "@/features/design-system";
import { useWorkbenchGeometry } from "@/features/workbench/WorkbenchPresentation";
import { darkPicture } from "@/features/drawings/presentation.ts";
import { useAppearance } from "../appearance";
import { DialogClose, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Pencil, Check, Maximize, Maximize2, Minimize2, MoreHorizontal, Minus, Plus, MoveHorizontal, X } from "lucide-react";
import {
  fitWidthView,
  stepViewScale,
  scaleViewAt,
  viewFor,
  MAX_VIEW_SCALE,
  type ViewChoice,
} from "./resourceViewer.ts";
import "./resourceViewer.css";

const DiagramSource = lazy(() => import("../source/DiagramSource"))

function kindForPath(path: string): "Drawing" | "Diagram" {
  return path.endsWith(".d2") ? "Diagram" : "Drawing";
}

/** The middle of the picture's place, in the window: what its pan and zoom are measured from. */
function pictureCentre(viewport: HTMLElement, image: HTMLElement) {
  const box = viewport.getBoundingClientRect();
  return { x: box.x + image.offsetLeft + image.offsetWidth / 2, y: box.y + image.offsetTop + image.offsetHeight / 2 };
}

export type DiagramEdit = { text: string; finish(content: string): Promise<string> }

export function ResourceViewer(props: { mobile: boolean; path: string; svg: string; onClose: () => void; editDiagram?: () => Promise<DiagramEdit>; editing?(pending: boolean): void }): React.ReactNode {
  const { path, onClose, editDiagram } = props;
  const [draft, setDraft] = useState<DiagramEdit | null>(null)
  const [source, setSource] = useState("")
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState("")
  const pending = busy || draft !== null
  const editing = props.editing
  useLayoutEffect(() => {
    editing?.(pending)
    return () => editing?.(false)
  }, [editing, pending])
  const svg = preview ?? props.svg
  async function edit() {
    if (busy || !editDiagram) return
    setBusy(true)
    setProblem("")
    try {
      if (draft) {
        if (source !== draft.text) setPreview(await draft.finish(source))
        setDraft(null)
      } else {
        const current = await editDiagram()
        setDraft(current)
        setSource(current.text)
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally { setBusy(false) }
  }
  // A resize must leave an open diagram draft and its controls available.
  const mobile = props.mobile || pending;
  const [focus, setFocus] = useState(false);
  if (!mobile && focus) setFocus(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { style: geometryStyle } = useWorkbenchGeometry();
  const back = useEffectEvent(() => {
    if (draft) { if (!busy) void edit(); return }
    if (menuOpen) setMenuOpen(false);
    else if (focus) setFocus(false);
    else onClose();
  });
  useEffect(() => {
    window.addEventListener("elaborating:canvas-back:v1", back);
    return () => {
      window.removeEventListener("elaborating:canvas-back:v1", back);
      window.dispatchEvent(new CustomEvent("elaborating:canvas-overlay:v1", { detail: { open: false, focused: false } }));
    };
  }, []);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("elaborating:canvas-overlay:v1", { detail: { open: true, focused: focus } }));
  }, [focus]);
  const [choice, setChoice] = useState<ViewChoice>("fit");
  const [size, setSize] = useState({ width: 0, height: 0, aspect: 1 });
  const widthView = fitWidthView(size.width, size.height, size.aspect);
  // Bound zoom relative to reading width, not a tiny whole-drawing fit.
  const maximumScale = widthView.scale * MAX_VIEW_SCALE;
  const view = viewFor(choice, widthView);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; x: number; y: number } | null>(null);

  useEffect(() => {
    const viewport = viewportRef.current;
    const image = imageRef.current;
    if (!viewport || !image) return;
    // Its place in the viewport, whatever it is panned and zoomed to.
    const measure = () => setSize({
      width: image.offsetWidth,
      height: image.offsetHeight,
      aspect: image.naturalWidth / image.naturalHeight || 1,
    });
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    image.addEventListener('load', measure);
    measure();
    return () => { observer.disconnect(); image.removeEventListener('load', measure); };
  }, []);

  // In dark, the picture shows as Excalidraw's dark export draws it, and
  // follows a change of light or dark while open.
  const dark = useAppearance().appearance.scheme === "dark";
  const shown = useMemo(() => (dark ? darkPicture(svg) : svg), [dark, svg]);

  // Parent-generated pixels only: a Blob URL keeps the SVG out of the
  // parent DOM (no innerHTML, no script execution). Revoked on cleanup.
  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const blob = new Blob([shown], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    image.src = url;
    return () => {
      image.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [shown]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const image = imageRef.current;
    if (!viewport || !image) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const deltaUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      if (!event.ctrlKey && !event.metaKey) {
        setChoice((current) => {
          const base = viewFor(current, widthView);
          return { ...base, x: base.x - event.deltaX * deltaUnit, y: base.y - event.deltaY * deltaUnit };
        });
        return;
      }
      const centre = pictureCentre(viewport, image);
      const anchor = { x: event.clientX - centre.x, y: event.clientY - centre.y };
      setChoice((current) => {
        const base = viewFor(current, widthView);
        return scaleViewAt(base, base.scale * Math.exp(-event.deltaY * deltaUnit * 0.01), anchor, anchor, maximumScale);
      });
    };
    // React's delegated wheel listener is passive. This surface owns only
    // canvas panning and modifier-wheel zoom, not document scrolling/zoom.
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [widthView, maximumScale]);

  const zoom = (direction: "in" | "out") =>
    setChoice((current) => {
      const base = viewFor(current, widthView);
      return scaleViewAt(base, stepViewScale(base.scale, direction, maximumScale), { x: 0, y: 0 }, { x: 0, y: 0 }, maximumScale);
    });
  const fit = () => {
    pinch.current = null;
    pointers.current.clear();
    setChoice("fit");
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    viewportRef.current?.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      };
    }
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(event.pointerId);
    if (!prev) return;
    const next = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, next);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const before = pinch.current;
      pinch.current = { distance, ...mid };
      const image = imageRef.current;
      if (image && before && before.distance > 0 && distance > 0) {
        const centre = pictureCentre(event.currentTarget, image);
        const from = { x: before.x - centre.x, y: before.y - centre.y };
        const to = { x: mid.x - centre.x, y: mid.y - centre.y };
        setChoice((current) => {
          const base = viewFor(current, widthView);
          return scaleViewAt(base, base.scale * (distance / before.distance), from, to, maximumScale);
        });
      }
      return;
    }
    pinch.current = null;
    // Single-pointer drag pans the zoomed image.
    setChoice((current) => {
      const base = viewFor(current, widthView);
      return { ...base, x: base.x + next.x - prev.x, y: base.y + next.y - prev.y };
    });
  };
  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key;
    if (!['+', '=', '-', '0', 'f', 'w', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return;
    event.preventDefault(); event.stopPropagation();
    if (key === '+' || key === '=') zoom('in');
    else if (key === '-') zoom('out');
    else if (key === '0' || key === 'f') fit();
    else if (key === 'w') setChoice("width");
    else setChoice(current => {
      const base = viewFor(current, widthView);
      return { ...base, x: base.x + (key === 'ArrowLeft' ? 80 : key === 'ArrowRight' ? -80 : 0), y: base.y + (key === 'ArrowUp' ? 80 : key === 'ArrowDown' ? -80 : 0) };
    });
  };

  const kind = kindForPath(path);
  const percent = Math.round(view.scale * 100);
  return (
    <div className={mobile ? "rv-surface" : "rv-desktop"} data-focus={focus} style={mobile ? geometryStyle : undefined}
      onKeyDownCapture={event => { if (event.key === "Escape" && focus) { event.preventDefault(); event.stopPropagation(); setFocus(false); } }}>
      {draft && <div className="rv-editor" onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); void edit() }
      }}>
        <div className="rv-edit-heading">
          <Button variant="ghost" disabled={busy} onClick={() => { setDraft(null); setProblem("") }}>Cancel</Button>
          <strong>{path}</strong>
          <Button size="icon" variant="ghost" aria-label="Keep diagram draft" disabled={busy || !editDiagram} onClick={edit}><Check /></Button>
        </div>
        <div className="rv-input" inert={busy || undefined}>
          <Suspense fallback={<p role="status">Opening source…</p>}>
            <DiagramSource initial={draft.text} change={setSource} />
          </Suspense>
        </div>
        <p role="status">{problem || (busy ? "Rendering…" : "Done keeps a draft on this device.")}</p>
      </div>}
      {!draft && !focus && problem && <div className="rv-problem" role="alert">{problem}</div>}
      <header className={mobile ? "rv-mobile-header" : "rv-header"} inert={Boolean(draft) || undefined}>
      <DialogTitle className={mobile ? "sr-only" : "rv-title"} title={path}>
        {kind}: {path}
      </DialogTitle>
      <DialogDescription className="sr-only">
        {!mobile && "Read-only drawing. "}Drag or scroll to pan; pinch or Ctrl/Command-scroll to zoom.
        Use plus/minus, arrow keys, 0 to fit, or W to fit width when the canvas is focused. Escape closes.
      </DialogDescription>
      {mobile && <ActionMenu open={menuOpen} onOpenChange={setMenuOpen}
        heading={<div>{path}<div className="font-normal">{editDiagram ? preview ? "Local draft" : "Diagram" : "Read only"}</div></div>}
        entries={[{ label: "Fit entire drawing", onSelect: fit }, { label: "Fit width", onSelect: () => setChoice("width") }]}
        trigger={<RoundIconButton label="Viewer actions"><MoreHorizontal /></RoundIconButton>} />}
      <DialogClose render={<Button variant="ghost" className="rv-control" size="icon" aria-label="Close" title="Close (Esc)" />}><X /></DialogClose>
      </header>
      <div
        ref={viewportRef}
        className="rv-viewport"
        tabIndex={0}
        role="region"
        aria-label={`${kind} canvas`}
        onKeyDown={onKeyDown}
        onDoubleClick={fit}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onLostPointerCapture={endPointer}
      >
        <img
          ref={imageRef}
          className="rv-image"
          alt={`${kind} preview of ${path}`}
          draggable={false}
          style={{
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        />
      </div>
      <div className={mobile ? "rv-footer" : "contents"} inert={Boolean(draft) || undefined}>
        <div className="rv-controls" role="group" aria-label={`${kind} viewer controls`}>
          {mobile && editDiagram && <Button variant="ghost" size="icon" className="rv-control" disabled={busy} aria-label="Edit diagram" onClick={edit}><Pencil /></Button>}
          <Button variant="ghost" size="icon" className="rv-control" onClick={() => zoom('out')} aria-label="Zoom out" title="Zoom out (−)"><Minus /></Button>
          <span className="rv-scale" role="status" aria-label={`Zoom ${percent} percent`} title="Zoom relative to Fit">{percent}%</span>
          <Button variant="ghost" size="icon" className="rv-control" onClick={() => zoom('in')} aria-label="Zoom in" title="Zoom in (+)"><Plus /></Button>
          <span className="rv-divider" aria-hidden="true" />
          <Button variant="ghost" size={mobile ? "icon" : "default"} className="rv-control" onClick={fit} aria-label="Fit" title="Fit entire drawing (0)"><Maximize />{!mobile && "Fit"}</Button>
          <Button variant="ghost" size="icon" className="rv-control" onClick={() => setChoice("width")} aria-label="Fit width" title="Fit width (W)"><MoveHorizontal /></Button>
        </div>
        {mobile && <RoundIconButton className="rv-focus" label={focus ? "Exit full screen" : "Full screen"} onClick={() => setFocus(value => !value)}>
          {focus ? <Minimize2 /> : <Maximize2 />}
        </RoundIconButton>}
      </div>
      <div className="rv-hint" aria-hidden="true">Drag to pan · Pinch or Ctrl/⌘ scroll to zoom</div>
    </div>
  );
}
