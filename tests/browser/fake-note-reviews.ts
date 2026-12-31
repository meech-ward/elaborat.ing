import type { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { RemoteError } from "../../src/features/project-storage/remote.ts"
import { FakeNoteReviews as ReviewRules, type FakeReview, type FakeReviewDecision } from "../../supabase/functions/_shared/fakeNoteReviews.ts"
import { liveNotesFor } from "./fake-live-notes.ts"

export type FakeNoteReview = FakeReview

export class FakeNoteReviewError extends RemoteError {
  constructor(readonly code: string, message: string) {
    super(code === "42501" ? "access" : code === "55000" ? "archived" : "invalid", message)
  }
}

type Args = Record<string, unknown>

/**
 * The review functions over the in-memory project server, shared by every page
 * using it. The rules are in supabase/functions/_shared/fakeNoteReviews.ts;
 * this adds the network: calls that are recorded, and answers that get lost.
 */
export class FakeNoteReviews {
  readonly calls: Array<{ user: string; rpc: string; args: Args }> = []
  private readonly projects = new Map<string, ReviewRules>()
  private tail = Promise.resolve()

  constructor(private readonly server: FakeProjectServer) {
    liveNotesFor(server).reviews = (projectId) => this.of(projectId)
  }

  static handles(rpc: string): boolean {
    return ReviewRules.handles(rpc)
  }

  get records(): Map<string, FakeReview> {
    return new Map([...this.projects.values()].flatMap((project) => [...project.records]))
  }
  get decisions(): FakeReviewDecision[] {
    return [...this.projects.values()].flatMap((project) => project.decisions)
  }

  /** One project's reviews. */
  private of(id: string): ReviewRules {
    const { server } = this
    let rules = this.projects.get(id)
    if (rules) return rules
    const project = () => server.projects.get(id),
      file = (fileId: string) => [...(project()?.files.values() ?? [])].find((entry) => entry.id === fileId) ?? null
    rules = new ReviewRules({
      id,
      archived: () => project()!.archivedAt !== null,
      role: (user) => {
        const found = project()
        return found ? server.role(user, found) : null
      },
      file: (fileId) => {
        const found = file(fileId)
        return found && { id: found.id, path: found.path, version: found.version, content: found.content, kind: found.kind ?? "text" }
      },
      room: (fileId) => (file(fileId) ? liveNotesFor(server).find(id, fileId) : null),
      revise: () => void project()!.revision++,
      put: (user, mutation, path, base, content) =>
        server.saveFor(user, id, mutation, [{ op: "put", path, base_version: base, content }]).status === "saved",
    })
    this.projects.set(id, rules)
    return rules
  }

  /** Serializing reads as well as writes makes an accepted file and review visible atomically. */
  call(user: string, rpc: string, args: Args): Promise<unknown> {
    this.calls.push({ user, rpc, args: structuredClone(args) })
    const next = this.tail.then(() => this.perform(user, rpc, args))
    this.tail = next.then(() => {}, () => {})
    return next
  }

  private perform(user: string, rpc: string, args: Args): unknown {
    if (this.server.offline) throw new RemoteError("network", "Failed to fetch")
    let result: unknown
    try {
      result = structuredClone(this.of(String(args.project_id)).call(user, rpc, args))
    } catch (error) {
      if (error instanceof RemoteError || !(error instanceof Error && "code" in error)) throw error
      throw new FakeNoteReviewError(String(error.code), error.message)
    }
    if (rpc !== "get_note_review" && this.server.loseResponses > 0) {
      this.server.loseResponses--
      throw new RemoteError("network", "The connection was lost")
    }
    return result
  }
}

const services = new WeakMap<FakeProjectServer, FakeNoteReviews>()
export function noteReviewsFor(server: FakeProjectServer): FakeNoteReviews {
  let reviews = services.get(server)
  if (!reviews) { reviews = new FakeNoteReviews(server); services.set(server, reviews) }
  return reviews
}
