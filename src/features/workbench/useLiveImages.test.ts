import { expect, test } from "bun:test"
import { liveImageName } from "./useLiveImages"

test("two pictures with one name never have the same name in a live note", () => {
  const [mine, theirs] = ["1f0c9a7e-3b52-4d1e-8c44-0a9b7c6d5e4f", "a2b4c6d8-3b52-4d1e-8c44-0a9b7c6d5e4f"]
  for (const name of ["image", "original", "Screenshot"]) expect(liveImageName(name, mine)).not.toBe(liveImageName(name, theirs))
  expect(liveImageName("Screenshot", mine)).toBe("Screenshot-1f0c9a7e")
})
