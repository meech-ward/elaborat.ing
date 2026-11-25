import { once } from "node:events"
import { createServer } from "node:https"
import { buffer } from "node:stream/consumers"
import type { Page } from "../browser/fixtures.ts"
import type { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { CORS, receiveTestImage } from "../browser/fake-supabase.ts"
import { phoneBackend } from "./httpsWorkbench.ts"
import { loopbackTLS } from "./loopbackTLS.ts"

/** WebKit transmits Blob bodies, but its request inspector omits those bytes.
 * Receive the actual upload instead of reading it through Playwright's route. */
export async function serveImageUploads(page: Page, projects: FakeProjectServer) {
  const server = createServer(loopbackTLS(), async (request, response) => {
    const url = new URL(request.url ?? "/", phoneBackend)
    if (url.pathname !== "/functions/v1/images") { response.writeHead(404).end(); return }
    if (request.method === "OPTIONS") { response.writeHead(204, CORS).end(); return }
    if (request.method !== "POST") { response.writeHead(405).end(); return }
    try {
      const bytes = new Uint8Array(await buffer(request))
      const result = await receiveTestImage(projects, url, bytes, request.headers["content-type"])
      response.writeHead(200, { ...CORS, "content-type": "application/json" }).end(JSON.stringify(result))
    } catch (error) {
      response.writeHead(400, CORS).end(error instanceof Error ? error.message : String(error))
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing loopback port")
  await page.route(phoneBackend + "/functions/v1/images?**", route => {
    const url = new URL(route.request().url())
    url.port = String(address.port)
    return route.continue({ url: url.href })
  })
  return server
}
