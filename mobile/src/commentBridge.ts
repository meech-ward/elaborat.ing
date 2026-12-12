import * as z from "zod/mini"
import { COMMENT_SHEET_LIMIT, type CommentCommand, type CommentResult, type CommentSheetState } from "../../shared/commentContract"
import { classifyLink } from "./links"

const sheet = z.object({
  scope: z.uuid(), mode: z.enum(["compose", "thread"]), fileName: z.string(),
  quote: z.string(), attached: z.boolean(), canReveal: z.boolean(),
  canWrite: z.boolean(), writeBlocked: z.nullable(z.string()),
  messages: z.array(z.object({ id: z.string(), author: z.string(), body: z.string() })),
  draftKey: z.optional(z.string().check(z.maxLength(4096))),
  draft: z.optional(z.string().check(z.maxLength(200_000))),
  moreMessages: z.optional(z.boolean()),
}) satisfies z.ZodMiniType<CommentSheetState>
const result = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), error: z.string() }),
]) satisfies z.ZodMiniType<CommentResult>
const report = z.discriminatedUnion("type", [
  z.object({ type: z.literal("comment-state"), capability: z.string(), state: z.nullable(sheet) }),
  z.object({ type: z.literal("comment-result"), capability: z.string(), scope: z.uuid(), id: z.uuid(), result }),
])

export function readCommentReport(origin: string, capability: string, url: string, raw: string) {
  if (raw.length > COMMENT_SHEET_LIMIT + 256 || classifyLink(url, origin) !== "workbench") return null
  try {
    const parsed = report.safeParse(JSON.parse(raw))
    return parsed.success && parsed.data.capability === capability ? parsed.data : null
  } catch { return null }
}

/** Each injection runs in the trusted top-level page. Project MDX runs in its own sandbox. */
function mainFrame(origin: string, capability: string, body: string) {
  return `(() => {
    if (window !== top || location.protocol !== "https:" || location.origin !== ${JSON.stringify(origin)} || !window.ReactNativeWebView) return;
    const emit = (report) => window.ReactNativeWebView.postMessage(JSON.stringify({ ...report, capability: ${JSON.stringify(capability)} }));
    ${body}
  })(); true;`
}

export function commentInstallScript(origin: string, capability: string) {
  return mainFrame(origin, capability, `
    window.addEventListener("elaborating:comment-supported:v1", event => event.detail.accept());
    window.addEventListener("elaborating:comment-state:v1", event => emit({ type: "comment-state", state: event.detail }));
    window.dispatchEvent(new Event("elaborating:comment-probe:v1"));`)
}

export function commentCommandScript(origin: string, capability: string, command: CommentCommand) {
  return mainFrame(origin, capability, `
    const command = ${JSON.stringify(command)};
    const reply = result => emit({ type: "comment-result", id: command.id, scope: command.scope, result });
    window.dispatchEvent(new CustomEvent("elaborating:comment-command:v1", { detail: { command, reply } }));`)
}
