/** Where a browser keeps what one tab did not send of its suggestions on a note (unsent.ts). `scope` names the account and project. */
export const unsentKey = (scope: string, fileId: string, tab: string) => PREFIX + JSON.stringify([scope, fileId, tab])
const PREFIX = "elaborating:unsent-suggestions:v1:"
/** What the keys of all tabs for this note start with. */
export const unsentKeys = (scope: string, fileId: string) => PREFIX + JSON.stringify([scope, fileId]).slice(0, -1) + ","

/** This browser has suggestions on the note that were not sent. Known without the code that shows them. */
export function unsentHere(scope: string, fileId: string, storage?: Pick<Storage, "length" | "key">): boolean {
  const start = unsentKeys(scope, fileId)
  try {
    const kept = storage ?? localStorage
    return Array.from({ length: kept.length }, (_, n) => kept.key(n)).some((key) => key?.startsWith(start))
  } catch {
    return false
  }
}
