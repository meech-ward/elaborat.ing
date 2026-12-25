import type { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { RemoteError } from "../../src/features/project-storage/remote.ts"
import { MAX_CATEGORY_LEVELS } from "../../src/features/project-categories/model.ts"

type Category = {
  id: string
  owner: string
  parent: string | null
  name: string
  archived_at: string | null
  updated_at: string
  revision: number
  projects: Set<string>
}

/** Personal organization over the browser fixture's existing project access. */
export class FakeProjectCategories {
  readonly categories = new Map<string, Category>()
  private ticks = 0

  constructor(private readonly server: FakeProjectServer) {}

  static handles(rpc: string) {
    return ["list_project_categories", "create_project_category", "rename_project_category", "move_project_category", "set_project_category_archived", "set_project_category_membership", "set_project_categories"].includes(rpc)
  }

  private tick() {
    return new Date(Date.UTC(2026, 10, 2, 12, 0, ++this.ticks)).toISOString()
  }

  private readable(user: string, id: string) {
    const project = this.server.projects.get(id)
    return project !== undefined && this.server.role(user, project) !== null
  }

  private own(user: string, id: string) {
    const category = this.categories.get(id)
    if (!category || category.owner !== user) throw new RemoteError("access", "Category unavailable")
    return category
  }

  private row(user: string, category: Category) {
    return {
      id: category.id, parent_id: category.parent, name: category.name, archived_at: category.archived_at,
      updated_at: category.updated_at, revision: category.revision,
      project_ids: [...category.projects].filter(id => this.readable(user, id)).sort(),
    }
  }

  private list(user: string) {
    return [...this.categories.values()].filter(category => category.owner === user)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map(category => this.row(user, category))
  }

  private changed(category: Category) {
    category.revision++
    category.updated_at = this.tick()
  }

  private name(value: unknown) {
    const name = String(value ?? "").trim().normalize("NFC")
    if (!name || [...name].length > 160 || /[\u0000-\u001f\u007f]/.test(name)) throw new RemoteError("invalid", "Category names must contain 1 to 160 characters without control characters.")
    return name
  }

  private unique(user: string, id: string, name: string, parent: string | null, message = "A category with that name already exists. Choose a different name.") {
    if ([...this.categories.values()].some(category => category.owner === user && category.id !== id && category.parent === parent && category.archived_at === null && category.name.toLowerCase() === name.toLowerCase())) {
      throw new RemoteError("path-taken", message)
    }
  }

  /** From the top category down to this one. */
  private path(id: string | null): Category[] {
    const category = id === null ? undefined : this.categories.get(id)
    return category ? [...this.path(category.parent), category] : []
  }

  /** A category and everything inside it. */
  private contents(category: Category): Category[] {
    return [category, ...[...this.categories.values()].filter(child => child.parent === category.id).flatMap(child => this.contents(child))]
  }

  private place(user: string, parent: string | null, moving?: Category) {
    if (parent === null) return
    const target = this.categories.get(parent)
    if (!target || target.owner !== user) throw new RemoteError("access", "The category to put this in is unavailable.")
    const path = this.path(parent)
    if (moving && path.includes(moving)) throw new RemoteError("invalid", "A category cannot go inside itself or a category inside it.")
    if (target.archived_at !== null) throw new RemoteError("archived", "The category to put this in is archived. Restore it first.")
    const levels = moving ? Math.max(...this.contents(moving).map(category => this.path(category.id).length)) - this.path(moving.id).length + 1 : 1
    if (path.length + levels > MAX_CATEGORY_LEVELS) throw new RemoteError("account-limit", `Categories can be at most ${MAX_CATEGORY_LEVELS} levels deep. Choose a place closer to the top.`)
  }

  /** What is inside an archived category waits for the outermost archived one. */
  private reachable(category: Category) {
    const holder = this.path(category.parent).find(above => above.archived_at !== null)
    if (holder) throw new RemoteError("archived", `This category is inside ${holder.name}, which is archived. Restore that category first.`)
  }

  call(user: string, rpc: string, args: Record<string, unknown> = {}): unknown {
    if (this.server.offline) throw new RemoteError("network", "Failed to fetch")
    if (this.server.limited) throw new RemoteError("account-limit", this.server.limited)
    if (rpc === "list_project_categories") return this.list(user)
    if (rpc === "set_project_categories") {
      const projectId = String(args.project_id)
      if (!this.readable(user, projectId)) throw new RemoteError("access", "Project unavailable")
      const ids = args.category_ids
      if (!Array.isArray(ids) || ids.length > 128 || ids.some(id => typeof id !== "string")) throw new RemoteError("invalid", "Invalid categories")
      const wanted = new Set(ids as string[])
      for (const id of wanted) if (this.own(user, id).archived_at !== null) throw new RemoteError("archived", "Category is archived")
      for (const category of this.categories.values()) {
        if (category.owner !== user || category.archived_at !== null) continue
        if (category.projects.has(projectId) === wanted.has(category.id)) continue
        if (wanted.has(category.id)) category.projects.add(projectId)
        else category.projects.delete(projectId)
        this.changed(category)
      }
      return this.list(user)
    }
    const id = String(args.category_id)
    if (rpc === "create_project_category") {
      const name = this.name(args.name)
      const previous = this.categories.get(id)
      if (previous) return this.row(user, this.own(user, id))
      const parent = typeof args.parent_id === "string" ? args.parent_id : null
      this.place(user, parent)
      this.unique(user, id, name, parent)
      const category: Category = { id, owner: user, parent, name, archived_at: null, updated_at: this.tick(), revision: 0, projects: new Set() }
      this.categories.set(id, category)
      return this.row(user, category)
    }
    const category = this.own(user, id)
    if (rpc === "rename_project_category") {
      const name = this.name(args.name)
      if (category.archived_at === null) this.unique(user, id, name, category.parent)
      if (category.name !== name) { this.reachable(category); category.name = name; this.changed(category) }
    } else if (rpc === "move_project_category") {
      if (args.parent_id === undefined) throw new Error("A move names its parent, or null for the top")
      const parent = typeof args.parent_id === "string" ? args.parent_id : null
      if (category.parent !== parent) {
        if (category.archived_at !== null) throw new RemoteError("archived", "Category is archived")
        this.place(user, parent, category)
        this.unique(user, id, category.name, parent, "A category with that name is already there. Rename one of them first.")
        category.parent = parent
        this.changed(category)
      }
    } else if (rpc === "set_project_category_archived") {
      const was = category.archived_at
      if ((was !== null) !== (args.archived === true)) {
        if (args.archived !== true) { this.reachable(category); this.unique(user, id, category.name, category.parent, "A category with that name already exists. Rename this category before restoring it.") }
        const time = args.archived === true ? this.tick() : null
        const together = args.archived === true || args.with_contents === true
        for (const each of together ? this.contents(category) : [category]) if (each.archived_at === was) { each.archived_at = time; this.changed(each) }
      }
    } else if (rpc === "set_project_category_membership") {
      const projectId = String(args.project_id)
      if (!this.readable(user, projectId)) throw new RemoteError("access", "Project unavailable")
      if (category.archived_at !== null) throw new RemoteError("archived", "Category is archived")
      const included = args.included === true
      if (category.projects.has(projectId) !== included) {
        if (included) category.projects.add(projectId)
        else category.projects.delete(projectId)
        this.changed(category)
      }
    } else throw new Error(`No category fixture for ${rpc}`)
    return this.row(user, category)
  }
}
