import * as z from "zod/mini"
import { classifyLink } from "./links"

const scopeSchema = z.object({ key: z.uuid(), projectId: z.uuid(), route: z.string().check(z.maxLength(8192)) })
const fileSchema = z.object({
  path: z.string().check(z.minLength(1), z.maxLength(1024)),
  kind: z.enum(["note", "diagram", "drawing", "image", "text"]),
})
const report = z.discriminatedUnion("type", [
  z.object({ type: z.literal("file-status"), capability: z.string(), scope: z.nullable(scopeSchema) }),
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

function envelope(origin: string, capability: string, body: string) {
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

export function fileStatusScript(origin: string, capability: string) {
  return envelope(origin, capability, `
    const probe = () => emit({ type: "file-status", scope: request({ action: "probe" }) });
    window.addEventListener("elaborating:file-availability:v1", probe);
    probe();`)
}

export function fileQueryScript(origin: string, capability: string, key: string, id: string, query: string, offset: number) {
  const detail = JSON.stringify({ action: "search", key, query, offset })
  return envelope(origin, capability, `emit({ type: "file-page", key: ${JSON.stringify(key)}, id: ${JSON.stringify(id)}, page: request(${detail}) });`)
}

export function chooseFileScript(origin: string, capability: string, key: string, path: string) {
  const detail = JSON.stringify({ key, path, action: "open" })
  return envelope(origin, capability, `if (request(${detail}) !== true) emit({ type: "file-missing", key: ${JSON.stringify(key)} });`)
}
