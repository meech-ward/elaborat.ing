// Simulator-only host. Both Release shells use this same Vite output.
import { resolve, sep } from "node:path"
const root = resolve(import.meta.dir, "../../dist")
const tls = process.env.SWIFT_LAB_TLS
if (!tls || !await Bun.file(resolve(root, "index.html")).exists()) throw new Error("Build dist and set SWIFT_LAB_TLS.")
Bun.serve({
  hostname: "127.0.0.1", port: 8475,
  tls: { cert: Bun.file(resolve(tls, "cert.pem")), key: Bun.file(resolve(tls, "key.pem")) },
  async fetch(request) {
    const url = new URL(request.url)
    if (url.host !== "localhost:8475" || request.method !== "GET") return new Response(null, {status: 403})
    const path = url.pathname === "/" || url.pathname.startsWith("/projects/") ? "index.html" : decodeURIComponent(url.pathname.slice(1))
    const absolute = resolve(root, path)
    if (!absolute.startsWith(root + sep)) return new Response(null, { status: 404 })
    const file = Bun.file(absolute)
    if (!await file.exists()) return new Response(null, {status: 404})
    const headers = { "Cache-Control": "no-store", "Content-Type": file.type }
    // The guest fixture must not access a developer's local Supabase stack.
    if (path.endsWith(".js")) return new Response((await file.text()).replaceAll("http://127.0.0.1:54321","https://127.0.0.1:54999"), {headers})
    return new Response(file, {headers})
  },
})
console.log("Serving the guest workbench on https://localhost:8475")
