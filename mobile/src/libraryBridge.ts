import * as z from "zod/mini"
import { LIBRARY_PAGE_SIZE, type LibraryCommand, type LibraryPage, type LibraryResult } from "../../shared/libraryContract"
import { classifyLink } from "./links"

const page: z.ZodMiniType<LibraryPage> = z.object({
  scope: z.uuid(), kind: z.enum(["account", "guest"]), loaded: z.boolean(), offline: z.boolean(),
  identity: z.optional(z.uuid()),
  invitations: z.int().check(z.nonnegative()), deleted: z.int().check(z.nonnegative()),
  query: z.string().check(z.maxLength(200)), offset: z.int().check(z.nonnegative()), total: z.int().check(z.nonnegative()),
  error: z.nullable(z.string()),
  category: z.optional(z.nullable(z.uuid())),
  categories: z.optional(z.array(z.object({ id: z.uuid(), name: z.string() }))),
  rows: z.array(z.object({
    id: z.uuid(), title: z.string(), role: z.nullable(z.enum(["owner", "editor", "commenter", "viewer"])),
    archived: z.boolean(), status: z.string(), available: z.boolean(),
    categories: z.optional(z.array(z.string())),
  })).check(z.maxLength(LIBRARY_PAGE_SIZE)),
})
const result: z.ZodMiniType<LibraryResult> = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), error: z.string() }),
])
const report = z.discriminatedUnion("type", [
  z.object({ type: z.literal("library-state"), capability: z.string(), page: z.nullable(page) }),
  z.object({ type: z.literal("library-result"), capability: z.string(), id: z.uuid(), scope: z.uuid(), result }),
])

export function readLibraryReport(origin: string, capability: string, url: string, raw: string) {
  if (raw.length > 256 * 1024 || classifyLink(url, origin) !== "workbench") return null
  try {
    const data = report.safeParse(JSON.parse(raw))
    if (!data.success || data.data.capability !== capability) return null
    return data.data
  } catch { return null }
}

function mainFrame(origin: string, capability: string, body: string) {
  return `(() => {
    if (window !== top || location.protocol !== "https:" || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    const emit = (message) => window.ReactNativeWebView.postMessage(JSON.stringify({ ...message, capability: ${JSON.stringify(capability)} }));
    ${body}
  })(); true;`
}
export function libraryInstallScript(origin: string, capability: string) {
  return mainFrame(origin, capability, `
    window.addEventListener("elaborating:library-state:v1", event => emit({ type: "library-state", page: event.detail }));
    window.dispatchEvent(new Event("elaborating:library-probe:v1"));`)
}
export function libraryCommandScript(origin: string, capability: string, command: LibraryCommand) {
  return mainFrame(origin, capability, `
    const command = ${JSON.stringify(command)};
    const reply = result => emit({ type: "library-result", scope: command.scope, id: command.id, result });
    window.dispatchEvent(new CustomEvent("elaborating:library-command:v1", { detail: { command, reply } }));`)
}
