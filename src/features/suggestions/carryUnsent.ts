import { unsentKeys } from "./unsentHere"

/**
 * A note that was deleted and is there again is another file: what was not
 * sent of the suggestions on it goes on in that one. A tab that writes its own
 * once more leaves them in both, with one id, and so they are there once.
 */
export function carryUnsent(scope: string, from: string, to: string, storage?: Storage) {
  try {
    const kept = storage ?? localStorage,
      start = unsentKeys(scope, from)
    for (const key of Array.from({ length: kept.length }, (_, n) => kept.key(n) ?? "").filter((key) => key.startsWith(start))) {
      kept.setItem(unsentKeys(scope, to) + key.slice(start.length), kept.getItem(key)!)
      kept.removeItem(key)
    }
  } catch {
    // They stay where they are.
  }
}
