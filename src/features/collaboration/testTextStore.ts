import type { DocumentSnapshot } from "@/features/document"
import { createDocumentStore } from "@/lib/documentStore"
import { textChanges } from "../../../shared/text-merge"
import { createLocalTextStore } from "./localTextStore"

/** A live note's text for tests: a string that this person and "someone else" change. The app's own store keeps the text in a live session. */
export function createTestTextStore(initial: string, format: DocumentSnapshot["format"]) {
  const store = createLocalTextStore(createDocumentStore(initial, format).snapshot(), initial)
  return {
    ...store,
    /** Someone else's new text, as the smallest changes that make it. */
    othersWrite: (text: string) => store.others(textChanges(store.snapshot().text, text)),
  }
}
export type TestTextStore = ReturnType<typeof createTestTextStore>
