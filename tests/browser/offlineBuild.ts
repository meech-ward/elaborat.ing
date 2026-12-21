import { readFile, stat } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"
import type { Page } from "@playwright/test"

/** Wait until the app's first version has cached the build and controls the page. */
export async function offlineReady(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }))
    }
  })
}

/**
 * Serves a build the way the host does: its files, and index.html for any
 * other navigation. Changing `site.root` deploys another build.
 */
export async function serveBuild(root: string) {
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
  }
  const site = { root }
  const server = createServer((request, response) => {
    void (async () => {
      const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname)
      let file = path.join(site.root, pathname)
      const found = file.startsWith(site.root + path.sep) && (await stat(file).catch(() => null))?.isFile()
      if (!found) {
        if (request.headers["sec-fetch-mode"] !== "navigate") {
          response.writeHead(404).end()
          return
        }
        file = path.join(site.root, "index.html")
      }
      response.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" })
      response.end(await readFile(file))
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  return { site, url: `http://127.0.0.1:${port}/`, close: () => new Promise((resolve) => server.close(resolve)) }
}
