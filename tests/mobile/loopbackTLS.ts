import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** A temporary self-signed certificate for HTTPS browser fixtures bound to loopback. */
export function loopbackTLS() {
  const directory = mkdtempSync(join(tmpdir(), "elaborating-phone-tls-"))
  try {
    const key = join(directory, "key.pem"), cert = join(directory, "cert.pem")
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" })
    return { key: readFileSync(key), cert: readFileSync(cert) }
  } finally { rmSync(directory, { recursive: true, force: true }) }
}
