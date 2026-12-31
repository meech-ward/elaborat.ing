import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWorkbenchPresentation } from "../workbench/WorkbenchPresentation";
import { cn } from "@/lib/utils";
import {
  CanvasIsland,
  Hint,
  MoreTools,
  ToolButton,
  ToolGroup,
  ZoomControl,
  canvasTools,
  commandShortcut,
  isApplePlatform,
  islandTools,
  toolButtonVariants,
  type CanvasTool,
  type IslandSize,
  type MenuEntry,
} from "@/features/design-system";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP, islandTool, nativeTool, type CanvasUiStore } from "./canvasView";
import type { SketchSoundStore } from "./sketchIn";

/** What the controls ask of the canvas (DrawingCanvas drives Excalidraw with them). */
export interface CanvasCommands {
  /** Picks a tool by Excalidraw's name for it. */
  pickTool: (tool: string) => void;
  toggleLock: () => void;
  undo: () => void;
  redo: () => void;
  /** Whether undo and redo have anything to do now. */
  history: () => { undo: boolean; redo: boolean };
  toggleLibrary: () => void;
  openMermaid: () => void;
  zoomTo: (zoom: number) => void;
  /** Shows the whole scene, as it opened. */
  fit: () => void;
  /** Excalidraw's own element, which takes the keyboard for its shortcuts. */
  canvas: () => HTMLElement | null;
}

/**
 * How many of the desktop island's tools fit in a canvas area `width` wide,
 * beside More tools and 16 clear of each side: all of them when there is
 * room, and never fewer than Hand and Select. A tool is 34 wide, 2 apart;
 * the island has 4 of padding.
 */
export function islandToolsFitting(width: number): number {
  const all = islandTools.default.length;
  const room = width - 32 - 8 - 34;
  return Math.max(2, Math.min(all, Math.floor(room / 36)));
}

// Excalidraw's tools that have no island button: the extra tools.
const extraTools: readonly { id: string; label: string; shortcut?: string; group: string }[] = [
  { id: "frame", label: "Frame", shortcut: "F", group: "extra" },
  { id: "embeddable", label: "Web embed", group: "extra" },
  { id: "laser", label: "Laser pointer", shortcut: "K", group: "extra" },
];


/**
 * The canvas's own controls, from the design system: the tool island (at
 * the top centre of the canvas area on a desktop, at the bottom centre on
 * a phone), with More tools for the rest of Excalidraw's tools, tool lock,
 * the library, undo and redo and a phone's Fit, the zoom island at the bottom
 * left on a desktop, or at the bottom centre of a phone for someone who can
 * only look and so has no tools, and while elements are sketched in, the
 * pencil sound's mute button. They float over the part of the canvas a
 * person can see (the area's place comes from the page, see workbench.css)
 * and drive Excalidraw through its API; its own toolbar and footer stay
 * hidden.
 */
export function CanvasControls({
  store,
  commands,
  areaRef,
  size,
  viewOnly,
  diagram,
  comment = null,
  sound = null,
  immersive = false,
}: {
  immersive?: boolean;
  store: CanvasUiStore;
  commands: CanvasCommands;
  /** The area element, which the canvas reads to fit and zoom the scene. */
  areaRef: RefObject<HTMLDivElement | null>;
  size: IslandSize;
  viewOnly: boolean;
  diagram?: boolean;
  /** Comment on the one selected element, first in More tools; null where comments cannot be written. */
  comment?: { shortcut: { label: string; aria: string }; onComment: () => void } | null;
  /** The pencil sound of elements being sketched in, and turning it on or off. */
  sound?: { store: SketchSoundStore; onToggle: () => void } | null;
}) {
  const ui = useSyncExternalStore(store.subscribe, store.get, store.get);
  // The menu portal uses window coordinates, outside the canvas's fold margins.
  // Keep the whole menu on the same pane as its trigger and clear of the native bar.
  const { installed, topInset, folds } = useWorkbenchPresentation();
  const collisionPadding = size === "touch" && topInset ? {
    top: folds.top + topInset, left: folds.left + 8, right: folds.right + 8, bottom: folds.bottom + 8,
  } : undefined;
  // Read when More tools opens: undo and redo are Excalidraw's own state.
  const [history, setHistory] = useState({ undo: false, redo: false });
  const apple = isApplePlatform();
  // A narrow canvas area (Split beside the comments) shows as many of the
  // island's tools as fit; the rest join More tools.
  const [fit, setFit] = useState<number | null>(null);
  useEffect(() => {
    const area = areaRef.current;
    if (!area || viewOnly || (size === "touch" && !installed)) return;
    // It reports the area's size once it starts watching, and on every change.
    const observer = new ResizeObserver(() => setFit(size === "touch" ? Math.max(2, Math.floor((area.clientWidth - 32 - 112 - 8 - 48) / 50)) : islandToolsFitting(area.clientWidth)));
    observer.observe(area);
    return () => observer.disconnect();
  }, [areaRef, size, viewOnly, installed]);
  const palette = diagram ? [canvasTools.hand, canvasTools.select] : islandTools[size];
  const shown = fit === null || (size === "touch" && !installed) ? palette : palette.slice(0, fit);
  // Read here, not when this module loads: the design system's style guide
  // imports this feature, so its exports can still be loading then.
  const more = (diagram ? [] : Object.values(canvasTools) as CanvasTool[]).filter((tool) => !shown.includes(tool));
  const current = islandTool(ui.tool);
  const pick = (tool: string) => commands.pickTool(nativeTool(tool));
  // Where the keyboard goes once More tools closes: the canvas after a tool
  // (for its keys), nowhere after the library or a dialog (they take it),
  // and back to More tools otherwise.
  const [after, focusAfter] = useState<"canvas" | "stay" | null>(null);
  const undoKey = commandShortcut("Z", apple);
  const redoKey = apple ? { label: "⌘⇧Z", aria: "Meta+Shift+Z" } : { label: "Ctrl+Shift+Z", aria: "Control+Shift+Z" };
  const entries: MenuEntry[] = [
    ...(comment
      ? [
          {
            label: "Comment",
            shortcut: comment.shortcut.label,
            keyShortcuts: comment.shortcut.aria,
            group: "comment",
            // It comments on one element: select one first.
            disabled: ui.single === null,
            onSelect: () => {
              // The new comment's field takes the keyboard.
              focusAfter("stay");
              comment.onComment();
            },
          },
        ]
      : []),
    ...[...more.map((tool) => ({ ...tool, group: "tools" })), ...(diagram ? [] : extraTools)].map((tool) => ({
      label: tool.label,
      shortcut: tool.shortcut,
      group: tool.group,
      onSelect: () => {
        focusAfter("canvas");
        pick(tool.id);
      },
    })),
    {
      label: "Mermaid to Excalidraw",
      group: "extra",
      onSelect: () => {
        focusAfter("stay");
        commands.openMermaid();
      },
    },
    {
      label: "Keep tool active",
      shortcut: "Q",
      group: "lock",
      checked: ui.locked,
      onSelect: () => {
        focusAfter("canvas");
        commands.toggleLock();
      },
    },
    // A desktop has it in the zoom island.
    ...(size === "touch" ? [
      { label: "Fit drawing", group: "fit", onSelect: commands.fit },
      { label: "Zoom in", group: "fit", disabled: ui.zoom >= MAX_ZOOM, onSelect: () => commands.zoomTo(ui.zoom + ZOOM_STEP) },
      { label: "Zoom out", group: "fit", disabled: ui.zoom <= MIN_ZOOM, onSelect: () => commands.zoomTo(ui.zoom - ZOOM_STEP) },
    ] : []),
    {
      label: "Library",
      group: "library",
      onSelect: () => {
        focusAfter("stay");
        commands.toggleLibrary();
      },
    },
    { label: "Undo", shortcut: undoKey.label, keyShortcuts: undoKey.aria, group: "history", disabled: !history.undo, onSelect: commands.undo },
    { label: "Redo", shortcut: redoKey.label, keyShortcuts: redoKey.aria, group: "history", disabled: !history.redo, onSelect: commands.redo },
  ];
  // Phones have no keys to show.
  const available = diagram ? entries.filter(entry =>
    entry.group === "comment" || entry.group === "fit" || entry.group === "history"
  ) : entries;
  const menu = size === "touch" ? available.map((entry) => ({ ...entry, shortcut: undefined })) : available;
  const finalFocus = () => (after === "canvas" ? (commands.canvas() ?? true) : after !== "stay");
  const inMore = more.some((tool) => tool.id === current) || extraTools.some((tool) => tool.id === current);
  return (
    <div
      ref={areaRef}
      data-slot="canvas-controls"
      data-immersive={immersive || undefined}
      aria-hidden={immersive || undefined}
      inert={immersive || undefined}
      data-selection={ui.selected || undefined}
      className="pointer-events-none absolute top-[var(--canvas-area-top,0px)] right-[var(--canvas-area-right,0px)] bottom-0 left-[var(--canvas-area-left,0px)] z-[3]"
    >
      {!immersive && <>
      {!viewOnly && (
        <CanvasIsland
          size={size}
          className={
            size === "touch"
              ? "pointer-events-auto absolute bottom-[max(var(--control-bottom-left,16px),var(--safe-bottom,16px))] left-1/2 -translate-x-1/2"
              : "pointer-events-auto absolute top-4 left-1/2 -translate-x-1/2"
          }
        >
          <ToolGroup value={current} onValueChange={pick} aria-label={diagram ? "Diagram navigation" : "Drawing tools"}>
            {shown.map((tool) => (
              <ToolButton key={tool.id} tool={tool} />
            ))}
          </ToolGroup>
          <MoreTools
            entries={menu}
            active={inMore}
            onOpenChange={(open) => {
              if (!open) return;
              setHistory(commands.history());
              focusAfter(null);
            }}
            contentProps={{ finalFocus, collisionPadding }}
          />
        </CanvasIsland>
      )}
      {/* A phone's tools have Fit in More tools, and someone who can only look has no tools. */}
      {(size === "default" || viewOnly) && (
        <ZoomControl
          size={size}
          zoom={ui.zoom}
          onZoomOut={ui.zoom > MIN_ZOOM ? () => commands.zoomTo(ui.zoom - ZOOM_STEP) : undefined}
          onZoomIn={ui.zoom < MAX_ZOOM ? () => commands.zoomTo(ui.zoom + ZOOM_STEP) : undefined}
          onReset={() => commands.zoomTo(1)}
          onFit={commands.fit}
          className={
            size === "touch"
              ? "pointer-events-auto absolute bottom-[22px] left-1/2 -translate-x-1/2"
              : "pointer-events-auto absolute bottom-4 left-4"
          }
        />
      )}
      {sound && <PencilSound store={sound.store} onToggle={sound.onToggle} size={size} />}
      </>}
    </div>
  );
}

/**
 * The pencil sound's mute button, as the chat card has it: in an island of
 * its own at the bottom right, clear of any installed fullscreen control
 * while elements are sketched in, and never otherwise. The icon says whether
 * the sound is on; the choice is remembered for this viewer.
 */
function PencilSound({ store, onToggle, size }: { store: SketchSoundStore; onToggle: () => void; size: IslandSize }) {
  const { installed } = useWorkbenchPresentation();
  const { playing, on } = useSyncExternalStore(store.subscribe, store.get, store.get);
  if (!playing) return null;
  const button = (
    <Button
      variant="ghost"
      aria-label="Pencil sound"
      aria-pressed={on}
      onClick={onToggle}
      // On or off shows in the icon, not as a pressed tool.
      className={cn(toolButtonVariants({ size }), "aria-pressed:bg-transparent aria-pressed:text-tool-ink aria-pressed:hover:bg-seg")}
    >
      {on ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
    </Button>
  );
  return (
    <CanvasIsland size={size} className={size === "touch"
      ? "pointer-events-auto absolute top-3 right-3"
      : cn("pointer-events-auto absolute bottom-4", installed ? "right-[calc(var(--control-right,16px)+60px)]" : "right-4")}>
      {size === "touch" ? button : <Hint label={on ? "Mute the pencil sound" : "Turn the pencil sound on"} side="top">{button}</Hint>}
    </CanvasIsland>
  );
}
