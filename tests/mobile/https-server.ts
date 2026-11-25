// Test-only loopback HTTPS entry for the built workbench. WebKit blocks the fixture's
// HTTP backend under HTTPS, so rewrite only that known fixture URL in JavaScript assets.
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseEnv } from "node:util"
import { APP_URL } from "../browser/urls.ts"

// Keep the server free of browser test framework dependencies.
const port = Number(new URL(APP_URL).port) + 3
const backend = parseEnv(readFileSync(new URL("../../.env.browser-test", import.meta.url), "utf8")).VITE_SUPABASE_URL
if (!backend) throw new Error("Set the loopback backend in .env.browser-test.")
const directory = mkdtempSync(join(tmpdir(), "elaborating-phone-tls-"))
const key = join(directory, "key.pem")
const cert = join(directory, "cert.pem")
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
  "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" })
const tls = { key: readFileSync(key), cert: readFileSync(cert) }
rmSync(directory, { recursive: true, force: true })

createServer(tls, async (request, response) => {
  const path = request.url ?? "/"
  if (path === "/health") { response.writeHead(200).end("ready"); return }
  if (request.method !== "GET" || !path.startsWith("/") || path.startsWith("//")) {
    response.writeHead(400).end()
    return
  }
  try {
    const target = new URL(path, APP_URL)
    if (target.origin !== new URL(APP_URL).origin) { response.writeHead(400).end(); return }
    const upstream = await fetch(target)
    const headers = new Headers(upstream.headers)
    // Node fetch decompresses the body, and rewriting JavaScript can change its length.
    for (const field of ["content-length", "content-encoding", "transfer-encoding", "connection"]) headers.delete(field)
    const body = target.pathname.endsWith(".js")
      ? (await upstream.text()).replaceAll(backend, backend.replace("http:", "https:"))
      : Buffer.from(await upstream.arrayBuffer())
    response.writeHead(upstream.status, Object.fromEntries(headers)).end(body)
  } catch { response.writeHead(502).end("Loopback preview unavailable") }
}).listen(port, "127.0.0.1")
