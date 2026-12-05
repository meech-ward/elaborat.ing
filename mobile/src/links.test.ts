import { describe, expect, test } from "bun:test"
import { classifyLink, shareableWorkbenchLink, workbenchLink } from "./links"

const origin = "https://work.example"

describe("workbench navigation", () => {
  test("only the configured HTTPS origin stays in the app", () => {
    expect(classifyLink(origin + "/sign-up", origin)).toBe("workbench")
    for (const url of ["https://work.example.evil.test", "https://work.example:8443", "http://work.example", "mailto:help@example.org", "tel:123"]) {
      expect(classifyLink(url, origin)).toBe("external")
    }
    for (const url of ["javascript:alert(1)", "data:text/html,hello", "file:///a", "https://u:p@work.example",
      "https://work.example\\@evil.test", "https:\n//work.example", "https:////work.example", "/projects/a"]) {
      expect(classifyLink(url, origin)).toBe("blocked")
    }
  })

  test("preserves the exact document path, query and fragment on verified links", () => {
    for (const path of ["/projects/p/note%20one.md?mode=source#heading", "/s/token", "/sign-in?next=%2Fprojects%2Fp#access_token=test", "/sign-in#token_hash=synthetic-token&type=email&redirect_to=https%3A%2F%2Fwork.example%2Fsign-in", "/update-password?code=test"]) {
      expect(workbenchLink(origin + path, origin)).toBe(origin + path)
    }
    for (const url of [null, origin + "/", origin + "/oauth/consent", origin + "/sign-in/other", "http://work.example/s/t", "https://evil.test/s/t"]) {
      expect(workbenchLink(url, origin)).toBeNull()
    }
  })

  test("the custom scheme opens content only and cannot deliver sign-in parameters", () => {
    expect(workbenchLink("elaborating://projects/p/file%20one.md", origin)).toBe(origin + "/projects/p/file%20one.md")
    expect(workbenchLink("elaborating://s/token", origin)).toBe(origin + "/s/token")
    for (const url of ["elaborating://sign-in/?code=test", "elaborating://s/token#access_token=test", "elaborating://s/token?code=test",
      "elaborating://s@work.example/token", "elaborating://projects:80/p", "elaborating:///projects/p"]) {
      expect(workbenchLink(url, origin)).toBeNull()
    }
  })

  test("shares canonical content URLs without account data or device-local paths", () => {
    for (const path of ["/", "/s/token", "/projects/p", "/projects/p/folder/file.md"]) {
      expect(shareableWorkbenchLink(origin + path + "?code=test#access_token=test", origin)).toBe(origin + path)
    }
    for (const path of ["/sign-in", "/oauth/consent", "/update-password", "/agents", "/projects/6c0ca1a0-0000-4000-8000-000000000001/note.md"]) {
      expect(shareableWorkbenchLink(origin + path, origin)).toBeNull()
    }
    expect(shareableWorkbenchLink("https://elsewhere.test/projects/p", origin)).toBeNull()
  })
})
