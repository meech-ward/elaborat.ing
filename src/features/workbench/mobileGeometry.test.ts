import { expect, test } from "bun:test"
import { cornerControls, documentTopInset, foldInsets } from "./mobileGeometry"

test("a central island leaves corner controls at the optical margin", () => {
  const positions = cornerControls({ top: 104, bottom: 34, left: 0, right: 0, width: 393, height: 830,
    regions: [{ kind: "occlusion", x: 130, y: 0, width: 133, height: 59 }] })
  expect(positions.topLeft).toBe(16)
  expect(positions.topRight).toBe(16)
})
test("a corner camera moves only the control it intersects", () => {
  const positions = cornerControls({ top: 0, bottom: 0, left: 0, right: 0, width: 466, height: 678,
    regions: [{ kind: "occlusion", x: 405, y: -4, width: 65, height: 55 }] })
  expect(positions.topLeft).toBe(16)
  expect(positions.topRight).toBe(67)
  expect(positions.bottomRight).toBe(16)
})
test("old shells keep asymmetric cutout clearance", () => {
  expect(cornerControls({ top: 0, bottom: 21, left: 59, right: 0 }).left).toBe(59)
  expect(cornerControls({ top: 59, bottom: 34, left: 0, right: 0 }).topLeft).toBe(59)
})
test("a partial fold constrains a continuous document and fully open removes it", () => {
  expect(foldInsets(900, 620, [{ kind: "division", x: 430, y: 0, width: 40, height: 620 }]))
    .toEqual({ top: 0, bottom: 0, left: 0, right: 470 })
  expect(foldInsets(620, 900, [{ kind: "division", x: 0, y: 430, width: 620, height: 40 }]))
    .toEqual({ top: 0, bottom: 470, left: 0, right: 0 })
  expect(foldInsets(900, 620, [])).toEqual({ top: 0, bottom: 0, left: 0, right: 0 })
})

test("the first line clears the camera in compact and expanded fullscreen without reserving a second bar", () => {
  const safe = { top: 48, left: 0, right: 0, bottom: 34 }
  const geometry = { ...safe, safe, top: 106, regions: [{ kind: "occlusion" as const, x: 128, y: 0, width: 140, height: 59.5 }] }
  for (const compact of [true, false]) expect(documentTopInset(geometry, compact, true)).toBe(76)
  expect(documentTopInset(geometry, false, false, 122)).toBe(0)
  expect(documentTopInset({ ...geometry, top: 48 }, true, false, 122)).toBe(122)
})
