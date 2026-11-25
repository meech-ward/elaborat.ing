import * as z from "zod/mini"
import { SOURCE_TEXT_LIMIT } from "../../shared/sourceContract"
import { sourceReplacement } from "./sourceInput"
import type { RecoveryDraft, SourceRecovery } from "./sourceSession"

const size = z.int().check(z.minimum(0), z.maximum(SOURCE_TEXT_LIMIT))
const source = z.string().check(z.maxLength(SOURCE_TEXT_LIMIT))
const change = z.nullable(z.tuple([size, size, source]))
const receipt = z.object({ base: change, text: change, submitted: z.union([change, z.literal("text"), z.literal("base")]) })
type Change = z.infer<typeof change>

interface JournalDatabase {
  execSync(sql: string): void
  runSync(sql: string, ...parameters: string[]): unknown
  getFirstSync<T>(sql: string, ...parameters: string[]): T | null
}

function difference(checkpoint: string, text: string): Change {
  if (text === checkpoint) return null
  const { from, to, insert } = sourceReplacement(checkpoint, text)
  return [from, to, insert]
}

function restore(checkpoint: string, delta: Change): string {
  if (!delta) return checkpoint
  const [from, to, insert] = delta
  if (from > to || to > checkpoint.length || checkpoint.length - (to - from) + insert.length > SOURCE_TEXT_LIMIT)
    throw new Error("Invalid source recovery range")
  return checkpoint.slice(0, from) + insert + checkpoint.slice(to)
}

function encode(checkpoint: string, draft: RecoveryDraft) {
  const { base, text, submitted } = draft
  // null means nothing was sent. An actual submitted checkpoint has an explicit replacement.
  return JSON.stringify({
    base: difference(checkpoint, base), text: difference(checkpoint, text),
    submitted: submitted === null ? null : submitted === text ? "text" : submitted === base ? "base" :
      (difference(checkpoint, submitted) ?? [0, 0, ""]),
  })
}

function accountKey(key: string) {
  // The bridge identifies the web origin, workspace ([account partition, project]), and stable local file.
  const [origin, file] = z.tuple([z.string(), z.string()]).parse(JSON.parse(key))
  const [workspace] = z.tuple([z.string(), z.string()]).parse(JSON.parse(file))
  const [partition] = z.tuple([z.string(), z.string()]).parse(JSON.parse(workspace))
  return JSON.stringify([origin, partition])
}

/** The checkpoint and receipt change atomically. Normal keystrokes only update the small receipt. */
export function createSourceJournal(db: JournalDatabase): SourceRecovery & { forget(origin: string, partition: string): void } {
  db.execSync(`PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS source_drafts (
      key TEXT PRIMARY KEY, account TEXT NOT NULL, checkpoint TEXT NOT NULL, receipt TEXT
    );
    DELETE FROM source_drafts WHERE receipt IS NULL;`)
  let active: { key: string; checkpoint: string } | null = null

  return {
    read(key) {
      const row = db.getFirstSync<{ checkpoint: string; receipt: string | null }>(
        "SELECT checkpoint, receipt FROM source_drafts WHERE key = ?", key)
      if (!row) return null
      const checkpoint = source.parse(JSON.parse(row.checkpoint))
      active = { key, checkpoint }
      if (row.receipt === null) return null
      const parts = receipt.parse(JSON.parse(row.receipt))
      const base = restore(checkpoint, parts.base)
      const text = restore(checkpoint, parts.text)
      return { base, text, submitted: parts.submitted === null ? null : parts.submitted === "text" ? text :
        parts.submitted === "base" ? base : restore(checkpoint, parts.submitted) }
    },
    write(key, draft) {
      const checkpoint = active?.key === key ? active.checkpoint : draft.base
      const serialized = encode(checkpoint, draft)
      if (active?.key === key && (checkpoint === draft.base || serialized.length <= Math.max(4096, draft.base.length / 2))) {
        db.runSync("UPDATE source_drafts SET receipt = ? WHERE key = ?", serialized, key)
        return
      }
      // Distant edits can make a single replacement large. Rebase it in the same commit.
      db.runSync("INSERT OR REPLACE INTO source_drafts (key, account, checkpoint, receipt) VALUES (?, ?, ?, ?)",
        key, accountKey(key), JSON.stringify(draft.base), checkpoint === draft.base ? serialized : encode(draft.base, draft))
      active = { key, checkpoint: draft.base }
    },
    remove(key) {
      if (active?.key === key) db.runSync("UPDATE source_drafts SET receipt = NULL WHERE key = ? AND receipt IS NOT NULL", key)
      else db.runSync("DELETE FROM source_drafts WHERE key = ?", key)
    },
    release(key) {
      if (active?.key !== key) return
      active = null
      db.runSync("DELETE FROM source_drafts WHERE key = ? AND receipt IS NULL", key)
    },
    forget(origin, partition) {
      const account = JSON.stringify([origin, partition])
      db.runSync("DELETE FROM source_drafts WHERE account = ?", account)
      if (active && accountKey(active.key) === account) active = null
    },
  }
}
