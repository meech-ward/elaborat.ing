/**
 * The server side of Settings > Delete account: what deleting would do
 * (`account_deletion_summary`, read as the person), and the deletion itself
 * (the `delete-account` Edge Function). See "Accounts" in docs/architecture.md.
 */
import { FunctionsHttpError } from "@supabase/supabase-js"
import { z } from "zod/mini"
import { signOutAfter } from "@/features/auth/useAuth"
import { classify } from "@/features/project-storage/remote"
import { forgetAccountOnDevice, forgetAccountSettings } from "@/features/projects/account"
import { loadedClient } from "@/lib/supabase/client"
import { deleteAccount, type DeletionOutcome } from "./deletionFlow"

export const DeletionSummary = z.object({
  /** The projects the person owns, deleted for everyone; `members` is how many people have accepted each. */
  owned: z.array(z.object({ id: z.uuid(), title: z.string(), archived: z.boolean(), members: z.int().check(z.nonnegative()) })),
  /** How many projects shared with them they have accepted, which they leave. */
  shared: z.int().check(z.nonnegative()),
})
export type DeletionSummary = z.infer<typeof DeletionSummary>

/** What deleting would do; rejects with a sentence to show. */
export async function loadDeletionSummary(): Promise<DeletionSummary> {
  const offline = "Checking your projects needs a connection."
  let response
  try {
    response = await loadedClient().rpc("account_deletion_summary")
  } catch {
    throw new Error(offline)
  }
  // A request that never reached the server comes back as an error without a code, not as a throw.
  if (response.error) throw new Error(classify(response.error).kind === "network" ? offline : `Could not check your projects: ${response.error.message}`)
  const summary = DeletionSummary.safeParse(response.data)
  if (!summary.success) throw new Error("Could not check your projects. Try again.")
  return summary.data
}

async function deleteOnServer(email: string): Promise<void> {
  const uncertain = "We could not confirm whether your account was deleted. Some or all of your projects may already be deleted. Reconnect and try again to finish deleting your account."
  const { data, error } = await loadedClient().functions.invoke("delete-account", { body: { email } }).catch(() => {
    throw new Error(uncertain)
  })
  if (error instanceof FunctionsHttpError) {
    const body: unknown = await (error.context as Response).json().catch(() => null)
    const parsed = z.object({ error: z.string() }).safeParse(body)
    throw new Error(parsed.success ? parsed.data.error : uncertain)
  }
  if (error || !z.object({ deleted: z.literal(true) }).safeParse(data).success) throw new Error(uncertain)
}

/**
 * Delete the signed-in account, with the email the person typed to confirm
 * it (the server checks it against the account's), then clear this
 * device's copies of its projects and drafts and sign out. With
 * `ignoreGuards`, goes ahead even when a sign-out guard would keep unsaved work.
 */
export async function deleteSignedInAccount(userId: string, email: string, ignoreGuards: boolean): Promise<DeletionOutcome> {
  const outcome = await deleteAccount(
    {
      signOutAfter,
      deleteOnServer: () => deleteOnServer(email),
      forgetOnDevice: () => forgetAccountOnDevice(userId),
    },
    { ignoreGuards },
  )
  // By then the other tabs of this browser are signed out as well.
  if (outcome.kind === "deleted") setTimeout(() => forgetAccountSettings(userId), 2_000)
  return outcome
}
