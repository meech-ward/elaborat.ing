import { describe, expect, test } from "bun:test"
import { actionsPlace, headingFor, isDestination } from "./linkActions"

describe("where the actions on a link go", () => {
  // A column of text from 20 to 370 with a line every 28, each 20 high, in a phone's note.
  const line = (index: number, right = 370, left = 20) => ({ left, right, top: 100 + index * 28, bottom: 120 + index * 28 })
  const phone = { width: 180, height: 46, column: 374, heading: false, links: [], view: { width: 390, top: 0, bottom: 600 } }
  const covers = (spot: { left: number; top: number }, box: ReturnType<typeof line>, { width, height } = phone) =>
    box.right > spot.left && box.left < spot.left + width && box.bottom > spot.top && box.top < spot.top + height

  test("in a margin that holds them, level with the link, and under a heading's Comment button", () => {
    const wide = { width: 90, height: 66, column: 700, view: { width: 900, top: 0, bottom: 600 }, taken: [line(0, 690), line(1, 690)], links: [] }
    expect(actionsPlace(line(3), { ...wide, heading: false })).toEqual({ left: 708, top: 161 })
    // That button is 32 high, level with the heading.
    expect(actionsPlace(line(3), { ...wide, heading: true }).top).toBeGreaterThanOrEqual(194 + 16)
  })

  test("in the nearest blank space at the right, clear of every word and of the ends of lines", () => {
    // Two full lines around the link, then a paragraph's short last line and the space under it.
    const link = line(1, 120, 60)
    const taken = [line(-3), line(-2), line(-1), line(0), line(1), line(2), line(3, 90), line(5), line(6)]
    const spot = actionsPlace(link, { ...phone, taken })
    expect(spot.left).toBe(202)
    for (const box of [...taken, link]) expect(covers(spot, box)).toBe(false)
    expect(spot.top).toBeGreaterThan(line(2).bottom)
    expect(spot.top).toBeLessThan(line(4).bottom)
  })

  test("on the link's own line only with room left after its words", () => {
    const alone = (right: number) => actionsPlace(line(4, right), { ...phone, taken: [line(4, right)] })
    expect(alone(100).top).toBe(line(4).top + 10 - 23)
    const beside = alone(190)
    expect(covers(beside, { ...line(4, 222) })).toBe(false)
  })

  test("a line away from the link in dense text, above it where there is room", () => {
    const taken = Array.from({ length: 30 }, (_, index) => ({ ...line(index - 4) }))
    expect(actionsPlace(line(6, 200, 100), { ...phone, taken }).top + phone.height).toBeLessThanOrEqual(line(5).top)
    expect(actionsPlace(line(-3, 200, 100), { ...phone, taken }).top).toBeGreaterThanOrEqual(line(-2).bottom)
  })

  test("in the part of an embedded note that is on screen", () => {
    const taken = Array.from({ length: 30 }, (_, index) => ({ ...line(index - 4) }))
    const view = { width: 390, top: line(4).top - 6, bottom: line(12).top }
    const within = (index: number, more = {}) => {
      const { top } = actionsPlace(line(index, 200, 100), { ...phone, taken, view, ...more })
      return top >= view.top && top + phone.height <= view.bottom
    }
    // Dense text, and a margin that holds them, level with a link half out of sight.
    expect([4, 5, 8, 11].map((index) => within(index))).toEqual([true, true, true, true])
    expect([4, 11, 12].map((index) => within(index, { column: 180 }))).toEqual([true, true, true])
  })

  test("in dense text on a side of the link that covers no other link", () => {
    const taken = Array.from({ length: 30 }, (_, index) => ({ ...line(index - 4) }))
    const link = line(6, 200, 100)
    const place = (...links: ReturnType<typeof line>[]) => actionsPlace(link, { ...phone, taken, links: [link, ...links] })
    const [right, left] = [(index: number) => line(index, 370, 250), (index: number) => line(index, 100, 20)]
    // Above it; under it; then the same at the left, still a line away from the link.
    expect(place()).toEqual({ left: 202, top: link.top - 28 - 46 })
    expect(place(right(4))).toEqual({ left: 202, top: link.bottom + 28 })
    expect(place(right(4), right(8))).toEqual({ left: 8, top: link.top - 28 - 46 })
    // With links on every side, where they always were.
    expect(place(right(4), right(8), left(4), left(8))).toEqual(place())
    // Never off the screen, where they would be moved back over the link.
    const last = line(16, 200, 100)
    expect(actionsPlace(last, { ...phone, taken, links: [right(14)] })).toEqual({ left: 8, top: last.top - 28 - 46 })
  })
})

test("a heading is found by GitHub's name for it", () => {
  const headings = ["Goals", "What's next? (soon)", "Deep & wide", "Goals", "goals-1", "Über snake_case", " Étape 2 "].map((textContent) => ({ textContent }))
  const at = (id: string) => headings.findIndex((heading) => heading === headingFor(headings, id))
  expect(["goals", "whats-next-soon", "deep--wide", "goals-1", "goals-1-1", "über-snake_case", "étape-2"].map(at)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(at("Goals")).toBe(0)
  expect(at("nowhere")).toBe(-1)
})

test("a link goes to a file, a heading, an email address or a web page, and nowhere else", () => {
  for (const value of ["notes/plan.md", "../a new place.md", "#goals", "https://example.com/a?b#c", "HTTP://example.com", "mailto:me@example.com", "me@example.com", "www.example.com"])
    expect(isDestination(value)).toBe(true)
  for (const value of ["", "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "//example.com", "https://", "a\nb"])
    expect(isDestination(value)).toBe(false)
})
