import { describe, expect, test } from "bun:test"
import type { ThreadPlace } from "../controller"
import { sectionAnchor, textAnchor } from "../placement"
import type { RemoteComment, RemoteThread } from "../remote"
import { author, fileNoun, newComments, threadViews, type Viewer } from "./threadViews"

const FILE = "aaaaaaaa-0000-4000-8000-00000000000a"
const ME = "11111111-1111-4111-8111-111111111111"
const OTHER = "22222222-2222-4222-8222-222222222222"
const id = (n: number) => `cccccccc-0000-4000-8000-${String(n).padStart(12, "0")}`
const SOURCE = "# Plan\n\nShip the panel first.\n\n## Steps\n\nThen the markers.\n"
const SHIP = "Ship the panel first."
const at = (text: string) => SOURCE.indexOf(text)

function comment(n: number, user: string | null, body: string | null = "Hi", viaAgent = false): RemoteComment {
  return {
    id: id(n),
    author: user ? { user_id: user, email: user === ME ? "me@example.com" : "ada@example.com" } : null,
    via_agent: viaAgent,
    body,
    created_at: "2026-09-27T10:00:00Z",
    edited_at: null,
    deleted_at: body === null ? "2026-09-27T11:00:00Z" : null,
  }
}

function thread(n: number, anchor: RemoteThread["anchor"], comments: RemoteComment[], resolved = false): RemoteThread {
  return {
    id: id(100 + n),
    file_id: FILE,
    path: "plan.md",
    file_deleted: false,
    file_version: 1,
    anchor,
    created_at: `2026-09-27T0${n}:00:00Z`,
    resolved_at: resolved ? "2026-09-27T12:00:00Z" : null,
    resolved_by: resolved ? { user_id: OTHER, email: "ada@example.com" } : null,
    comments,
  }
}

const me: Viewer = { userId: ME, owner: false }
const owner: Viewer = { userId: ME, owner: true }
const NONE = new Map<string, ThreadPlace>()

describe("threadViews", () => {
  const steps = thread(1, sectionAnchor(SOURCE, at("## Steps")), [comment(1, OTHER)])
  const ship = thread(2, textAnchor(SOURCE, at(SHIP), at(SHIP) + SHIP.length), [comment(2, ME), comment(3, OTHER)])
  const whole = thread(3, { kind: "document" }, [comment(4, OTHER)])
  const done = thread(4, { kind: "document" }, [comment(5, OTHER)], true)
  const threads = [steps, ship, whole, done]

  test("lists the whole file first, then by place in the file, and keeps resolved apart", () => {
    const { open, resolved } = threadViews(threads, NONE, me, "note")
    expect(open.map((view) => view.id)).toEqual([whole.id, ship.id, steps.id])
    expect(resolved.map((view) => view.id)).toEqual([done.id])
    expect(resolved[0].resolved).toEqual({ by: { name: "ada@example.com" }, at: "2026-09-27T12:00:00Z" })
  })

  test("describes each anchor as the file on screen placed it", () => {
    const places = new Map<string, ThreadPlace>([
      [ship.id, { attached: true, text: "Ship the panel first!", range: { start: 40, end: 61 } }],
      [steps.id, { attached: true, text: "## Steps", range: { start: 2, end: 10 } }],
    ])
    const { open } = threadViews(threads, places, me, "drawing")
    expect(open.map((view) => view.anchor)).toEqual([
      { kind: "document", label: "Whole drawing" },
      { kind: "section", heading: "Steps" },
      { kind: "text", quote: "Ship the panel first!" },
    ])
  })

  test("threads whose text is gone are detached and keep their place, where their text was", () => {
    const places = new Map<string, ThreadPlace>([
      [ship.id, { attached: false }],
      [steps.id, { attached: true, range: { start: at("## Steps") - SHIP.length, end: at("## Steps") - SHIP.length + 8 } }],
    ])
    const { open } = threadViews(threads, places, me, "note")
    expect(open.map((view) => [view.id, view.detached])).toEqual([
      [whole.id, false],
      [ship.id, true],
      [steps.id, false],
    ])
    expect(open[1].anchor).toEqual({ kind: "text", quote: SHIP, detached: true })
  })

  test("people edit their own comments; they and the owner delete them", () => {
    const [mine, theirs] = threadViews([ship], NONE, me, "note").open[0].comments
    expect([mine.canEdit, mine.canDelete, theirs.canEdit, theirs.canDelete]).toEqual([true, true, false, false])
    const [, asOwner] = threadViews([ship], NONE, owner, "note").open[0].comments
    expect([asOwner.canEdit, asOwner.canDelete]).toEqual([false, true])
  })

  test("the caller's request is separate from thread authorship; an agent's comment links its version", () => {
    const asked = { ...ship, ask_agent: true }
    asked.comments = [...ship.comments, { ...comment(10, ME, "Done.", true), agent: "Claude", file_version: 4 }]
    const [mine] = threadViews([asked], NONE, me, "note").open
    expect([mine.askAgent, mine.own]).toEqual([true, true])
    expect(mine.comments[2]).toMatchObject({ viaAgent: true, agent: "Claude", version: 4 })
    const [theirs] = threadViews([steps], NONE, me, "note").open
    expect([theirs.askAgent, theirs.own]).toEqual([false, false])
    expect(theirs.comments[0]).toMatchObject({ viaAgent: false, agent: null, version: null })
  })

  test("link originals stay read only and private answers retain their identity and saved version", () => {
    const linked: RemoteThread = { ...ship, source: "link", retired_link: true, ask_agent: true,
      agent_ask: { asked_by: { user_id: ME, email: "me@example.com" }, note: "Review Ada's point.", revision: 8, created_at: "2026-11-10T00:00:00Z" },
      private_answers: [{ ...comment(10, ME, "Checked.", true), agent: "Claude", file_version: 4 }] }
    const places = new Map<string, ThreadPlace>([[linked.id, { attached: false }]])
    const [view] = threadViews([linked], places, owner, "note").open
    expect(view).toMatchObject({ source: "link", retiredLink: true, askAgent: true, agentNote: "Review Ada's point.", attachable: false })
    expect(view.comments.every(comment => !comment.canEdit && !comment.canDelete)).toBe(true)
    expect(view.privateAnswers[0]).toMatchObject({ body: "Checked.", viaAgent: true, agent: "Claude", version: 4, canEdit: false, canDelete: false })
    expect(newComments([linked], new Set(ship.comments.map(comment => comment.id)), owner)).toBe(1)
  })

  test("a detached text or section thread may be attached again by its creator, an editor or the owner", () => {
    const gone = new Map<string, ThreadPlace>([
      [ship.id, { attached: false }],
      [steps.id, { attached: false }],
      [whole.id, { attached: true }],
    ])
    const attachable = (viewer: Viewer, places = gone) =>
      threadViews([ship, steps, whole], places, viewer, "note").open.filter((view) => view.attachable).map((view) => view.id)
    // `ship` is the viewer's own; `steps` someone else's; a whole file thread is never detached.
    expect(attachable(me)).toEqual([ship.id])
    expect(attachable({ ...me, editor: true })).toEqual([ship.id, steps.id])
    expect(attachable(owner)).toEqual([ship.id, steps.id])
    expect(attachable({ userId: OTHER, owner: false })).toEqual([steps.id])
    // Not while its text is there.
    expect(attachable(owner, NONE)).toEqual([])
  })

  test("a deleted account and a deleted comment", () => {
    const view = threadViews([thread(7, { kind: "document" }, [comment(8, null, null), comment(9, OTHER)])], NONE, me, "note").open[0]
    expect(view.comments[0]).toMatchObject({ author: null, body: null, canEdit: false, canDelete: false })
  })
})

test("people show by their name, else their email", () => {
  expect(author({ user_id: ME, email: "ada@example.com", name: "Ada Lovelace" })).toEqual({ name: "Ada Lovelace" })
  expect(author({ user_id: ME, email: "ada@example.com", name: "ada@example.com" })).toEqual({ name: "ada@example.com" })
  // A server from before names, and an account with neither.
  expect(author({ user_id: ME, email: "ada@example.com" })).toEqual({ name: "ada@example.com" })
  expect(author({ user_id: ME, email: null, name: null })).toEqual({ name: "Unknown account" })
  expect(author(null)).toBeNull()
})

test("files are called what they are", () => {
  expect(["a.md", "a.mdx", "a.excalidraw", "a.excalidraw.md", "a.d2", "a.json"].map(fileNoun)).toEqual(["note", "note", "drawing", "drawing", "diagram", "file"])
})

test("new comments count what came from elsewhere, not the viewer's own", () => {
  const threads = [
    thread(1, { kind: "document" }, [comment(1, OTHER), comment(2, ME), comment(3, ME, "From my agent", true), comment(4, OTHER, null)]),
  ]
  expect(newComments(threads, new Set(), me)).toBe(2)
  expect(newComments(threads, new Set([id(1)]), me)).toBe(1)
})
