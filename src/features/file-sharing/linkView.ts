import { useMemo, useState } from 'react'
import { DEFAULT_READING, parseReadingChoices, type ReadingChoices, type ReadingPreferences } from '@/features/appearance/reading'

/** What a reader changed about how file links look, for every link they open on this device. */
export const LINK_VIEW_KEY = 'elaborating.link-view.v1'

/** Only the settings the reader changed, so the rest still follow each link.
 * Nothing here names a link, and none of it is sent anywhere. */
export function readLinkChoices(storage?: Pick<Storage, 'getItem'>): ReadingChoices {
  try {return parseReadingChoices(JSON.parse((storage ?? window.localStorage).getItem(LINK_VIEW_KEY) ?? 'null'))} catch {return {}}
}

export function saveLinkChoices(choices: ReadingChoices, storage?: Pick<Storage, 'setItem' | 'removeItem'>): void {
  try {
    const target = storage ?? window.localStorage
    if (Object.keys(choices).length) target.setItem(LINK_VIEW_KEY, JSON.stringify(choices))
    else target.removeItem(LINK_VIEW_KEY)
  } catch { /* No storage: the choices last until the page closes. */ }
}

/** A link as this reader sees it: the standard view, then how the link opens, then their own changes. */
export function useLinkView(view: ReadingChoices) {
  const [choices, setChoices] = useState(() => readLinkChoices())
  const reading = useMemo<ReadingPreferences>(() => ({...DEFAULT_READING, ...view, ...choices}), [view, choices])
  const keep = (next: ReadingChoices) => {setChoices(next); saveLinkChoices(next)}
  return {reading, change: (change: ReadingChoices) => keep({...choices, ...change}), reset: () => keep({})}
}
