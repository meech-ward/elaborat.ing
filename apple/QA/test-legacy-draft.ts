// Simulator only. Use the old journal writer and a real local project without
// adding test hooks or a fixed guest identity to the application.
import { Database } from "bun:sqlite"
import { strict as assert } from "node:assert"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { createSourceJournal } from "../../mobile/src/sourceJournal"
import { LOCAL_PARTITION, LOCAL_PROJECT_ID } from "../../src/features/project-storage/localProject"
import { WELCOME_FILES } from "../../src/features/projects/welcomeNote"

const bundle = "ing.elaborat.mobile.SwiftQA"
const origin = "http://localhost:48475"
const apple = dirname(import.meta.dir)
const derived = process.env.GUEST_DERIVED_DATA
assert(derived && isAbsolute(derived), "Build QA/build-guest.sh --simulator with GUEST_DERIVED_DATA first.")
const guest = join(derived, "Build/Products/Debug-iphonesimulator/Elaborating.app")
const info = (key: string) => execFileSync("plutil", ["-extract", key, "raw", join(guest, "Info.plist")], { encoding: "utf8" }).trim()
assert.equal(info("CFBundleIdentifier"), bundle)
assert.equal(info("WorkspaceHost"), "localhost")
assert.equal(info("WorkspacePort"), "48475")
const run = mkdtempSync(join(derived, "legacy."))
console.log("Legacy recovery results in", run)

function simctl(...args: string[]) {
  return execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8" }).trim()
}

// The guest assigns a random localId at creation. Read only the pristine
// welcome record after termination. Fail closed if WebKit changes its format.
function guestFileID(container: string, base: string) {
  const ids: string[] = []
  for (const path of new Bun.Glob("**/IndexedDB.sqlite3").scanSync({ cwd: join(container, "Library/WebKit"), absolute: true })) {
    const db = new Database(path, { readonly: true })
    try {
      const rows = db.query<{ value: Uint8Array }, []>(
        "SELECT value FROM Records JOIN ObjectStoreInfo ON Records.objectStoreID = ObjectStoreInfo.id WHERE ObjectStoreInfo.name = 'files'"
      ).all()
      for (const { value } of rows) {
        const record = Buffer.from(value).toString("utf8")
        if (!record.includes(base) || !record.includes("welcome.mdx") || !record.includes(LOCAL_PROJECT_ID)) continue
        const match = /localId.{5}([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})/s.exec(record)
        assert(match, "Unexpected WebKit guest file identifier")
        ids.push(match[1])
      }
    } finally { db.close() }
  }
  assert.equal(ids.length, 1, "Expected one pristine guest welcome note")
  return ids[0]
}

function seed(container: string) {
  const base = WELCOME_FILES.find(file => file.path === "welcome.mdx")?.content
  assert(base)
  const workspace = JSON.stringify([LOCAL_PARTITION, LOCAL_PROJECT_ID])
  const key = JSON.stringify([origin, JSON.stringify([workspace, guestFileID(container, base)])])
  const submitted = base.replace("Welcome to elaborat.ing", "Earlier submission")
  const text = submitted.replace("Earlier submission", "Last local edit")
  assert.notEqual(submitted, text)
  const path = join(container, "Documents/SQLite/ExpoSQLiteStorage")
  assert(!existsSync(path))
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path)
  try {
    const journal = createSourceJournal({
      execSync: sql => db.exec(sql),
      runSync: (sql, ...args) => db.query(sql).run(...args),
      getFirstSync: <T>(sql: string, ...args: string[]) => db.query<T, string[]>(sql).get(...args),
    })
    journal.write(key, { base, submitted, text })
    assert.deepEqual(journal.read(key), { base, submitted, text })
  } finally { db.close() }
  return path
}

const testBuild = join(derived, "LegacyTests")
const runtime = process.env.RECOVERY_RUNTIME
const device = process.env.RECOVERY_DEVICE ?? "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro-Max"
const sim = simctl("create", "elaborat.ing legacy draft", device, ...(runtime ? [runtime] : []))
console.log("Disposable simulator:", sim)
function journey(test: string) {
  const result = join(run, test + ".xcresult")
  execFileSync("xcodebuild", [
    "-project", "UITests/Journeys.xcodeproj", "-scheme", "Journeys", "-destination", "platform=iOS Simulator,id=" + sim,
    "-derivedDataPath", testBuild, "-parallel-testing-enabled", "NO", "-jobs", "2",
    "-resultBundlePath", result, "SWIFT_ACTIVE_COMPILATION_CONDITIONS=DEBUG GUEST_FIXTURE LEGACY_RECOVERY",
    "test", "-only-testing:Journeys/Journeys/" + test,
  ], { cwd: apple, stdio: "inherit" })
  const summary = execFileSync("xcrun", ["xcresulttool", "get", "test-results", "summary", "--path", result], { encoding: "utf8" })
  assert.equal(JSON.parse(summary).passedTests, 1, "The selected journey must run and pass")
}
try {
  simctl("bootstatus", sim, "-b")
  simctl("install", sim, guest)
  journey("testPrepareLegacyGuest")
  const path = seed(simctl("get_app_container", sim, bundle, "data"))
  journey("testInterruptedLegacyDraft")
  const db = new Database(path, { readonly: true })
  try {
    assert.equal(db.query("SELECT 1 FROM source_drafts LIMIT 1").get(), null, "Unexpected pending receipt after recovery")
  } finally { db.close() }
} finally {
  try { simctl("shutdown", sim) } finally { simctl("delete", sim) }
}
