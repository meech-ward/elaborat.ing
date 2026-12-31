import { expect, test } from "bun:test"
import { classify } from "./remote"

test("a database that cannot do it now is asked again later; a refusal is not", () => {
  // Restarting, no connection left, too slow, two writes in each other's way, and PostgREST waiting for the database.
  for (const code of ["57P01", "57P03", "57014", "53300", "08006", "40P01", "40001", "PGRST000", "PGRST001", "PGRST002", "PGRST003"])
    expect([code, classify({ code, message: "m" }).kind]).toEqual([code, "network"])
  for (const code of ["22023", "P0001", "XX000", "PGRST202", "PGRST116"]) expect([code, classify({ code, message: "m" }).kind]).toEqual([code, "invalid"])
  expect(classify({ code: "42501" }).kind).toBe("access")
  expect(classify({ code: "PGRST301" }).kind).toBe("access")
  expect(classify({ message: "Failed to fetch" }).kind).toBe("network")
})
