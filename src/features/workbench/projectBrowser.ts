import { PROJECT_PAGE_SIZE, type ProjectPage, type ProjectRow } from "../../../shared/projectBrowser"
import { kindForPath } from "./session"

/** Enumerate a folder without loading any document or generated diagram assets. */
export function projectPage(files: readonly string[], directories: readonly string[], folder: string, query: string, offset: number, priority: string[] = []): ProjectPage {
  const prefix = folder ? folder + "/" : ""
  const needle = query.trim().toLocaleLowerCase()
  const rows = new Map<string, ProjectRow>()
  for (const [paths, isFolder] of [[directories, true], [files, false]] as const) {
    for (const path of paths) {
      if (!path.startsWith(prefix) || path === folder) continue
      const rest = path.slice(prefix.length)
      if (needle) {
        if (rest.toLocaleLowerCase().includes(needle)) rows.set(path, { path, kind: isFolder ? "folder" : kindForPath(path) })
      } else {
        const slash = rest.indexOf("/")
        const child = slash < 0 ? path : prefix + rest.slice(0, slash)
        rows.set(child, { path: child, kind: isFolder || slash >= 0 ? "folder" : kindForPath(path) })
      }
    }
  }
  const rank = new Map(priority.map((path, index) => [path, index]))
  const sorted = [...rows.values()].sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder")
    || (rank.get(a.path) ?? priority.length) - (rank.get(b.path) ?? priority.length)
    || a.path.localeCompare(b.path, undefined, { numeric: true }))
  return { rows: sorted.slice(offset, offset + PROJECT_PAGE_SIZE), total: sorted.length }
}
