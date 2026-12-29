import * as z from "zod/mini"
import { SOURCE_COMPLETION_LIMIT, SOURCE_TEXT_LIMIT, type SourceCommand, type SourceMeta, type SourceResult, type SourceSelection } from "../../shared/sourceContract"
import { classifyLink } from "./links"

const integer = z.int().check(z.nonnegative())
const metadata = z.object({
  scope: z.uuid(), recoveryKey: z.string().check(z.minLength(1), z.maxLength(16_384)),
  path: z.string().check(z.minLength(1), z.maxLength(8192)), revision: integer, editable: z.boolean(), dirty: z.boolean(),
  inline: z.optional(z.boolean()),
}) satisfies z.ZodMiniType<SourceMeta>

const selection = z.object({ start: integer, end: integer }) satisfies z.ZodMiniType<SourceSelection>
const suggestion = z.object({ label: z.string(), detail: z.string(), from: integer, to: integer, insertText: z.string(), snippet: z.boolean() })
const result = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), revision: integer, dirty: z.boolean(), text: z.optional(z.string().check(z.maxLength(SOURCE_TEXT_LIMIT))),
    selection: z.optional(selection), completions: z.optional(z.array(suggestion).check(z.maxLength(SOURCE_COMPLETION_LIMIT))) }),
  z.object({ ok: z.literal(false), code: z.enum(["stale", "blocked", "failed"]), error: z.string() }),
]) satisfies z.ZodMiniType<SourceResult>
const report = z.discriminatedUnion("type", [
  z.object({ type: z.literal("source-state"), capability: z.string(), state: z.nullable(metadata) }),
  z.object({ type: z.literal("source-result"), capability: z.string(), id: z.uuid(), scope: z.uuid(), result }),
])

export function readSourceReport(origin: string, capability: string, url: string, raw: string) {
  // A JSON escape can occupy six characters per source code unit.
  if (raw.length > SOURCE_TEXT_LIMIT * 6 + 32_768 || classifyLink(url, origin) !== "workbench") return null
  try {
    const parsed = report.safeParse(JSON.parse(raw))
    return parsed.success && parsed.data.capability === capability ? parsed.data : null
  } catch { return null }
}

function mainFrame(origin: string, capability: string, body: string) {
  return `(() => {
    if (window !== top || location.protocol !== "https:" || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    const emit = report => window.ReactNativeWebView.postMessage(JSON.stringify({ ...report, capability: ${JSON.stringify(capability)} }));
    ${body}
  })(); true;`
}

export function sourceInstallScript(origin: string, capability: string) {
  return mainFrame(origin, capability, `
    window.addEventListener("elaborating:source-state:v1", event => emit({type:"source-state", state:event.detail}));
    window.dispatchEvent(new Event("elaborating:source-probe:v1"));`)
}

export function sourceCommandScript(origin: string, capability: string, command: SourceCommand) {
  return mainFrame(origin, capability, `
    const command = ${JSON.stringify(command)};
    const reply = result => emit({type:"source-result", id:command.id, scope:command.scope, result});
    window.dispatchEvent(new CustomEvent("elaborating:source-command:v1", {detail:{command, reply}}));`)
}
