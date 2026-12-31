import { expect, test } from "bun:test"
import { MAX_CATEGORY_LEVELS } from "./model"
import { categoryTree, type CategoryRow } from "./tree"

// Rows as the store keeps them: in name order. A row's id is its path, to read results by.
const row = (id: string, parent_id: string | null = null, project_ids: string[] = [], archived_at: string | null = null): CategoryRow => ({ id, name: id.split("/").at(-1)!, parent_id, project_ids, archived_at })
const ids = (categories: readonly { id: string }[]) => categories.map(category => category.id)
const VIDEOS = [
  row("Talks", null, ["keynote"]),
  row("Videos", null, ["trailer", "both"]),
  row("Videos/Long", "Videos"),
  row("Videos/Shorts", "Videos", ["both"]),
  row("Videos/Shorts/Supabase", "Videos/Shorts", ["launch", "both"]),
]

test("active categories read in order, each followed by what is inside it", () => {
  const tree = categoryTree(VIDEOS)
  expect(tree.places.map(place => [place.category.id, place.above.length])).toEqual([
    ["Talks", 0], ["Videos", 0], ["Videos/Long", 1], ["Videos/Shorts", 1], ["Videos/Shorts/Supabase", 2],
  ])
  expect(ids(tree.inside(null))).toEqual(["Talks", "Videos"])
  expect(ids(tree.inside("Videos"))).toEqual(["Videos/Long", "Videos/Shorts"])
  expect(ids(tree.above("Videos/Shorts/Supabase"))).toEqual(["Videos", "Videos/Shorts"])
  expect(tree.above("Talks")).toEqual([])
  expect(tree.above("missing")).toEqual([])
  expect(tree.countInside("Videos")).toBe(3)
})

test("a category holds its own projects and those inside it, each once", () => {
  const tree = categoryTree(VIDEOS)
  expect([...tree.projectIds("Videos")].sort()).toEqual(["both", "launch", "trailer"])
  expect([...tree.projectIds("Videos/Shorts")].sort()).toEqual(["both", "launch"])
  expect(tree.projectIds("Videos/Long").size).toBe(0)
  expect(tree.projectIds("missing").size).toBe(0)
})

test("what is inside an archived category is neither shown nor counted, whatever its own row says", () => {
  const tree = categoryTree([row("Videos", null, ["trailer"]), row("Videos/Shorts", "Videos", ["short"], "t1"), row("Videos/Shorts/Supabase", "Videos/Shorts", ["launch"])])
  expect(tree.places.map(place => place.category.id)).toEqual(["Videos"])
  expect([...tree.projectIds("Videos")]).toEqual(["trailer"])
  expect(ids(tree.above("Videos/Shorts/Supabase"))).toEqual(["Videos", "Videos/Shorts"])
})

test("only the outermost archived category is offered, with how many come back with it", () => {
  const archived = categoryTree([
    row("Talks"),
    row("Talks/Old", "Talks", [], "t0"),
    row("Videos", null, [], "t2"),
    row("Videos/Drafts", "Videos", [], "t1"),
    row("Videos/Shorts", "Videos", [], "t2"),
    row("Videos/Shorts/Supabase", "Videos/Shorts", [], "t2"),
  ])
  expect(ids(archived.restorable)).toEqual(["Talks/Old", "Videos"])
  expect(archived.restorable.map(category => archived.comesBackWith(category))).toEqual([0, 2])
})

test("a category can go anywhere but itself, what is inside it, and where it would be too deep", () => {
  const tree = categoryTree(VIDEOS)
  expect(tree.destinations("Videos/Shorts").places.map(place => place.category.id)).toEqual(["Talks", "Videos", "Videos/Long"])
  expect(tree.destinations("Videos").places.map(place => place.category.id)).toEqual(["Talks"])
  expect(tree.destinations("Videos").tooDeep).toBe(false)

  const chain = Array.from({ length: MAX_CATEGORY_LEVELS }, (_, index) => row(`level ${index + 1}`, index === 0 ? null : `level ${index}`))
  const deep = categoryTree([...chain, row("one"), row("two"), row("two/inside", "two", [], "archived")])
  expect(deep.destinations("one")).toMatchObject({ tooDeep: true })
  expect(deep.destinations("one").places.map(place => place.category.id)).toEqual(["level 1", "level 2", "level 3", "level 4", "two"])
  // An archived category inside it still needs its level when it is restored.
  expect(deep.destinations("two").places.map(place => place.category.id)).toEqual(["level 1", "level 2", "level 3", "one"])
})

test("rows that do not make a tree still show every category once", () => {
  // A copy can mix rows read at different times: a missing parent, or a pair that was swapped between reads.
  const tree = categoryTree([row("a", "b"), row("b", "a"), row("c", "a"), row("itself", "itself"), row("orphan", "gone", ["note"])])
  expect(tree.places.map(place => place.category.id)).toEqual(["a", "b", "c", "itself", "orphan"])
  expect(tree.places.every(place => place.above.length === 0)).toBe(true)
  expect(tree.above("c")).toEqual([])
  expect([...tree.projectIds("orphan")]).toEqual(["note"])
  expect(tree.destinations("a").places).toHaveLength(4)
})
