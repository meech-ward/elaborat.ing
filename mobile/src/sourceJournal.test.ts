import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSourceJournal } from "./sourceJournal"
import { forgottenPartition } from "./lifecycle"

const origin = "https://elaborat.ing"
const first = JSON.stringify(["https://backend.example", crypto.randomUUID()])
const second = JSON.stringify(["https://backend.example", crypto.randomUUID()])
const key = (partition: string, id: string) =>
  JSON.stringify([origin, JSON.stringify([JSON.stringify([partition, "project-id"]), id])])

function journal(db: Database) {
  return createSourceJournal({
    execSync: sql => db.exec(sql),
    runSync: (sql, ...args) => db.query(sql).run(...args),
    getFirstSync: <T,>(sql: string, ...args: string[]) => db.query(sql).get(...args) as T | null,
  })
}

test("an interrupted SQLite write receipt recovers on reopen with compact UTF-16 edits and cleans up after acknowledgment", () => {
  const dir = mkdtempSync(join(tmpdir(), "elaborating-draft-"))
  const path = join(dir, "journal.sqlite")
  let db = new Database(path)
  try {
    let store = journal(db)
    const id = key(first, "same file after rename")
    const base = "𐅒".repeat(65_000) + " café\0"
    const submitted = base + "🌊"
    const text = submitted + "🌙"
    store.write(id, { base, submitted, text })
    expect(db.query("SELECT length(receipt) AS n FROM source_drafts").get()).toMatchObject({n: expect.any(Number)})
    expect((db.query("SELECT length(receipt) AS n FROM source_drafts").get() as {n:number}).n).toBeLessThan(150)
    db.close()
    db = new Database(path)
    store = journal(db)
    expect(store.read(id)).toEqual({base, submitted, text})
    const moved = "new " + text
    store.write(id, {base:submitted, submitted:base, text:moved})
    expect(store.read(id)).toEqual({base:submitted, submitted:base, text:moved})
    store.write(id, {base:moved, text:moved+"!", submitted:moved})
    expect(store.read(id)).toEqual({base:moved, submitted:moved, text:moved+"!"})
    store.remove(id)
    expect(store.read(id)).toBeNull()
    store.release?.(id)
    expect(db.query("SELECT key FROM source_drafts").get()).toBeNull()
  } finally { db.close(); rmSync(dir, {recursive:true, force:true}) }
})

test("forgetting an account drops all of its drafts only in that origin, and the bridge cannot delete guest drafts", () => {
  const db = new Database(":memory:")
  try {
    const store = journal(db)
    const ids = [key(first,"a"), key(first,"b"), key(second,"a"), key("local","a"), key(first,"a").replace(origin, "https://staging.example")]
    for (const id of ids) store.write(id, {base:"start",text:"draft",submitted:null})
    store.forget(origin, first)
    expect(ids.map(id => store.read(id)?.text ?? null)).toEqual([null,null,"draft","draft","draft"])
    const report = { type: "forget-account", capability: "cap", partition: first }
    expect(forgottenPartition(report, "cap")).toBe(first)
    expect(forgottenPartition(report, "wrong")).toBeNull()
    expect(forgottenPartition({...report, partition:"local"}, "cap")).toBeNull()
  } finally { db.close() }
})

test("out-of-bounds recovery records fail closed and preserve the receipt", () => {
  const db = new Database(":memory:")
  try {
    const store = journal(db)
    const id = key(first,"a")
    store.write(id, {base:"hello",text:"hello!",submitted:null})
    db.query("UPDATE source_drafts SET receipt = ?").run(JSON.stringify({base:null, submitted:null, text:[6,8,"bad"]}))
    expect(() => store.read(id)).toThrow("range")
    expect(db.query("SELECT receipt FROM source_drafts").get()).toBeTruthy()
  } finally { db.close() }
})
