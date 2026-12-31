/**
 * D2 in the chat card: what `import('@terrastruct/d2')` loads in the card's
 * build (scripts/build-chat-card.ts), as d2Engine.ts is in the app's
 * (src/features/structured). The card's policy lets it make no requests and
 * run no code from strings, so the engine comes as two classic scripts from
 * elaborat.ing, the origin the view declares for scripts, which a worker of
 * the card's own (a blob: URL) imports: D2's files, with its wasm
 * brotli-compressed as base64, and the worker's code (engine.worker.ts),
 * which unpacks and compiles the wasm off the card's page. D2's wasm lays a
 * diagram out by running ELK's JavaScript from strings, so the host's policy
 * must allow blob: workers, WebAssembly and code from strings, as ChatGPT's
 * does; where it does not, the worker or the engine stops, and every compile
 * fails.
 *
 * The shared compiler serializes this card's compiles. A Web Lock queues
 * workers across cards that share a storage bucket. Isolated cards can
 * only bound their own workers, so there is no speculative or idle worker.
 */
import type { D2CompileRequest } from "@/features/structured/compiler.ts"
import { D2EngineClient } from "@/features/structured/d2EngineClient.ts"
import type { D2Diagram } from "@/features/structured/types.ts"

/** The engine's two scripts, which scripts/build-chat-card.ts sets. */
declare const CARD_D2_ENGINE: readonly string[]

/** Avoid starting a worker for every embed when the host blocks the scripts. */
const RETRY_MS = 10_000
/** A stalled worker must eventually release its memory and any held lock. */
const START_TIMEOUT_MS = 120_000
const COMPILE_TIMEOUT_MS = 30_000
export const START_TIMEOUT = "The diagram engine took too long to load in this card."
export const LAYOUT_TIMEOUT = "The diagram took too long to lay out in this card."
const ENGINE_LOCK = "elaborat.ing/chat-card/d2"
/** The worker's own script, which imports the engine's: one blob: URL, for each time the worker starts. */
let workerScript: string | undefined
const workerUrl = () =>
  (workerScript ??= URL.createObjectURL(
    new Blob([`importScripts(${CARD_D2_ENGINE.map((url) => JSON.stringify(url)).join(",")})`], { type: "text/javascript" }),
  ))

export class D2 {
  private unavailable: { until: number; error: Error } | null = null

  async compile(request: D2CompileRequest): Promise<{ diagram: D2Diagram }> {
    let acquired = false
    try {
      // An opaque frame has no storage bucket. A non-opaque host may also
      // deny storage, either at property access or on the request itself.
      if (self.origin !== "null" && navigator.locks) {
        return await navigator.locks.request(ENGINE_LOCK, () => {
          acquired = true
          return this.run(request)
        })
      }
    } catch (error) {
      if (acquired || !(error instanceof DOMException && error.name === "SecurityError")) throw error
    }
    return this.run(request)
  }

  private async run(request: D2CompileRequest): Promise<{ diagram: D2Diagram }> {
    if (this.unavailable && this.unavailable.until > Date.now()) throw this.unavailable.error
    const rememberFailure = (error: Error) => {
      this.unavailable = { until: Date.now() + RETRY_MS, error }
    }
    let worker: Worker
    try {
      worker = new Worker(workerUrl())
    } catch (error) {
      if (error instanceof Error) rememberFailure(error)
      throw error
    }
    worker.addEventListener("error", (event) => rememberFailure(new Error(event.message || "The diagram engine stopped.")))
    let timer: number | undefined
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error(START_TIMEOUT)), START_TIMEOUT_MS)
        worker.addEventListener("message", ({ data }) => {
          if (data?.type !== "d2-ready") return
          window.clearTimeout(timer)
          timer = window.setTimeout(() => reject(new Error(LAYOUT_TIMEOUT)), COMPILE_TIMEOUT_MS)
        }, { once: true })
      })
      return await Promise.race([new D2EngineClient(worker, {}).compile(request), deadline])
    } finally {
      window.clearTimeout(timer)
      worker.terminate()
    }
  }
}
