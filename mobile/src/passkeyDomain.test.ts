import { expect, test } from "bun:test"
import { hostedAuthOrigin, passkeyDomain } from "./passkeyDomain"

test("production and its mobile preview keep the existing passkey identity", () => {
  expect(passkeyDomain("https://elaborat.ing", hostedAuthOrigin)).toBe("elaborat.ing")
  expect(passkeyDomain("https://mobile-preview.elaborat.ing", hostedAuthOrigin)).toBe("elaborat.ing")
})

test("an unrelated preview cannot ship with the hosted project's passkeys", () => {
  for (const host of ["c5-device-20261211-elaborating.sam-da1.workers.dev", "elaborat.ing.example.org", "notelaborat.ing"]) {
    expect(() => passkeyDomain(`https://${host}`, hostedAuthOrigin)).toThrow("existing passkeys")
  }
  expect(passkeyDomain("https://notes.example.org", "https://auth.example.org")).toBe("notes.example.org")
})
