/**
 * A D2 diagram drawn in the chat card, where the app has not drawn it from
 * its source yet: it has no canvas, or its source changed since. From what
 * the server sends (toolResult.ts `diagrams`), it is laid out by the app's
 * own D2 code (compiler.ts, which runs D2's engine in the card's worker:
 * d2Engine.ts), merged with the canvas and layout record the app saved, as
 * the app does when it opens the diagram (projectDiagramArtifact), and drawn
 * as the server draws the canvas the app saves (parseDrawingScene, drawingSvg).
 * So it looks as it will once the app has drawn it. Nothing is saved.
 */
import LZString from "lz-string"
import { compileD2Diagram } from "@/features/structured/compiler"
import { nativePathFor, projectDiagramArtifact } from "@/features/workbench/diagramArtifact"
import { parseDrawingScene } from "../../../supabase/functions/_shared/drawing.ts"
import { drawingSvg, MAX_SVG_CHARS } from "../../../supabase/functions/mcp-server/tools/drawingSvg.ts"
import type { DiagramSource } from "../embedText"
import { d2ErrorLines } from "@/features/structured/d2ErrorLines"
import { LAYOUT_TIMEOUT, START_TIMEOUT } from "./d2Engine"

/**
 * A diagram drawn, as SVG, or why it was not: its source does not compile or
 * lay out (`source`), D2's engine does not run here (`engine`), or its
 * drawing is empty or too big to show (`drawing`); with what D2 or the
 * drawing said.
 */
export type Drawn = { svg: string } | NotDrawn
export type NotDrawn = { problem: "source" | "engine" | "drawing" | "timeout"; message: string }

/** A diagram that lays out wherever D2's engine runs. */
const SURE = "a"

/** The diagram at `path` as SVG, or why it could not be drawn. */
export async function drawDiagram(path: string, { source, canvas, layout, compressed, images }: DiagramSource): Promise<Drawn> {
  if (compressed) {
    canvas = canvas && LZString.decompressFromBase64(canvas)
    layout = layout && LZString.decompressFromBase64(layout)
    if (!canvas || !layout) return { problem: "drawing", message: "The earlier layout could not be read." }
  }
  const result = await projectDiagramArtifact({
    source,
    nativePath: nativePathFor(path),
    nativeContent: canvas ?? null,
    sidecarContent: layout ?? null,
    compile: async () => {
      const compiled = await compileD2Diagram(source)
      return compiled.ok ? { diagram: compiled.diagram, error: null } : { diagram: null, error: compiled.error }
    },
  })
  if (!result.ok) {
    const message = result.diagnostics[0]?.message ?? "The diagram could not be laid out."
    if (message === LAYOUT_TIMEOUT || message === START_TIMEOUT) return { problem: "timeout", message }
    const diagnostics = d2ErrorLines(path, message)
    if (diagnostics) return { problem: "source", message: diagnostics.join("; ") }
    // A D2 diagnostic proves the engine ran. Probe only ambiguous plain-text failures.
    return (await compileD2Diagram(SURE)).ok ? { problem: "source", message } : { problem: "engine", message }
  }
  const scene = parseDrawingScene(JSON.stringify({ elements: result.scene.elements, appState: result.persistedScene?.appState }))
  const drawn = drawingSvg(scene.elements, MAX_SVG_CHARS, { diagram: true, images, background: scene.background })
  if (!("svg" in drawn)) return { problem: "drawing", message: drawn.problem === "empty" ? "The diagram is empty." : "The diagram is too big to show here." }
  return { svg: drawn.svg }
}
