import { expect, test } from "bun:test"
import { d2ErrorLines } from "./d2ErrorLines"

test("D2 errors use the actual entry path and keep each diagnostic and virtual import", () => {
  const message = JSON.stringify([{ errmsg: "index.d2:1:2: missing edge" }, { errmsg: "other.d2:2:4: bad shape" }])
  expect(d2ErrorLines("art/$&.d2", message)).toEqual(["art/$&.d2:1:2: missing edge", "other.d2:2:4: bad shape"])
  for (const other of ["engine unavailable", "[]", "[null]", '[{"unexpected":"value"}]']) {
    expect(d2ErrorLines("file.d2", other)).toEqual([other])
  }
})
