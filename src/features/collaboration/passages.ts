import { z } from "zod/mini"
import type { Kept } from "./kept"

const Passages = z.array(z.object({ from: z.number(), to: z.number(), base: z.string(), mine: z.string(), theirs: z.string(), before: z.string(), after: z.string() }))
const NONE: readonly Kept[] = []
/** `scope` is `WorkspaceStore.persistenceKey`: account and project. */
const START = "live-passages:"
const keyOf = (scope: string, fileId: string) => START + JSON.stringify([scope, fileId])
/** What was read last, and what this browser refused to keep: that stays for as long as the page is open. */
const known = new Map<string, { stored: string | null; passages: readonly Kept[] }>()
const listeners = new Set<() => void>()

// Switching back to the ordinary editor keeps the passages before removing
// the live journal. A reload between the two can replay the very same merge.
// Include the location and surrounding text: identical wording elsewhere is
// a separate decision. Also repair lists saved by an interrupted older visit.
export const passageKey = ({ from, to, base, mine, theirs, before, after }: Kept) => JSON.stringify([from, to, base, mine, theirs, before, after])

function distinct(passages: readonly Kept[]): readonly Kept[] {
  if (passages.length < 2) return passages
  const seen = new Set<string>()
  return passages.filter((passage) => {
    const key = passageKey(passage)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
/**
 * Passages of this person's that waited for a choice when live editing was
 * switched off. No live note keeps them any more, so this browser does until
 * the person has chosen. The same list as long as it says the same.
 */
export function passagesLeft(scope: string, fileId: string): readonly Kept[] {
  const key = keyOf(scope, fileId),
    now = stored(key),
    before = known.get(key)
  if (before?.stored === now) return before.passages
  let passages = NONE
  try {
    if (now !== null) passages = distinct(Passages.parse(JSON.parse(now)))
  } catch {
    // Nothing this app wrote.
  }
  known.set(key, { stored: now, passages })
  return passages
}
export function leavePassages(scope: string, fileId: string, waiting: readonly Kept[]): void {
  const key = keyOf(scope, fileId)
  const passages = distinct(waiting)
  try {
    if (passages.length) localStorage.setItem(key, JSON.stringify(passages))
    else localStorage.removeItem(key)
  } catch {
    // Then they are there until the page is closed.
  }
  known.set(key, { stored: stored(key), passages })
  for (const listener of [...listeners]) listener()
}
/** The notes of a project with such passages. */
export function notesWithPassages(scope: string): Map<string, readonly Kept[]> {
  const start = keyOf(scope, "").slice(0, -3)
  try {
    return new Map(
      Object.keys(localStorage).flatMap((key) => {
        if (!key.startsWith(start)) return []
        const fileId = (JSON.parse(key.slice(START.length)) as [string, string])[1]
        return [[fileId, passagesLeft(scope, fileId)] as const]
      }),
    )
  } catch {
    return new Map()
  }
}
/** Also when another tab of this browser chose. */
export function onPassages(listener: () => void): () => void {
  const elsewhere = ({ key }: StorageEvent) => {
    if (key === null || key.startsWith(START)) listener()
  }
  listeners.add(listener)
  window.addEventListener("storage", elsewhere)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", elsewhere)
  }
}
