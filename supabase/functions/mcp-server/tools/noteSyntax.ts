import type { CallToolResult } from 'npm:@modelcontextprotocol/server@2.0.0'

import { mdx } from '../../_shared/passages.ts'

// Whether an MDX note will render, for the tools agents save notes with. A
// save is never refused for it: the source is kept as it was sent, and the
// app opens it as text with the same message.

/** The most characters of MDX one call checks. Parsing more takes too much of a function's CPU time. */
const MAX_CHECKED = 128 * 1024

/** Where an error is, as the app writes it, when the message does not already say. */
function place(error: { reason?: unknown; line?: unknown; column?: unknown }): string {
  return typeof error.line === "number" && typeof error.column === "number" && !/\(\d+:\d+/.test(String(error.reason)) ? ` (${error.line}:${error.column})` : ""
}

/** Why an .mdx note does not parse, in the app's words, or null. Nothing in it is evaluated. */
function noteSyntaxProblem(path: string, content: string): string | null {
  if (!/\.mdx$/i.test(path) || content.length > MAX_CHECKED) return null
  try {
    mdx.parse(content)
    return null
  } catch (cause) {
    const error = cause as { reason?: unknown; message?: unknown; line?: unknown; column?: unknown }
    return `Invalid MDX: ${error.reason ?? error.message ?? "it could not be read"}${place(error)}`
  }
}

/** The notes of one save that will not render, checking at most MAX_CHECKED characters in all. */
export function noteSyntaxProblems(files: readonly { path: string; content: string }[]): { path: string; message: string }[] {
  const problems: { path: string; message: string }[] = []
  let left = MAX_CHECKED
  for (const { path, content } of files) {
    if (!/\.mdx$/i.test(path) || content.length > left) continue
    left -= content.length
    const message = noteSyntaxProblem(path, content)
    if (message) problems.push({ path, message })
  }
  return problems
}

/** What to tell an agent whose save has such notes. */
function advice(problems: readonly { path: string; message: string }[]): string {
  return problems.map(({ path, message }) => `Saved, but ${path} will not render. ${message}`).join("\n") +
    "\nIn prose, write a literal < or { as \\< or \\{, or put it in a code span, and close every tag. Fix the note and save it again with its new version."
}

/** A tool's result, with a line at its end for each saved note that will not render. */
export function withSyntaxAdvice(result: CallToolResult, problems: readonly { path: string; message: string }[]): CallToolResult {
  if (result.isError || !problems.length) return result
  return { ...result, content: [...(result.content ?? []), { type: "text", text: advice(problems) }] }
}
