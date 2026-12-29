import type { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { RemoteError } from "../../src/features/project-storage/remote.ts"

/**
 * The comment functions of `supabase/schemas/comments.sql`, in memory, over
 * the fake project server's projects and files: who may read and write, the
 * retry rules for caller-chosen ids, placeholders for deleted comments, and
 * a revision bump for every change (none for a no-op). Messages are the
 * database's, so the app shows what it would show.
 */

type Thread = {
  id: string
  projectId: string
  fileId: string
  /** The file's path when last seen, kept for a deleted file. */
  path: string
  fileVersion: number
  anchor: unknown
  createdBy: string
  createdAt: string
  resolvedAt: string | null
  resolvedBy: string | null
  /** Its creator asked their agents about it. */
  askAgent: boolean
  source?: "project" | "link"
  shareId?: string
  retiredLink?: boolean
}

type Comment = {
  id: string
  threadId: string
  authorId: string
  /** Written by the author's agent (an OAuth client token), not by them in the app. */
  viaAgent: boolean
  /** That agent's name. */
  agent: string | null
  /** The version of the thread's file it links to. */
  fileVersion: number | null
  body: string | null
  createdAt: string
  editedAt: string | null
  deletedAt: string | null
}

type Args = Record<string, unknown>

const MAX_BODY = 100_000
const ANCHOR_KEYS: Record<string, string[]> = {
  document: ["kind"],
  text: ["kind", "quote", "position"],
  section: ["kind", "quote", "position"],
  element: ["kind", "element_id", "label", "point"],
}

const shared = new WeakMap<FakeProjectServer, FakeComments>()
/** One project server has one set of comments, whoever looks at it. */
export function commentsFor(server: FakeProjectServer): FakeComments {
  const known = shared.get(server) ?? new FakeComments(server)
  shared.set(server, known)
  return known
}

export class FakeComments {
  readonly threads: Thread[] = []
  readonly comments: Comment[] = []
  private ticks = 0
  private readonly requests = new Map<string, { note: string | null; revision: number; createdAt: string }>()
  private readonly linkAnswers = new Map<string, Comment[]>()

  constructor(private readonly server: FakeProjectServer) {}

  /** A public discussion already left through an active or retired unlisted link. */
  addLinkDiscussion(projectId: string, fileId: string, authorId: string, body: string, retiredLink = false) {
    const file = [...this.project(projectId)!.files.values()].find(file => file.id === fileId)!
    const thread: Thread = { id: crypto.randomUUID(), projectId, fileId, path: file.path, fileVersion: file.version,
      anchor: { kind: "document" }, createdBy: authorId, createdAt: this.tick(), resolvedAt: null, resolvedBy: null,
      askAgent: false, source: "link", shareId: crypto.randomUUID(), retiredLink }
    this.threads.push(thread)
    this.comments.push({ id: crypto.randomUUID(), threadId: thread.id, authorId, viaAgent: false, agent: null,
      fileVersion: null, body, createdAt: this.tick(), editedAt: null, deletedAt: null })
    this.bump(projectId)
    return thread.id
  }

  answerLinkComment(threadId: string, body: string, fileVersion: number | null = null) {
    const thread = this.threads.find(thread => thread.id === threadId)!
    const owner = this.project(thread.projectId)!.owner
    if (fileVersion !== null) fileVersion = this.server.linkVersion(thread.projectId, thread.fileId, fileVersion)
    const answers = this.linkAnswers.get(threadId) ?? []
    answers.push({ id: crypto.randomUUID(), threadId, authorId: owner, viaAgent: true, agent: "Claude", fileVersion,
      body, createdAt: this.tick(), editedAt: null, deletedAt: null })
    this.linkAnswers.set(threadId, answers)
    return this.bump(thread.projectId)
  }

  /** Whether `rpc` is one of the comment functions. */
  static handles(rpc: string): boolean {
    return [
      "list_comments",
      "add_comment",
      "reply_comment",
      "edit_comment",
      "resolve_comment",
      "reopen_comment",
      "delete_comment",
      "delete_comment_thread",
      "set_comment_ask_agent",
      "move_comment_anchor",
    ].includes(rpc)
  }

  /**
   * Call a comment function as `user`, as the app's rpc does, or as their
   * agent (`agent`, named `agentName`). Throws RemoteError as the database refuses.
   */
  call(user: string, rpc: string, args: Args, { agent = false, agentName = "Claude" }: { agent?: boolean; agentName?: string | null } = {}): unknown {
    const by = agent ? { name: agentName } : null
    if (this.server.offline) throw new RemoteError("network", "Failed to fetch")
    if (this.server.limited) throw new RemoteError("account-limit", this.server.limited)
    switch (rpc) {
      case "list_comments":
        return this.list(user, String(args.project_id), typeof args.file_id === "string" ? args.file_id : null)
      case "add_comment":
        return this.add(user, args, by)
      case "reply_comment":
        return this.reply(user, String(args.thread_id), String(args.comment_id), args.body, by, typeof args.file_version === "number" ? args.file_version : null)
      case "edit_comment":
        return this.edit(user, String(args.comment_id), args.body)
      case "resolve_comment":
        return this.setResolved(user, String(args.thread_id), true)
      case "reopen_comment":
        return this.setResolved(user, String(args.thread_id), false)
      case "delete_comment":
        return this.deleteComment(user, String(args.comment_id))
      case "delete_comment_thread":
        return this.deleteThread(user, String(args.thread_id))
      case "set_comment_ask_agent":
        return this.setAskAgent(user, String(args.thread_id), args.ask === true, agent, args.note)
      case "move_comment_anchor":
        return this.moveAnchor(user, String(args.thread_id), args.file_version, args.anchor, agent)
    }
    throw new Error(`No fake for ${rpc}`)
  }

  private project(projectId: string) {
    return this.server.projects.get(projectId)
  }

  private tick(): string {
    return new Date(Date.UTC(2026, 8, 27, 12, 0, ++this.ticks)).toISOString()
  }

  /** The project for a read: any member. */
  private readable(user: string, projectId: string) {
    const project = this.project(projectId)
    if (!project || !this.server.role(user, project)) throw new RemoteError("access", "Project unavailable")
    return project
  }

  /** The project for a write: a commenter, editor or owner, then not archived (unless the write is an exact retry). */
  private writable(user: string, projectId: string, allowArchived = false) {
    const project = this.project(projectId)
    const role = project ? this.server.role(user, project) : null
    if (!project || !role) throw new RemoteError("access", "Project unavailable")
    if (role === "viewer") throw new RemoteError("access", "Commenting needs commenter access")
    if (project.archivedAt && !allowArchived) throw new RemoteError("archived", "Project is archived")
    return project
  }

  private thread(user: string, threadId: string): Thread {
    const thread = this.threads.find((candidate) => candidate.id === threadId)
    const project = thread && this.project(thread.projectId)
    if (!thread || !project || !this.server.role(user, project) || (thread.source === "link" && project.owner !== user)) throw new RemoteError("access", "Comment unavailable")
    return thread
  }

  private comment(user: string, commentId: string): Comment {
    const comment = this.comments.find((candidate) => candidate.id === commentId)
    if (!comment) throw new RemoteError("access", "Comment unavailable")
    this.thread(user, comment.threadId)
    return comment
  }

  private bump(projectId: string): number {
    const project = this.project(projectId)!
    project.revision++
    return project.revision
  }

  private person(userId: string | null) {
    return userId === null ? null : { user_id: userId, email: this.server.emails.get(userId) ?? null, name: this.server.nameOf(userId) }
  }

  private threadJson(thread: Thread, user: string) {
    const project = this.project(thread.projectId)!
    const file = [...project.files.values()].find((candidate) => candidate.id === thread.fileId)
    if (file) thread.path = file.path
    const request = this.requests.get(`${thread.id}:${user}`)
    return {
      id: thread.id,
      file_id: thread.fileId,
      path: thread.path,
      file_deleted: file === undefined,
      file_version: thread.fileVersion,
      anchor: thread.anchor,
      created_at: thread.createdAt,
      resolved_at: thread.resolvedAt,
      resolved_by: this.person(thread.resolvedBy),
      source: thread.source ?? "project",
      ...(thread.source === "link" ? { share_id: thread.shareId, retired_link: thread.retiredLink ?? false,
        private_answers: (this.linkAnswers.get(thread.id) ?? []).map(comment => this.commentJson(comment)) } : {}),
      ask_agent: request !== undefined,
      agent_ask: request ? { asked_by: this.person(user), note: request.note, revision: request.revision, created_at: request.createdAt } : null,
      comments: this.comments.filter((comment) => comment.threadId === thread.id).map((comment) => {
        const value = this.commentJson(comment)
        return thread.source === "link" && value.author ? { ...value, author: { ...value.author, email: null,
          name: value.author.name?.includes("@") ? "Visitor" : value.author.name } } : value
      }),
    }
  }

  private commentJson(comment: Comment) {
    return {
      id: comment.id,
      author: this.person(comment.authorId),
      via_agent: comment.viaAgent,
      agent: comment.agent,
      body: comment.body,
      created_at: comment.createdAt,
      edited_at: comment.editedAt,
      deleted_at: comment.deletedAt,
      file_version: comment.fileVersion,
    }
  }

  private checkBody(body: unknown): string {
    if (typeof body !== "string" || body.length < 1 || body.length > MAX_BODY || !/\S/.test(body)) {
      throw new RemoteError("invalid", "A comment is 1 to 100000 characters")
    }
    return body
  }

  private checkAnchor(anchor: unknown) {
    const record = anchor && typeof anchor === "object" ? (anchor as Record<string, unknown>) : null
    const allowed = record && typeof record.kind === "string" ? ANCHOR_KEYS[record.kind] : undefined
    if (!record || !allowed || Object.keys(record).some((key) => !allowed.includes(key))) throw new RemoteError("invalid", "Invalid anchor")
    if (record.kind === "text" || record.kind === "section") {
      const quote = record.quote as Record<string, unknown> | undefined
      const position = record.position as Record<string, unknown> | undefined
      const exact = quote?.exact
      const valid =
        quote?.type === "TextQuoteSelector" &&
        typeof exact === "string" &&
        exact.length >= 1 &&
        exact.length <= 5000 &&
        typeof quote.prefix === "string" &&
        quote.prefix.length <= 32 &&
        typeof quote.suffix === "string" &&
        quote.suffix.length <= 32 &&
        position?.type === "TextPositionSelector" &&
        Number.isInteger(position.start) &&
        Number.isInteger(position.end) &&
        (position.start as number) >= 0 &&
        (position.start as number) < (position.end as number)
      if (!valid) throw new RemoteError("invalid", "Invalid anchor")
    }
    if (record.kind === "element") {
      const point = record.point as Record<string, unknown> | undefined
      const unit = (value: unknown) => typeof value === "number" && value >= 0 && value <= 1
      const valid =
        typeof record.element_id === "string" &&
        record.element_id.length >= 1 &&
        record.element_id.length <= 256 &&
        typeof record.label === "string" &&
        record.label.length <= 200 &&
        (point === undefined ||
          (typeof point === "object" && point !== null && Object.keys(point).sort().join() === "x,y" && unit(point.x) && unit(point.y)))
      if (!valid) throw new RemoteError("invalid", "Invalid anchor")
    }
  }

  private list(user: string, projectId: string, fileId: string | null) {
    const project = this.readable(user, projectId)
    const threads = this.threads.filter((thread) => thread.projectId === projectId && (fileId === null || thread.fileId === fileId) && (thread.source !== "link" || project.owner === user))
    return { project_id: projectId, revision: project.revision, threads: threads.map((thread) => this.threadJson(thread, user)) }
  }

  private add(user: string, args: Args, agent: { name: string | null } | null) {
    const body = this.checkBody(args.body)
    this.checkAnchor(args.anchor)
    if (args.ask_agent === true && agent) throw new RemoteError("access", "Only a signed-in person can ask an agent")
    const projectId = String(args.project_id)
    const project = this.writable(user, projectId, true)
    const existing = this.threads.find((thread) => thread.id === args.thread_id)
    if (existing) {
      if (existing.projectId === projectId && existing.fileId === args.file_id && existing.createdBy === user) {
        return { revision: project.revision, thread: this.threadJson(existing, user) }
      }
      throw new RemoteError("invalid", "This comment id was already used")
    }
    if (project.archivedAt) throw new RemoteError("archived", "Project is archived")
    const file = [...project.files.values()].find((candidate) => candidate.id === args.file_id)
    if (!file) throw new RemoteError("invalid", "No such file in this project")
    const createdAt = this.tick()
    const thread: Thread = {
      id: String(args.thread_id),
      projectId,
      fileId: file.id,
      path: file.path,
      fileVersion: Number(args.file_version),
      anchor: structuredClone(args.anchor),
      createdBy: user,
      createdAt,
      resolvedAt: null,
      resolvedBy: null,
      askAgent: args.ask_agent === true,
    }
    this.threads.push(thread)
    this.comments.push({
      id: crypto.randomUUID(),
      threadId: thread.id,
      authorId: user,
      viaAgent: agent !== null,
      agent: agent?.name ?? null,
      body,
      createdAt,
      editedAt: null,
      deletedAt: null,
      fileVersion: null,
    })
    const revision = this.bump(projectId)
    if (args.ask_agent === true) this.requests.set(`${thread.id}:${user}`, { note: null, revision, createdAt })
    return { revision, thread: this.threadJson(thread, user) }
  }

  private reply(user: string, threadId: string, commentId: string, rawBody: unknown, agent: { name: string | null } | null, fileVersion: number | null) {
    const body = this.checkBody(rawBody)
    const thread = this.thread(user, threadId)
    const project = this.writable(user, thread.projectId, true)
    const existing = this.comments.find((comment) => comment.id === commentId)
    if (existing) {
      if (existing.threadId === threadId && existing.authorId === user) return { revision: project.revision, comment: this.commentJson(existing) }
      throw new RemoteError("invalid", "This comment id was already used")
    }
    if (project.archivedAt) throw new RemoteError("archived", "Project is archived")
    const comment: Comment = {
      id: commentId,
      threadId,
      authorId: user,
      viaAgent: agent !== null,
      agent: agent?.name ?? null,
      body,
      createdAt: this.tick(),
      editedAt: null,
      deletedAt: null,
      fileVersion: fileVersion === null ? null : this.server.linkVersion(thread.projectId, thread.fileId, fileVersion),
    }
    this.comments.push(comment)
    return { revision: this.bump(thread.projectId), comment: this.commentJson(comment) }
  }

  private edit(user: string, commentId: string, rawBody: unknown) {
    const body = this.checkBody(rawBody)
    const comment = this.comment(user, commentId)
    const thread = this.thread(user, comment.threadId)
    const project = this.writable(user, thread.projectId)
    if (comment.authorId !== user) throw new RemoteError("access", "Only its author can edit a comment")
    if (comment.deletedAt) throw new RemoteError("invalid", "This comment was deleted")
    if (comment.body === body) return { revision: project.revision, comment: this.commentJson(comment) }
    comment.body = body
    comment.editedAt = this.tick()
    return { revision: this.bump(thread.projectId), comment: this.commentJson(comment) }
  }

  private setResolved(user: string, threadId: string, resolved: boolean) {
    const thread = this.thread(user, threadId)
    const project = this.writable(user, thread.projectId)
    if ((thread.resolvedAt !== null) === resolved) return { revision: project.revision, thread: this.threadJson(thread, user) }
    thread.resolvedAt = resolved ? this.tick() : null
    thread.resolvedBy = resolved ? user : null
    return { revision: this.bump(thread.projectId), thread: this.threadJson(thread, user) }
  }

  private setAskAgent(user: string, threadId: string, ask: boolean, agent: boolean, note: unknown) {
    if (agent) throw new RemoteError("access", "Only a signed-in person can ask an agent")
    const thread = this.thread(user, threadId)
    const project = this.writable(user, thread.projectId)
    if (ask && thread.resolvedAt) throw new RemoteError("invalid", "Reopen the thread before asking your agent")
    if (note !== undefined && note !== null && (typeof note !== "string" || Array.from(note).length > 2000)) throw new RemoteError("invalid", "An agent note is at most 2000 characters")
    const key = `${thread.id}:${user}`
    const existing = this.requests.get(key)
    const nextNote = typeof note === "string" ? note.trim() || null : note === null ? null : existing?.note ?? null
    if ((existing !== undefined) === ask && (!ask || existing?.note === nextNote)) return { revision: project.revision, thread: this.threadJson(thread, user) }
    thread.askAgent = ask
    const revision = this.bump(thread.projectId)
    if (ask) this.requests.set(key, { note: nextNote, revision, createdAt: existing?.createdAt ?? this.tick() })
    else this.requests.delete(key)
    return { revision, thread: this.threadJson(thread, user) }
  }

  private moveAnchor(user: string, threadId: string, fileVersion: unknown, anchor: unknown, agent: boolean) {
    if (agent) throw new RemoteError("access", "Only a signed-in person can move a comment; agents can reply")
    if (typeof fileVersion !== "number" || !Number.isInteger(fileVersion) || fileVersion <= 0) {
      throw new RemoteError("invalid", "A thread id and a positive file version are required")
    }
    this.checkAnchor(anchor)
    const thread = this.thread(user, threadId)
    const project = this.writable(user, thread.projectId)
    const role = this.server.role(user, project)
    if (thread.createdBy !== user && role !== "owner" && role !== "editor") {
      throw new RemoteError("access", "Only the person who started a thread, an editor or the owner can move it")
    }
    thread.anchor = structuredClone(anchor)
    thread.fileVersion = fileVersion
    return { revision: this.bump(thread.projectId), thread: this.threadJson(thread, user) }
  }

  private deleteComment(user: string, commentId: string) {
    const comment = this.comment(user, commentId)
    const thread = this.thread(user, comment.threadId)
    const project = this.writable(user, thread.projectId)
    if (comment.authorId !== user && project.owner !== user) {
      throw new RemoteError("access", "Only its author or the project owner can delete a comment")
    }
    if (comment.deletedAt) return { revision: project.revision, comment_id: commentId, thread_deleted: false }
    comment.body = null
    comment.deletedAt = this.tick()
    const live = this.comments.some((candidate) => candidate.threadId === thread.id && candidate.deletedAt === null)
    if (!live) this.removeThread(thread.id)
    return { revision: this.bump(thread.projectId), comment_id: commentId, thread_deleted: !live }
  }

  private deleteThread(user: string, threadId: string) {
    const thread = this.thread(user, threadId)
    const project = this.writable(user, thread.projectId)
    const others = this.comments.some((comment) => comment.threadId === threadId && comment.deletedAt === null && comment.authorId !== user)
    if (project.owner !== user && (thread.createdBy !== user || others)) {
      throw new RemoteError("access", "Only the project owner can delete a thread with other people's comments")
    }
    this.removeThread(threadId)
    return { revision: this.bump(thread.projectId), thread_id: threadId, deleted: true }
  }

  private removeThread(threadId: string) {
    this.threads.splice(
      this.threads.findIndex((thread) => thread.id === threadId),
      1,
    )
    for (let index = this.comments.length - 1; index >= 0; index--) {
      if (this.comments[index].threadId === threadId) this.comments.splice(index, 1)
    }
  }
}
