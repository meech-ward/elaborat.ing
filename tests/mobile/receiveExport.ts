import type { Page } from "../browser/fixtures.ts"
import { downloadInstallScript, exportChunkEvent } from "../../mobile/src/downloadBridge.ts"
import { phoneOrigin } from "./httpsWorkbench.ts"

/** Emulate the native file receiver. The complete download/Blob/chunk path on the
 * web side uses the scripts and click handlers embedded in the phone app. */
export async function receiveExport(page: Page) {
  const capability = crypto.randomUUID()
  const done = Promise.withResolvers<{ bytes: Buffer; name: string }>()
  const chunks: Buffer[] = []
  let name = "", size = 0, offset = 0, id = ""
  await page.exposeFunction("receiveExportPart", async (raw: string) => {
    const part = JSON.parse(raw)
    if (part.capability !== capability) return
    const respond = (offset: number | null) => page.evaluate(({ id, offset, event }) => {
      window.dispatchEvent(new CustomEvent(event, { detail: { id, offset } }))
    }, { id, offset, event: exportChunkEvent })
    if (part.type === "begin") {
      name = part.name; size = part.size; id = part.id
      await respond(0)
    } else if (part.type === "chunk" && part.id === id) {
      if (part.offset !== offset) return done.reject(new Error("Unexpected export offset"))
      const bytes = Buffer.from(part.data, "base64")
      chunks.push(bytes)
      offset += bytes.length
      await respond(offset)
    } else if (part.type === "share" && part.id === id) {
      if (offset !== size) return done.reject(new Error("Incomplete document"))
      await respond(null)
      done.resolve({ bytes: Buffer.concat(chunks), name })
    } else done.reject(new Error("Export interrupted"))
  })
  // Playwright does not guarantee ordering between multiple init scripts.
  await page.addInitScript(`if (window === window.top) {
    window.ReactNativeWebView = { postMessage: window.receiveExportPart };
    ${downloadInstallScript(phoneOrigin, capability)}
  }`)
  return { done: done.promise }
}
