import { describe, expect, test } from "bun:test"
import { createEmailLinkVerifier, readEmailLink } from "./emailLink"

const token = "a".repeat(64)
const link = (extra = "") => `https://elaborat.ing/sign-in#token_hash=${token}&type=email${extra}`
describe("email links on the app's associated domain", () => {
  test("a preview email opens its own associated domain and keeps the continuation in the query", () => {
    const href = `https://mobile-preview.elaborat.ing/sign-in?next=%2Fprojects%2Fsample%2Fnote.mdx#token_hash=${token}&type=email`
    expect(readEmailLink(href)).toEqual({ token, next: "/projects/sample/note.mdx" })
    expect(new URL(href).origin).toBe("https://mobile-preview.elaborat.ing")
    expect(new URL(href).search).not.toContain(token)
  })
  test("keeps the token in the fragment and preserves a local continuation", () => {
    const redirect = encodeURIComponent("https://elaborat.ing/sign-in?next=%2Fprojects%2Fsample%2Fnote.mdx")
    expect(readEmailLink(link(`&redirect_to=${redirect}`))).toEqual({ token, next: "/projects/sample/note.mdx" })
    expect(new URL(link()).search).toBe("")
  })
  test("rejects unrelated token types and unsafe return origins", () => {
    expect(readEmailLink(link().replace("type=email", "type=recovery"))).toBeNull()
    expect(readEmailLink(link().replace(token, "short"))).toBeNull()
    expect(readEmailLink(link().replace("/sign-in", "/projects/a"))).toBeNull()
    expect(readEmailLink(link("&redirect_to=" + encodeURIComponent("https://evil.example/sign-in?next=/bad")))?.next).toBe("/")
    expect(readEmailLink(link("&redirect_to=" + encodeURIComponent("https://elaborat.ing/sign-in?next=//evil.example")))?.next).toBe("/")
  })
  test("verifies a one-use token once across duplicate effects", async () => {
    let calls = 0
    const verify = createEmailLinkVerifier(async () => { calls++ })
    const first = verify(token)
    expect(verify(token)).toBe(first)
    await first
    await verify(token)
    expect(calls).toBe(1)
  })
})
