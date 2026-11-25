import { personName } from "@/features/auth/accountName"
import type { CommentAnchorView, CommentAuthor, CommentEntry, CommentResolution } from "@/features/design-system"
import { anchorView } from "../anchorView"
import type { ThreadPlace } from "../controller"
import type { RemoteComment, RemoteThread } from "../remote"

// The database's threads as the panel shows them: who wrote each comment in
// words, what each thread is on (placed by the file on screen), and what the
// person looking may do. Pure, so the rules are tested without React.

/**
 * Who is looking: their account, whether they own the project (the owner
 * deletes anyone's comment), and whether they may edit it (an editor or the
 * owner attaches anyone's thread to other text).
 */
export type Viewer = { userId: string | null; owner: boolean; editor?: boolean }

export type ThreadView = {
  id: string
  anchor: CommentAnchorView
  /** Its text, heading or element is gone from the file on screen. */
  detached: boolean
  comments: CommentEntry[]
  resolved: CommentResolution | null
  /** The viewer asked their own agents to deal with it. */
  askAgent: boolean
  agentNote: string | null
  source: "project" | "link"
  retiredLink: boolean
  privateAnswers: CommentEntry[]
  /** The viewer started it, so they may ask their agents or stop. */
  own: boolean
  /** Its text or heading is gone, and the viewer may attach it to other text: its creator, an editor or the owner. */
  attachable: boolean
}

/** A person as a comment shows them: their name, else their email, or null for a deleted account. */
export function author(person: RemoteThread["resolved_by"]): CommentAuthor | null {
  if (!person) return null
  return { name: personName(person.name, person.email) ?? "Unknown account" }
}

/** What the file is called in "Whole note", "Whole drawing" and "Comment on the whole ...". */
export function fileNoun(path: string): string {
  const lower = path.toLowerCase()
  if (lower.endsWith(".excalidraw") || lower.endsWith(".excalidraw.md")) return "drawing"
  if (lower.endsWith(".d2")) return "diagram"
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) return "note"
  return "file"
}

function entry(comment: RemoteComment, viewer: Viewer): CommentEntry {
  const own = viewer.userId !== null && comment.author?.user_id === viewer.userId
  return {
    id: comment.id,
    author: author(comment.author),
    viaAgent: comment.via_agent,
    agent: comment.agent ?? null,
    version: comment.file_version ?? null,
    body: comment.body,
    createdAt: comment.created_at,
    editedAt: comment.edited_at,
    canEdit: own,
    canDelete: own || viewer.owner,
  }
}

/** Where a thread sorts: the whole file first, then text and sections, then elements. */
function group(thread: RemoteThread): number {
  if (thread.anchor.kind === "document") return 0
  return thread.anchor.kind === "element" ? 2 : 1
}

/**
 * A file's open and resolved threads, as the panel lists them. `places` is
 * where the file on screen found each thread (CommentsController.placesFor);
 * a thread it has not placed shows its stored quote. Open threads go the
 * whole file first, then text and sections in file order, then elements. A
 * detached thread keeps its place, where its text was when it was made, so
 * it does not jump when its text goes. Resolved threads keep the order they
 * were made in.
 */
export function threadViews(
  threads: readonly RemoteThread[],
  places: ReadonlyMap<string, ThreadPlace>,
  viewer: Viewer,
  noun: string,
): { open: ThreadView[]; resolved: ThreadView[] } {
  const view = (thread: RemoteThread): ThreadView => {
    const link = thread.source === "link"
    const place = places.get(thread.id)
    const detached = place?.attached === false
    // The opening comment is always its creator's, a deleted one included.
    const own = viewer.userId !== null && thread.comments[0]?.author?.user_id === viewer.userId
    return {
      id: thread.id,
      anchor: thread.anchor.kind === "document" ? { kind: "document", label: `Whole ${noun}` } : anchorView(thread.anchor, place),
      detached,
      comments: thread.comments.map((comment) => link ? { ...entry(comment, viewer), canEdit: false, canDelete: false } : entry(comment, viewer)),
      resolved: thread.resolved_at ? { by: author(thread.resolved_by), at: thread.resolved_at } : null,
      askAgent: thread.ask_agent === true,
      agentNote: thread.agent_ask?.note ?? null,
      source: link ? "link" : "project",
      retiredLink: thread.retired_link === true,
      privateAnswers: (thread.private_answers ?? []).map((comment) => ({ ...entry(comment, viewer), canEdit: false, canDelete: false })),
      own,
      attachable: !link && detached && (thread.anchor.kind === "text" || thread.anchor.kind === "section") && (own || viewer.owner || viewer.editor === true),
    }
  }
  const start = (thread: RemoteThread) => places.get(thread.id)?.range?.start ?? (thread.anchor.kind === "text" || thread.anchor.kind === "section" ? thread.anchor.position.start : 0)
  const open = threads
    .map((thread, index) => ({ thread, index }))
    .filter(({ thread }) => !thread.resolved_at)
    .sort(
      (a, b) => group(a.thread) - group(b.thread) || start(a.thread) - start(b.thread) || a.index - b.index,
    )
    .map(({ thread }) => view(thread))
  return { open, resolved: threads.filter((thread) => thread.resolved_at).map(view) }
}

/**
 * Comments that arrived from elsewhere since `known`: not written by the
 * viewer in the app (their agent's count, as someone else's would). For the
 * panel's announcement, "2 new comments".
 */
export function newComments(threads: readonly RemoteThread[], known: ReadonlySet<string>, viewer: Viewer): number {
  let count = 0
  for (const thread of threads) {
    for (const comment of [...thread.comments, ...(thread.private_answers ?? [])]) {
      if (known.has(comment.id) || comment.body === null) continue
      if (comment.author?.user_id === viewer.userId && !comment.via_agent) continue
      count++
    }
  }
  return count
}
