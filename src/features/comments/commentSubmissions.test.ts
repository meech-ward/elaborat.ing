import { expect, test } from "bun:test"
import { CommentSubmissions } from "./commentSubmissions"
import type { CommentRequest } from "./controller"

const on = (fileId: string): CommentRequest => ({ file: { path: `${fileId}.md`, fileId, fileVersion: 1 }, anchor: { kind: "document" } })

test("words written for a new comment go along to other text of the same file, and to no other file", () => {
  const submissions = new CommentSubmissions()
  const [first, second, elsewhere] = [on("a"), on("a"), on("b")]
  expect(submissions.typed(first)).toBe(false)
  submissions.writeDraft(first, "Half a thought")
  submissions.carry(elsewhere)
  expect(submissions.readDraft(elsewhere)).toBe("")
  submissions.carry(second)
  expect(submissions.readDraft(second)).toBe("Half a thought")
  expect([submissions.begunOn("a"), submissions.begunOn("b"), submissions.begunOn(undefined)]).toEqual([second, null, null])
  // Nobody wrote in the second form yet, so it takes the keyboard.
  expect([submissions.typed(first), submissions.typed(second)]).toEqual([true, false])
  expect(submissions.formKey(second)).not.toBe(submissions.formKey(first))
  expect(submissions.readDraft(first)).toBe("")
  // Sent or given up, nothing goes along any more.
  submissions.release(second)
  submissions.carry(first)
  expect(submissions.readDraft(first)).toBe("")
  expect(submissions.begunOn("a")).toBeNull()
})

test("words on their way to the server stay with their comment, and go along once that failed", () => {
  const submissions = new CommentSubmissions()
  const [first, second, third] = [on("a"), on("a"), on("a")]
  submissions.writeDraft(first, "Sent")
  const sent = submissions.begin(first, "Sent")
  submissions.carry(second)
  expect(submissions.readDraft(second)).toBe("")
  submissions.failed(first)
  // Sent again as it is, it is the same comment.
  expect(submissions.begin(first, "Sent")).toBe(sent)
  submissions.failed(first)
  submissions.carry(third)
  expect([first, third].map((request) => submissions.readDraft(request))).toEqual(["", "Sent"])
})

test("it says once when there are words that are only here, and once when there are none", () => {
  const heard: boolean[] = []
  const submissions = new CommentSubmissions((unsent) => heard.push(unsent))
  const request = on("a")
  submissions.writeDraft(request, " ")
  expect(heard).toEqual([])
  submissions.writeDraft(request, "Half")
  submissions.writeDraft(request, "Half a")
  submissions.writeDraft("thread", "A reply")
  expect(heard).toEqual([true])
  const sent = submissions.begin(request, "Half a")
  expect(submissions.release(request, sent)).toBe(true)
  expect(heard).toEqual([true])
  submissions.writeDraft("thread", "")
  expect(heard).toEqual([true, false])
})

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

test("moving the newer draft to another passage keeps the selection when an earlier save finishes", () => {
  const heard: boolean[] = []
  const submissions = new CommentSubmissions(value => heard.push(value))
  const [first, next] = [on("a"), on("a")]
  submissions.writeDraft(first, "Original")
  const sent = submissions.begin(first, "Original")
  submissions.writeDraft(first, "Newer words")
  submissions.position(first).remember({
    value: "Newer words", selectionStart: 2, selectionEnd: 4, selectionDirection: "backward",
  } as HTMLTextAreaElement)
  submissions.carry(next)
  expect(submissions.release(first, sent)).toBe(false)
  expect(submissions.readDraft(next)).toBe("Newer words")
  expect(submissions.position(next).initial).toEqual([2, 4, "backward"])
  expect(submissions.position(first).initial).toBeUndefined()
  expect(heard).toEqual([true])
  submissions.release(next)
  expect(heard).toEqual([true, false])
})
