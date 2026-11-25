export interface AppLinkConfig {
  MOBILE_APPLE_APP_ID?: string
  MOBILE_ANDROID_CERT_FINGERPRINTS?: string
  MOBILE_ANDROID_PACKAGE?: string
}

const apple = "/.well-known/apple-app-site-association"
const android = "/.well-known/assetlinks.json"

/** Serve the public signing identity directly, before the SPA's index.html fallback. */
export function appLinkResponse(path: string, method: string, config: AppLinkConfig): Response | null {
  if (path !== apple && path !== android) return null
  if (method !== "GET" && method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } })
  }

  let association
  if (path === apple) {
    const id = config.MOBILE_APPLE_APP_ID?.trim()
    if (id && /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(id)) {
      const components = ["/projects/*", "/s/*", "/sign-in", "/update-password"].map(path => ({ "/": path }))
      association = {
        applinks: { details: [{ appIDs: [id], components }] },
        webcredentials: { apps: [id] },
      }
    }
  } else {
    const fingerprints = config.MOBILE_ANDROID_CERT_FINGERPRINTS?.trim().toUpperCase().split(/\s*,\s*/)
    const name = config.MOBILE_ANDROID_PACKAGE?.trim() ?? "ing.elaborat.mobile"
    if (/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/.test(name) &&
        fingerprints?.every(value => /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(value))) {
      association = [{
        relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
        target: { namespace: "android_app", package_name: name, sha256_cert_fingerprints: fingerprints },
      }]
    }
  }
  if (!association) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } })
  return new Response(method === "HEAD" ? null : JSON.stringify(association), {
    headers: { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" },
  })
}
