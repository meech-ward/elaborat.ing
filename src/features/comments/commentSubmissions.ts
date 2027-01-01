import type { CommentRequest } from "./controller"

/**
 * What is written for new comments and replies, for as long as the project is
 * open: the panel leaves the page while another file opens. Both composers share
 * mutation IDs for retries. A confirmed discard or changed payload starts a
 * distinct submission.
 */
export class CommentSubmissions {
  private readonly drafts = new WeakMap<CommentRequest, Slot>()
  private readonly replies = new Map<string, Slot>()
  /** The new comment with words in it, by file. */
  private readonly begun = new Map<string, CommentRequest>()
  private unsent = false
  /** `onUnsent` hears whether there are words that are only here, in a form on screen or put away. */
  constructor(private readonly onUnsent: (unsent: boolean) => void = () => {}) {}
  private slot(target: Target): Slot {
    const existing = typeof target === "string" ? this.replies.get(target) : this.drafts.get(target)
    if (existing) return existing
    const slot: Slot = { key: crypto.randomUUID(), pending: null, sending: false, draft: "", typed: false }
    if (typeof target === "string") this.replies.set(target, slot)
    else this.drafts.set(target, slot)
    return slot
  }
  private changed(target: Target, { draft }: Slot) {
    if (typeof target !== "string") {
      const { fileId } = target.file
      if (draft.trim()) this.begun.set(fileId, target)
      else if (this.begun.get(fileId) === target) this.begun.delete(fileId)
    }
    const unsent = this.begun.size > 0 || [...this.replies.values()].some((reply) => reply.draft.trim() !== "")
    if (unsent !== this.unsent) this.onUnsent((this.unsent = unsent))
  }

  /** Gives a new selection its own mounted text input, even in the same file. */
  formKey(request: CommentRequest): string { return this.slot(request).key }

  readDraft(target: Target): string { return this.slot(target).draft }
  /** Somebody wrote in its form already. */
  typed(target: Target): boolean { return this.slot(target).typed }
  writeDraft(target: Target, text: string): void {
    const slot = this.slot(target)
    if (slot.pending && slot.pending.body !== text.trim()) {
      slot.pending = null
      slot.sending = false
    }
    if (!text) slot.selection = undefined
    slot.draft = text
    slot.typed = true
    this.changed(target, slot)
  }

  /** The new comment on this file that has words in it. */
  begunOn(fileId: string | undefined): CommentRequest | null { return (fileId !== undefined && this.begun.get(fileId)) || null }
  /** Somebody goes on to comment on other text of a file. The words written there go along, unless they are being sent. */
  carry(request: CommentRequest): void {
    const before = this.begunOn(request.file.fileId)
    if (!before || before === request || this.slot(before).sending) return
    const from = this.slot(before)
    const to = this.slot(request)
    to.draft = from.draft
    to.selection = from.selection
    from.draft = ""
    from.selection = undefined
    this.begun.set(request.file.fileId, request)
  }

  position(target: Target) {
    const slot = this.slot(target)
    return {
      initial: slot.selection,
      remember(input: HTMLTextAreaElement) {
        if (slot.draft && slot.draft === input.value) {
          slot.selection = [input.selectionStart, input.selectionEnd, input.selectionDirection]
        }
      },
    }
  }

  begin(target: Target, body: string, askAgent = false, id?: string): Submission {
    const slot = this.slot(target)
    slot.sending = true
    const pending = slot.pending
    if (pending && pending.body === body && pending.askAgent === askAgent) return pending
    return slot.pending = { id: id ?? crypto.randomUUID(), body, askAgent }
  }
  /** It was not sent, or nobody knows: it can be sent again, or go along to other text. */
  failed(target: Target): void { this.slot(target).sending = false }

  /** A late acknowledgement can only release the operation it belongs to. */
  release(target: Target, expected?: Submission): boolean {
    const slot = typeof target === "string" ? this.replies.get(target) : this.drafts.get(target)
    if (!slot || (expected && slot.pending !== expected)) return false
    slot.pending = null
    slot.sending = false
    slot.draft = ""
    slot.selection = undefined
    this.changed(target, slot)
    return true
  }
}

type Target = CommentRequest | string
type Slot = { key: string; pending: Submission | null; sending: boolean; draft: string; typed: boolean; selection?: [number, number, HTMLTextAreaElement["selectionDirection"]] }
export type Submission = { id: string; body: string; askAgent: boolean }
