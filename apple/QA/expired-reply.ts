// Run the real mobile adapter with an in-memory thread. The other editor
// resolves it just as the first retry leaves the Swift composer.
import { CommentsController } from "../../src/features/comments/controller"
import { CommentSubmissions } from "../../src/features/comments/commentSubmissions"
import { installMobileComments } from "../../src/features/comments/mobileComments"
import type { RemoteThread } from "../../src/features/comments/remote"

const projectId = "0f2062d7-f573-48e1-afbf-02e31f0178dd"
const file = { fileId: crypto.randomUUID(), path: "A.md", fileVersion: 1 }
const twoReplies = location.pathname.endsWith("c6-copy.html")
history.replaceState({}, "", "/projects/" + projectId + "/" + file.path)
const controller = new CommentsController()
controller.show({ path: file.path, file })
const thread: RemoteThread = {
  id: crypto.randomUUID(), file_id: file.fileId, file_version: 1, path: file.path,
  anchor: { kind: "document" }, file_deleted: false, created_at: "2026-12-30", resolved_at: null, resolved_by: null,
  comments: [{ id: crypto.randomUUID(), author: null, body: "First comment", via_agent: false,
    created_at: "2026-12-30", edited_at: null, deleted_at: null }],
}
const button = document.querySelector("button")!
let original: { id: string; body: string } | undefined
let expired = false
let attempts = 0, changed = false
const store = {
  projectId, threads: () => [thread],
  async add(): Promise<never> { throw new Error("Expected a reply") },
  async reply(_thread: string, id: string, body: string) {
    attempts++
    if (twoReplies && attempts === 3 && id !== original?.id) throw new Error("Second acknowledgement lost")
    if (attempts === 1) throw new Error("Acknowledgement lost")
    if (changed || attempts !== 2 || original?.id !== id || original.body !== body) throw new Error("Different submission")
    button.textContent = "Original reply confirmed"
    return thread.comments[0]!
  },
}
const account = { userId: crypto.randomUUID(), owner: false, viewer: false, editor: false, online: true,
  canWrite: true, writeBlocked: null, controller, store }
window.addEventListener("elaborating:comment-command:v1", event => {
  const {command} = (event as CustomEvent).detail
  if (command.action !== "send") return
  if (!original) original = command
  else if (!twoReplies && !expired) {
    expired = true
    thread.resolved_at = "2026-12-30"
    button.textContent = "Reopen thread"
    adapter.refresh()
  } else if (original.id !== command.id || original.body !== command.body) changed = true
}, {capture:true})
const adapter = installMobileComments(window, () => account, () => location.pathname, new CommentSubmissions(), () => {})
button.onclick = () => {
  thread.resolved_at = null
  controller.openThread(thread.id)
  adapter.refresh()
}
const scope = crypto.randomUUID()
const publish = () => dispatchEvent(new CustomEvent("elaborating:chrome-state:v1", {detail: {
  scope, path:file.path, title:file.path, surface:"document", dirty:false, saveEnabled:false, actions:[],
}}))
addEventListener("elaborating:chrome-probe:v1", publish)
addEventListener("elaborating:navigate:v1", event => {
  event.preventDefault()
  button.textContent = "Unexpected navigation"
})
publish()
