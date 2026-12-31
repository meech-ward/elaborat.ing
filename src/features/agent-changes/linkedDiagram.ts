import type { CommentTarget } from "../comments/controller"
import { MissingAgentChange } from "./remote"
import type { AgentChangesFocus, ProjectAgentChanges } from "./store"

/** The diagram of the shape that a comment thread is on, when the change it links to is of that shape's canvas. */
export function diagramPath(focus: AgentChangesFocus, target: CommentTarget | null): string | null {
  return target?.elements?.fileId === focus.fileId && /\.d2$/i.test(target.path) ? target.path : null
}

/**
 * A shape thread links to the canvas, which is deliberately omitted from the
 * list. Verify that exact agent save before showing the link.
 */
export async function linkedDiagram({ remote, projectId }: ProjectAgentChanges, focus: AgentChangesFocus, target: () => CommentTarget | null): Promise<string | null> {
  if (!diagramPath(focus, target())) return null
  try {
    const change = await remote.contents(projectId, focus.fileId, focus.version, true)
    return change.file_id === focus.fileId && change.version === focus.version ? diagramPath(focus, target()) : null
  } catch (error) {
    if (error instanceof MissingAgentChange) return null
    throw error
  }
}
