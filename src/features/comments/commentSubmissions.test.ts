import { expect, test } from "bun:test"
import { CommentSubmissions } from "./commentSubmissions"

test("an acknowledgement after dismissal cannot discard the next draft", () => {
  const drafts = new CommentSubmissions()
  drafts.writeDraft("thread", "First")
  const sent = drafts.begin("thread", "First")
  drafts.writeDraft("thread", "First with a later change")
  expect(drafts.release("thread", sent)).toBe(false)
  expect(drafts.readDraft("thread")).toBe("First with a later change")
  const next = drafts.begin("thread", "First with a later change")
  expect(drafts.release("thread", next)).toBe(true)
  expect(drafts.readDraft("thread")).toBe("")
})
