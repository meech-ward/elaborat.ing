import { MAX_CATEGORY_LEVELS } from "./model"

/** What placing a category needs. The rest of a row comes along unchanged. */
export type CategoryRow = {
  id: string
  name: string
  project_ids: readonly string[]
  parent_id?: string | null
  archived_at?: string | null
}

/** An active category where it sits: `above` runs from the top down to its parent, so its level is `above.length + 1`. */
export type CategoryPlace<T extends CategoryRow> = { category: T; above: T[] }

export type CategoryTree<T extends CategoryRow = CategoryRow> = ReturnType<typeof categoryTree<T>>

/**
 * How an account's categories sit inside each other, from the rows' parents,
 * keeping the rows' order among those that share a parent.
 *
 * The server keeps the rows a tree. This copy can mix rows read at different
 * times, so a category it cannot place, because its parent is missing or
 * because rows point at each other, counts as top-level: nothing a person made
 * disappears, and nothing here can loop. An active category inside an archived
 * one is not shown as active.
 */
export function categoryTree<T extends CategoryRow>(categories: readonly T[]) {
  const byId = new Map(categories.map(category => [category.id, category]))
  const isActive = (category: T) => (category.archived_at ?? null) === null
  const parentOf = (category: T): T | null => {
    const parent = byId.get(category.parent_id ?? "") ?? null
    const seen = new Set([category.id])
    for (let next = parent; next; next = byId.get(next.parent_id ?? "") ?? null) {
      if (seen.has(next.id)) return null
      seen.add(next.id)
    }
    return parent
  }
  const children = new Map<string | null, T[]>()
  for (const category of categories) {
    const id = parentOf(category)?.id ?? null
    const siblings = children.get(id)
    if (siblings) siblings.push(category)
    else children.set(id, [category])
  }
  const childrenOf = (id: string | null): T[] => children.get(id) ?? []

  /** The active categories directly inside one, or at the top for null. */
  const inside = (id: string | null): T[] => childrenOf(id).filter(isActive)

  /** Every active category, each followed by the ones inside it. */
  const places: CategoryPlace<T>[] = []
  const visit = (id: string | null, above: T[]) => {
    for (const category of inside(id)) {
      places.push({ category, above })
      visit(category.id, [...above, category])
    }
  }
  visit(null, [])
  const active = new Set(places.map(place => place.category.id))
  const isUnder = (place: CategoryPlace<T>, id: string) => place.above.some(category => category.id === id)

  /** The categories a category is inside, from the top down. */
  const above = (id: string): T[] => {
    const trail: T[] = []
    const category = byId.get(id)
    for (let parent = category ? parentOf(category) : null; parent; parent = parentOf(parent)) trail.unshift(parent)
    return trail
  }

  /** The projects in a category and in every active category inside it, each once. */
  const projectIds = (id: string): Set<string> => {
    const ids = new Set(byId.get(id)?.project_ids)
    for (const place of places) if (isUnder(place, id)) for (const projectId of place.category.project_ids) ids.add(projectId)
    return ids
  }

  /** How many active categories are inside one, at every level. */
  const countInside = (id: string): number => places.filter(place => isUnder(place, id)).length

  /** How many levels a category takes up with what is inside it, archived ones included, since restoring one brings it back there. */
  const levels = (id: string): number => 1 + Math.max(0, ...childrenOf(id).map(child => levels(child.id)))

  /**
   * Where a category can go: every active category but itself and those inside
   * it. `tooDeep` says some were left out because what it holds would end up
   * below the last level.
   */
  const destinations = (id: string): { places: CategoryPlace<T>[]; tooDeep: boolean } => {
    const outside = places.filter(place => place.category.id !== id && !isUnder(place, id))
    const deepest = MAX_CATEGORY_LEVELS - levels(id)
    const allowed = outside.filter(place => place.above.length + 1 <= deepest)
    return { places: allowed, tooDeep: allowed.length < outside.length }
  }

  /** The archived categories a person can restore. One inside another archived category waits for that one. */
  const restorable = categories.filter(category => {
    if (isActive(category)) return false
    const parent = parentOf(category)
    return parent === null || active.has(parent.id)
  })

  /** How many categories come back when an archived one is restored: those archived at the same moment. */
  const comesBackWith = (category: T): number => childrenOf(category.id)
    .filter(child => child.archived_at === category.archived_at)
    .reduce((count, child) => count + 1 + comesBackWith(child), 0)

  return { places, inside, above, projectIds, countInside, destinations, restorable, comesBackWith }
}
