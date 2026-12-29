import { personName } from "../auth/accountName"
import type { FileHistoryAuthor, FileHistoryPage, FileVersion } from "./remote"

/** Grouping and every displayed time use the same explicit timezone. */
export const HISTORY_TIME_ZONE = "UTC"

export function historyDay(timestamp: string): string {
  return new Date(timestamp).toISOString().slice(0, 10)
}

export type FileHistoryDay = {
  day: string
  /** Every underlying save, newest revision first. Grouping never compacts records. */
  versions: FileVersion[]
  /** The preceding loaded revision; use remote.predecessor for an authoritative diff boundary. */
  before: FileVersion | null
  /** The last saved state of this day. */
  after: FileVersion
}

export function groupVersions(versions: readonly FileVersion[], previous: FileVersion | null = null): FileHistoryDay[] {
  const ordered = [...versions].sort((a, b) => b.version - a.version)
  const groups = new Map<string, FileHistoryDay>()
  for (const [index, version] of ordered.entries()) {
    const day = historyDay(version.created_at)
    const last = groups.get(day)
    const before = ordered[index + 1] ?? previous
    if (last) {
      last.versions.push(version)
      last.before = before
    } else groups.set(day, { day, versions: [version], before, after: version })
  }
  return [...groups.values()].sort((a, b) => b.day.localeCompare(a.day))
}

/** What a version is known by while it takes newer text, and a newer number with it. */
export const versionKey = ({ version, first_version }: Pick<FileVersion, "version" | "first_version">): number => first_version ?? version

/** The list with its newest days loaded again. Earlier days that are loaded already stay. */
export function withNewest(loaded: FileHistoryPage, newest: FileHistoryPage): FileHistoryPage {
  // A number always has the same text, so what is on the screen stays what it is.
  const known = new Map(loaded.versions.map(row => [row.version, row]))
  const versions = newest.versions.map(row => known.get(row.version) ?? row)
  if (!newest.more) return { ...newest, versions }
  const again = new Set(versions.map(versionKey))
  const oldest = historyDay(versions.at(-1)!.created_at)
  const earlier = loaded.versions.filter(row => historyDay(row.created_at) < oldest && !again.has(versionKey(row)))
  return earlier.length ? { ...loaded, versions: [...versions, ...earlier] } : { ...newest, versions }
}

export function formatHistoryDay(day: string): string {
  return new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: HISTORY_TIME_ZONE }).format(new Date(`${day}T00:00:00Z`))
}

export function formatHistoryTimestamp(timestamp: string): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium", timeStyle: "long", timeZone: HISTORY_TIME_ZONE,
  }).format(new Date(timestamp))
}

/** Whether some of these came about while a note was edited live. Their numbers and names then need more words. */
export function writtenLive(versions: readonly Pick<FileVersion, "origin" | "started_at">[]): boolean {
  return versions.some(({ origin, started_at }) => Boolean(started_at) || (origin !== undefined && origin !== "save"))
}

/** What made a version other than an ordinary save, in a few words. */
export function historyOrigin({ origin, origin_version }: Pick<FileVersion, "origin" | "origin_version">): string | null {
  if (origin === "automatic") return "Typed live"
  if (origin === "restore") return `Restored version ${origin_version}`
  if (origin === "revert") return `Undid version ${origin_version}`
  if (origin === "review") return "Accepted suggestions"
  return null
}

/** Membership supplies names, but absence from today's member list is not a deleted account. */
export function historyAuthorName(authorId: string | null, authors: readonly FileHistoryAuthor[]): string {
  if (authorId === null) return "Deleted account"
  const author = authors.find(person => person.user_id === authorId)
  return author ? personName(author.name, author.email) ?? `Account (${authorId})` : `Account (${authorId})`
}

/** Everyone who wrote a version: whoever typed last, then the others by name. */
export function historyAuthorNames(version: Pick<FileVersion, "author_id" | "coauthors">, authors: readonly FileHistoryAuthor[]): string {
  const others = (version.coauthors ?? []).map(({ user_id }) => historyAuthorName(user_id, authors)).sort((a, b) => a.localeCompare(b))
  return new Intl.ListFormat("en").format(new Set([historyAuthorName(version.author_id, authors), ...others]))
}
