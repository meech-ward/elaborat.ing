// Feed real web adapter output into the Swift decoders, including nulls,
// optional metadata, and enough rows to require a second page.
import { installLibraryHome, type LibraryHome } from "../../src/features/projects/mobileLibrary"
import { answerMobileFiles } from "../../src/features/workbench/mobileFiles"
import { projectPage } from "../../src/features/workbench/projectBrowser"
import type { ProjectScope } from "../../shared/projectBrowser"

function library(home: LibraryHome) {
  const host = new EventTarget()
  let value: unknown
  host.addEventListener("elaborating:library-state:v1", event => { value = (event as CustomEvent).detail })
  installLibraryHome(host, () => home, () => true)
  return value
}

const entries = Array.from({ length: 25 }, (_, i) => ({
  title: `Field log ${i}`, id: crypto.randomUUID(), archived: false,
  role: "viewer" as const, status: "synced" as const, stopped: null,
}))
const account = library({
  kind: "account", online: true, state: { entries, offline: false, loaded: true, invitations: [], deleted: [], syncing: [] },
  categories: [{ id: crypto.randomUUID(), name: "Trips", project_ids: [entries[0].id] }],
  error: null, create: async () => {}, open: async () => {},
})
const guest = library({ kind: "guest", open: async () => {} })
const projectId = entries[0].id
const scope: ProjectScope = { projectId, key: crypto.randomUUID(), route: "/projects/" + projectId, canKeepDraft: true }
const visible = Array.from({ length: 65 }, (_, i) => `Note ${i}.mdx`)
const inventory = { visible, drafts: [], open: () => {}, keepDraft: async () => {} }
const catalog = answerMobileFiles({ action: "probe" }, scope, inventory)
const kept = await answerMobileFiles({ action: "keep-draft", key: scope.key, path: visible[0] }, scope, inventory)
const files = projectPage(visible, [], "", "", 0)
console.log(JSON.stringify({ guest, account, catalog, files, kept }))
