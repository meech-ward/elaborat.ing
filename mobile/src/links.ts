export type LinkDestination = "workbench" | "external" | "blocked"

const projectOrShare = /^\/(?:projects|s)\/[^/]/u
// This browser-local project ID is shared by every installation.
const localProject = "/projects/6c0ca1a0-0000-4000-8000-000000000001"

function parseLink(raw: string): URL | null {
  // Reject forms that URL parsers on different platforms can interpret differently.
  if (raw !== raw.trim() || /[\\\u0000-\u001f\u007f]/u.test(raw)) return null
  try {
    const url = new URL(raw)
    if (url.username || url.password) return null
    if ((url.protocol === "http:" || url.protocol === "https:") && !/^https?:\/\/[^/?#]/i.test(raw)) return null
    return url
  } catch {
    return null
  }
}

/** Destination for a top-level user navigation. The web workbench owns its own routes. */
export function classifyLink(raw: string, origin: string): LinkDestination {
  const url = parseLink(raw)
  if (!url) return "blocked"
  if (url.protocol === "https:" && url.origin === origin) return "workbench"
  if (["https:", "http:", "mailto:", "tel:"].includes(url.protocol)) return "external"
  return "blocked"
}

/** Authentication callbacks use HTTPS on the workbench's own origin. */
export function workbenchLink(raw: string | null, origin: string): string | null {
  if (!raw) return null
  const url = parseLink(raw)
  if (url?.protocol === "elaborating:") {
    if (!/^elaborating:\/\/(projects|s)\//i.test(raw) || url.port || url.search || url.hash) return null
    const path = `/${url.hostname}${url.pathname}`
    return projectOrShare.test(path) ? new URL(path, origin).href : null
  }
  if (!url || url.protocol !== "https:" || url.origin !== origin) return null
  return projectOrShare.test(url.pathname) || url.pathname === "/sign-in" || url.pathname === "/update-password" ? url.href : null
}

/** Account callbacks and browser-local files cannot be shared through the OS share sheet. */
export function shareableWorkbenchLink(raw: string, origin: string): string | null {
  const url = parseLink(raw)
  if (!url || url.protocol !== "https:" || url.origin !== origin) return null
  if (url.pathname !== "/" && !projectOrShare.test(url.pathname)) return null
  if (url.pathname === localProject || url.pathname.startsWith(localProject + "/")) return null
  return url.origin + url.pathname
}
