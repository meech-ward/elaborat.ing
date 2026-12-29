import { safeNextPath } from "@/lib/safe-next-path"

export type EmailLink = { token: string; next: string }

/** Tokens stay in the fragment, outside HTTP requests, referrers and server logs. */
export function readEmailLink(href: string): EmailLink | null {
  const url = new URL(href)
  const params = new URLSearchParams(url.hash.slice(1))
  const token = params.get("token_hash")
  if (url.pathname !== "/sign-in" || params.get("type") !== "email" || !token || !/^[a-zA-Z0-9_-]{16,512}$/.test(token)) return null
  let next = safeNextPath(url.searchParams.get("next"), "/", url.origin)
  const redirect = params.get("redirect_to")
  if (redirect) {
    try {
      const target = new URL(redirect)
      if (target.origin === url.origin && target.pathname === "/sign-in" && !target.username && !target.password)
        next = safeNextPath(target.searchParams.get("next"), "/", url.origin)
    } catch { /* An invalid return target never prevents account verification. */ }
  }
  return { token, next }
}

/** Strict Mode and duplicate link delivery must share a one-use verification. */
export function createEmailLinkVerifier(verify: (token: string) => Promise<void>) {
  let current: { token: string; result: Promise<void> } | undefined
  return (token: string) => {
    if (current?.token === token) return current.result
    const result = Promise.resolve().then(() => verify(token))
    current = { token, result }
    return result
  }
}
