import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { checkParity } from "../scripts/check-parity"

let root: string
function fixture(path: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), "")
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "elaborating-parity-"))
  fixture("src/features/notes/index.ts")
  fixture("src/routes/library.tsx")
})
afterEach(() => rmSync(root, { recursive: true }))

test("a route needs an explicit mapping and a new shared feature needs a CI journey", () => {
  const { errors } = checkParity(root, [])
  expect(errors).toHaveLength(2)
  expect(errors.join(" ")).toContain("src/routes/library.tsx")
  expect(errors.join(" ")).toContain("tests/browser/notes.spec.ts")
})

test("mapped routes and shared features resolve to real suites, including a same-name feature", () => {
  const area = { name: "Library", delivery: "shared", surfaces: ["src/routes/library.tsx"], checks: ["tests/browser/library.spec.ts"] }
  fixture("tests/browser/notes.spec.ts")
  expect(checkParity(root, [area]).errors.join(" ")).toContain("existing CI test suite")
  fixture(area.checks[0])
  const { areas, errors } = checkParity(root, [area])
  expect(errors).toEqual([])
  expect(areas.map(row => row.name)).toEqual(["Library", "notes"])
})
