import { createFileRoute } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { z } from "zod/mini"
import { LoginForm } from "@/components/login-form"
import { AuthPage, useAuth } from "@/features/auth"
import { safeNextPath } from "@/lib/safe-next-path"
import { createEmailLinkVerifier, readEmailLink } from "@/features/auth/emailLink"
import { loadClient } from "@/lib/supabase/client"
import { Banner } from "@/features/design-system"

const verifyEmailLink = createEmailLinkVerifier(async token => {
  const { error } = await (await loadClient()).auth.verifyOtp({ token_hash: token, type: "email" })
  if (error) throw new Error("This sign-in link has expired or was already used. Request a new email, or enter its code below.")
})

export const Route = createFileRoute("/sign-in")({
  validateSearch: z.object({ next: z.optional(z.string()) }),
  component: SignIn,
})

function SignIn() {
  const { next } = Route.useSearch()
  const auth = useAuth()
  const [emailLink, setEmailLink] = useState(() => readEmailLink(window.location.href))
  const [verifying, setVerifying] = useState(Boolean(emailLink))
  // A provider can redirect here after a refusal. Its description is external input.
  const [linkError, setLinkError] = useState<string | null>(() =>
    new URLSearchParams(window.location.hash.slice(1)).has("error")
      ? "Sign-in didn’t finish. Try again or choose another method."
      : null,
  )
  useEffect(() => {
    if (linkError && window.location.hash) {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search)
    }
  }, [linkError])
  useEffect(() => {
    // A warm universal link can differ only by fragment. That is a same-page
    // navigation, so the waiting sign-in screen must consume the new token.
    const receive = () => {
      const incoming = readEmailLink(window.location.href)
      if (!incoming) return
      setLinkError(null)
      setVerifying(true)
      setEmailLink(incoming)
    }
    window.addEventListener("hashchange", receive)
    return () => window.removeEventListener("hashchange", receive)
  }, [])
  useEffect(() => {
    if (!emailLink) return
    // Remove the credential before loading any other UI or following a link.
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search)
    let active = true
    void verifyEmailLink(emailLink.token).catch(error => {
      if (active) setLinkError(error instanceof Error ? error.message : "Could not verify this link. Try a new email.")
    }).finally(() => { if (active) setVerifying(false) })
    return () => { active = false }
  }, [emailLink])
  // Already signed in (or just back from an emailed link): continue.
  useEffect(() => {
    if (auth.status === "ready" && !verifying) window.location.replace(emailLink?.next ?? safeNextPath(next, "/"))
  }, [auth.status, next, emailLink, verifying])
  return (
    <AuthPage title="Sign in" description="Your projects, on any device, and the agents you connect.">
      {verifying ? <Banner tone="info" role="status">Signing you in…</Banner> : <>
        {linkError && <Banner tone="danger" role="alert">{linkError}</Banner>}
        <LoginForm next={emailLink?.next ?? next ?? null} />
      </>}
    </AuthPage>
  )
}
