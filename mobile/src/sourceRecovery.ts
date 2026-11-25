import { openDatabaseSync } from "expo-sqlite"
import * as z from "zod/mini"
import { SOURCE_TEXT_LIMIT } from "../../shared/sourceContract"
import { createSourceJournal } from "./sourceJournal"
import type { SourceRecovery } from "./sourceSession"

const source = z.string().check(z.maxLength(SOURCE_TEXT_LIMIT))
const legacy = z.object({ base: source, submitted: z.nullable(source), text: source })
const prefix = "source-recovery-v1:"
let journal: ReturnType<typeof createSourceJournal> | undefined

function storage() {
  if (journal) return journal
  // Earlier preview builds used this database's Expo key/value table. Import an
  // outstanding receipt atomically before removing the original, including on an in-place update.
  const db = openDatabaseSync("ExpoSQLiteStorage")
  const next = createSourceJournal(db)
  if (db.getFirstSync("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'storage'")) {
    db.withTransactionSync(() => {
      for (const row of db.getAllSync<{key: string; value: string}>(
        "SELECT key, value FROM storage WHERE substr(key, 1, ?) = ?", prefix.length, prefix)) {
        const id = row.key.slice(prefix.length)
        if (!db.getFirstSync("SELECT 1 FROM source_drafts WHERE key = ?", id))
          next.write(id, legacy.parse(JSON.parse(row.value)))
        db.runSync("DELETE FROM storage WHERE key = ?", row.key)
      }
    })
  }
  journal = next
  return journal
}

export const sourceRecovery: SourceRecovery = {
  read: key => storage().read(key),
  write: (key, draft) => storage().write(key, draft),
  remove: key => storage().remove(key),
  release(key) {
    // A clean checkpoint can also be reclaimed at next launch.
    try { journal?.release?.(key) } catch { /* Pending edits remain on disk. */ }
  },
}

export function forgetSourceAccount(origin: string, partition: string) {
  storage().forget(origin, partition)
}
