export const hostedAuthOrigin = "https://njxjkmtvconypwujbiur.supabase.co"

/** Existing credentials belong to the Auth project's RP, not a preview host. */
export function passkeyDomain(workspaceOrigin: string, authOrigin: string | null | undefined): string {
  const host = new URL(workspaceOrigin).hostname
  const relyingParty = authOrigin === hostedAuthOrigin ? "elaborat.ing" : host
  if (host !== relyingParty && !host.endsWith(`.${relyingParty}`)) {
    throw new Error(`The workspace must use ${relyingParty} or a subdomain to use this Auth project's existing passkeys.`)
  }
  return relyingParty
}
