import { expect, test } from "bun:test"
import { readingScroll } from "./readingScroll"

test("springing back at the last line does not reverse the direction of a reading swipe", () => {
  const offsets = [180.25, 240, 260, 277, 256, 240, 221]
  expect(offsets.map(scrollTop => readingScroll({ scrollTop, scrollHeight: 1440, clientHeight: 1200 })))
    .toEqual([180.25, 240, 240, 240, 240, 240, 221])
})

test("a bounce above the title or on a short note reports the start", () => {
  expect(readingScroll({ scrollTop: -22, scrollHeight: 1440, clientHeight: 1200 })).toBe(0)
  expect(readingScroll({ scrollTop: 18, scrollHeight: 900, clientHeight: 1200 })).toBe(0)
})
