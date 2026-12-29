import type { CommentRequest } from "./controller"

/** Both composers share mutation IDs for retries. A confirmed discard or changed payload starts a distinct submission. */
export class CommentSubmissions {
  private readonly drafts = new WeakMap<CommentRequest, Slot>()
  private readonly replies = new Map<string, Slot>()
  private slot(target: Target): Slot {
    const existing = typeof target === "string" ? this.replies.get(target) : this.drafts.get(target)
    if (existing) return existing
    const slot = { key: crypto.randomUUID(), pending: null, draft: "" }
    if (typeof target === "string") this.replies.set(target, slot)
    else this.drafts.set(target, slot)
    return slot
  }

  /** Gives a new selection its own mounted text input, even in the same file. */
  formKey(request: CommentRequest): string { return this.slot(request).key }

  readDraft(target: Target): string { return this.slot(target).draft }
  writeDraft(target: Target, text: string): void {
    const slot = this.slot(target)
    if (slot.pending && slot.pending.body !== text.trim()) slot.pending = null
    slot.draft = text
    if (!text) slot.selection = undefined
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

  begin(target: Target, body: string, askAgent = false): Submission {
    const slot = this.slot(target)
    const pending = slot.pending
    if (pending && pending.body === body && pending.askAgent === askAgent) return pending
    return slot.pending = { id: crypto.randomUUID(), body, askAgent }
  }

  /** A late acknowledgement can only release the operation it belongs to. */
  release(target: Target, expected?: Submission): boolean {
    const slot = typeof target === "string" ? this.replies.get(target) : this.drafts.get(target)
    if (!slot || (expected && slot.pending !== expected)) return false
    if (!slot.pending && expected) return false
    slot.pending = null
    slot.draft = ""
    slot.selection = undefined
    return true
  }
}

type Target = CommentRequest | string
type Slot = { key: string; pending: Submission | null; draft: string; selection?: [number, number, HTMLTextAreaElement["selectionDirection"]] }
export type Submission = { id: string; body: string; askAgent: boolean }
