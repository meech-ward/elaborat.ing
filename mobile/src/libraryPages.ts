import type { LibraryPage, LibraryRow } from "../../shared/libraryContract"
export type LibraryPages = { page: LibraryPage; rows: LibraryRow[] }
/** Retain earlier pages while scrolling; a query/account/category change starts over. */
export function appendLibraryPage(previous: LibraryPages | null, page: LibraryPage): LibraryPages {
  const sameIdentity = previous && (page.identity ? previous.page.identity === page.identity : previous.page.scope === page.scope)
  const same = sameIdentity && previous.page.query === page.query && previous.page.category === page.category
  const rows = same && page.offset > 0 ? [...previous.rows.slice(0, page.offset), ...page.rows] : [...page.rows]
  const seen = new Set<string>()
  return { page, rows: rows.filter(row => !seen.has(row.id) && Boolean(seen.add(row.id))) }
}
