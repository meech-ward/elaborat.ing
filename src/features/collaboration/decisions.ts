import { z } from "zod/mini"
import { LiveRemoteError } from "./session"
import type { SupabaseLiveRemote } from "./remote"

const Answer = z.union([
  z.object({ status: z.literal("same") }),
  z.object({ status: z.literal("applied"), sequence: z.int(), version: z.nullable(z.int()) }),
])
export type LiveDecisionAnswer = z.infer<typeof Answer>
const PAUSES = [500, 1_000, 2_000, 4_000]
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Brings a version back into a live note, or undoes one version an agent
 * saved. The service works the change out on the note's newest text and adds it
 * as one edit, so nobody else is interrupted. A request without an answer is
 * sent again with its id, and is done once however often it arrives. Asked for
 * again later with the same `mutation_id`, it is still that one.
 */
export async function decideLive(
  live: Pick<SupabaseLiveRemote, "decide">,
  action: "restore" | "revert",
  version: number,
  pause: (ms: number) => Promise<void> = wait,
  mutation_id: string = crypto.randomUUID(),
): Promise<LiveDecisionAnswer> {
  for (let attempt = 0; ; attempt++)
    try {
      return Answer.parse(await live.decide({ action, mutation_id, version }))
    } catch (error) {
      const again = error instanceof LiveRemoteError && ["busy", "network", "failed"].includes(error.code)
      if (!again || attempt >= PAUSES.length) throw error
      await pause(PAUSES[attempt]!)
    }
}
