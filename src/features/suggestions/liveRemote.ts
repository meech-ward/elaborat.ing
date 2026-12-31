import type { SupabaseLiveRemote } from "../collaboration/remote"
import { LiveRemoteError, type LiveSession } from "../collaboration/session"
import type { ReviewRow } from "./liveReview"
import { LiveReviewError, type LiveReviewRemote, type LiveReviewSource } from "./liveSession"
import { SharedReviewError, type SharedReviewRecord, type SupabaseReviewRemote } from "./remote"
import { InvalidReview } from "./validation"

/** Said when the server did not answer. */
export const NEEDS_CONNECTION = "Suggestions need a connection. Yours are kept in this browser."
const MESSAGES = {
  changed: "These suggestions changed. Look at them again.",
  passage: "The text of this suggestion changed. Look at it again before accepting it.",
  busy: "This note is changing quickly. Try again.",
  network: NEEDS_CONNECTION,
  access: "You can no longer change these suggestions.",
  off: "Live editing is off now. Open the note again to accept suggestions.",
  invalid: "This change was refused. Your words are still here.",
} as const
/** What a refusal means here. The server's own words are for people who read logs. */
function refusal(error: unknown): LiveReviewError {
  let code: keyof typeof MESSAGES
  if (error instanceof SharedReviewError) code = error.kind === "conflict" ? "changed" : error.kind
  else if (error instanceof LiveRemoteError)
    code =
      error.code === "review" || error.code === "changed"
        ? "changed"
        : error.code === "passage" || error.code === "network" || error.code === "off"
          ? error.code
          : error.code === "busy" || error.code === "failed" || error.code === "account-limit"
            ? "busy"
            : error.code === "access" || error.code === "archived"
              ? "access"
              : "invalid"
  // Refused on this device already, before it was sent.
  else if (error instanceof InvalidReview) return new LiveReviewError("invalid", error.message)
  else throw error
  return new LiveReviewError(code, MESSAGES[code])
}

const row = (record: SharedReviewRecord): ReviewRow => ({ ...record, suggestion_authors: record.suggestion_authors ?? {}, displaced: record.displaced ?? [] })

/**
 * The suggestions of a live note on the server. They are read, stored and
 * declined in the database with the person's own access. Accepting them, and
 * moving them to newer text, goes through the live-notes function, which works
 * the text out.
 */
export class SupabaseLiveReviewRemote implements LiveReviewRemote {
  constructor(
    private readonly reviews: SupabaseReviewRemote,
    private readonly live: Pick<SupabaseLiveRemote, "decide">,
  ) {}
  private async ask<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      throw refusal(error)
    }
  }
  async load(ids: string[]) {
    const { review, decided } = await this.ask(() => this.reviews.loadDecided(ids))
    return { review: review && row(review), decided }
  }
  async save({ id, expected, baseVersion, payload }: Parameters<LiveReviewRemote["save"]>[0]) {
    return row(await this.ask(() => this.reviews.saveAs(id, expected, baseVersion, payload)))
  }
  async reject(review: ReviewRow, id: string | null) {
    return row((await this.ask(() => this.reviews.decide(review as SharedReviewRecord, "reject", id, crypto.randomUUID()))).review)
  }
  async finish(review: ReviewRow) {
    return row(await this.ask(() => this.reviews.finish(review as SharedReviewRecord, crypto.randomUUID())))
  }
  async rebase(review: ReviewRow) {
    return row(await this.ask(async () => this.reviews.fromLive(await this.live.decide({ action: "rebase_review", review_id: review.id }))))
  }
  accept(review: ReviewRow, ids: string[], mutationId: string) {
    return this.ask(async () => {
      const answer = await this.live.decide({
        action: "accept",
        mutation_id: mutationId,
        review_id: review.id,
        review_version: review.version,
        suggestion_ids: ids,
      })
      return row(this.reviews.fromLive(answer))
    })
  }
}

/**
 * How suggestions follow a live note. The editor tells the review session of
 * each change (`session.onText(() => review.follow())`), and calls its `keep`
 * when the project changed and when the connection is back.
 */
export function liveReviewSource(session: Pick<LiveSession, "text" | "pull">, live: Pick<SupabaseLiveRemote, "save" | "saved">): LiveReviewSource {
  return {
    text: () => session.text(),
    caughtUp: () => session.pull(),
    saved: async () => {
      try {
        // For someone who cannot edit this saves nothing.
        await live.save()
        return await live.saved()
      } catch (error) {
        throw refusal(error)
      }
    },
  }
}
