import * as z from "zod/mini"
import { PROJECT_PAGE_SIZE } from "../../shared/projectBrowser"
import { classifyLink } from "./links"

const scopeSchema = z.object({ key: z.uuid(), projectId: z.uuid(), route: z.string().check(z.maxLength(8192)), title: z.optional(z.string().check(z.maxLength(1000))), version: z.optional(z.uuid()), canCreate: z.optional(z.boolean()) })
const fileSchema = z.object({
  path: z.string().check(z.minLength(1), z.maxLength(1024)),
  kind: z.enum(["note", "diagram", "drawing", "image", "text"]),
})
export const projectPageSchema = z.object({
  rows: z.array(z.object({
    path: z.string().check(z.minLength(1), z.maxLength(1024)),
    kind: z.enum(["folder", "note", "diagram", "drawing", "image", "text"]),
  })).check(z.maxLength(PROJECT_PAGE_SIZE)),
  total: z.int().check(z.nonnegative()),
})
const report = z.discriminatedUnion("type", [
  z.object({ type: z.literal("project-status"), capability: z.string(), status: z.object({ projectId: z.uuid(), title: z.string().check(z.maxLength(1000)), loading: z.boolean(), error: z.nullable(z.string().check(z.maxLength(2000))) }) }),
  z.object({ type: z.literal("file-status"), capability: z.string(), scope: z.nullable(scopeSchema),
    listing: z.optional(z.object({ folder: z.string().check(z.maxLength(1024)), query: z.string().check(z.maxLength(200)), page: projectPageSchema })) }),
  z.object({ type: z.literal("file-missing"), capability: z.string(), key: z.uuid() }),
  z.object({ type: z.literal("file-page"), capability: z.string(), key: z.uuid(), id: z.uuid(), page: z.nullable(z.object({
    rows: z.array(fileSchema).check(z.maxLength(32)), total: z.int().check(z.nonnegative()),
  })) }),
])
export type FileScope = z.infer<typeof scopeSchema>
export type FileRow = z.infer<typeof fileSchema>

export function readFileReport(origin: string, capability: string, url: string, raw: string) {
  if (raw.length > 160_000 || classifyLink(url, origin) !== "workbench") return null
  try {
    const parsed = report.safeParse(JSON.parse(raw))
    if (!parsed.success || parsed.data.capability !== capability) return null
    const data = parsed.data
    if (data.type === "file-status" && data.scope) {
      const prefix = "/projects/" + data.scope.projectId
      if (data.scope.route !== prefix && !data.scope.route.startsWith(prefix + "/")) return null
    }
    return data
  } catch { return null }
}

export function fileEnvelope(origin: string, capability: string, body: string) {
  return `(() => {
    if (window !== top || location.protocol !== "https:" || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    const emit = (message) => window.ReactNativeWebView.postMessage(JSON.stringify({ ...message, capability: ${JSON.stringify(capability)} }));
    const request = (detail) => {
      let answer = null;
      window.dispatchEvent(new CustomEvent("elaborating:file-request:v1", { detail: { ...detail, reply: (value) => { answer = value; } } }));
      return answer;
    };
    ${body}
  })(); true;`
}

// Request the first page with the new scope while the workbench is attached.
// This avoids a second round trip during UIKit's transition to the file list.
export function fileStatusScript(origin: string, capability: string, projectBrowser = false) {
  return fileEnvelope(origin, capability, `
    let scope = null;
    let position = null;
    if (${JSON.stringify(projectBrowser)}) {
      window.addEventListener("elaborating:file-request:v1", event => {
        const input = event.detail;
        if (scope && input?.action === "browse" && input.key === scope.key) {
          position = { projectId: scope.projectId, folder: input.folder, query: input.query };
        }
      });
    }
    const probe = () => {
      scope = request({ action: "probe" });
      let listing;
      if (${JSON.stringify(projectBrowser)} && scope?.version) {
        const { folder, query } = position?.projectId === scope.projectId ? position : { folder: "", query: "" };
        const page = request({ action: "browse", key: scope.key, folder, query, offset: 0 });
        if (page) listing = { folder, query, page };
      }
      emit({ type: "file-status", scope, listing });
    };
    window.addEventListener("elaborating:file-availability:v1", probe);
    window.addEventListener("elaborating:project-status:v1", event => emit({type:"project-status",status:event.detail}));
    window.dispatchEvent(new Event("elaborating:project-status-probe:v1"));
    probe();`)
}

export function fileQueryScript(origin: string, capability: string, key: string, id: string, query: string, offset: number) {
  const detail = JSON.stringify({ action: "search", key, query, offset })
  return fileEnvelope(origin, capability, `emit({ type: "file-page", key: ${JSON.stringify(key)}, id: ${JSON.stringify(id)}, page: request(${detail}) });`)
}

export function chooseFileScript(origin: string, capability: string, key: string, path: string) {
  const detail = JSON.stringify({ key, path, action: "open" })
  return fileEnvelope(origin, capability, `if (request(${detail}) !== true) emit({ type: "file-missing", key: ${JSON.stringify(key)} });`)
}
