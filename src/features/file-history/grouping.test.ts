import { describe, expect, test } from "bun:test"
import { formatHistoryDay, formatHistoryTimestamp, groupVersions, historyAuthorName, historyAuthorNames, historyDay, historyOrigin, versionKey, withNewest, writtenLive, HISTORY_TIME_ZONE } from "./grouping"
import type { FileHistoryPage, FileVersion } from "./remote"

const FILE = "10000000-0000-4000-8000-000000000001"
const AUTHOR = "20000000-0000-4000-8000-000000000001"
const row = (version: number, created_at: string, extra: Partial<FileVersion> = {}): FileVersion => ({
  file_id: FILE, version, created_at, path: "note.md", kind: "text", asset: null, deleted: false, author_id: AUTHOR, ...extra,
})

describe("UTC daily history", () => {
  test("uses UTC at midnight and daylight-saving boundaries regardless of the timestamp offset", () => {
    expect(HISTORY_TIME_ZONE).toBe("UTC")
    expect(historyDay("2026-11-12T23:59:59.999Z")).toBe("2026-11-12")
    expect(historyDay("2026-11-13T00:00:00Z")).toBe("2026-11-13")
    expect(historyDay("2026-11-12T19:00:00-07:00")).toBe("2026-11-13")
    expect(historyDay("2026-11-01T01:30:00-06:00")).toBe(historyDay("2026-11-01T01:30:00-07:00"))
    expect(formatHistoryDay("2026-11-12")).toContain("November 12, 2026")
    expect(formatHistoryTimestamp("2026-11-12T19:00:00-07:00")).toContain("UTC")
    expect(formatHistoryTimestamp("2026-11-12T19:00:00-07:00")).toContain("Nov 13, 2026")
  })

  test("compares before the first save to after the final save and retains every individual revision", () => {
    const versions = [
      row(8, "2026-11-12T10:00:00Z"),
      row(2, "2026-11-11T09:00:00Z"),
      row(9, "2026-11-12T10:00:00Z", { path: "moved.md" }),
      row(5, "2026-11-12T08:00:00Z"),
      row(10, "2026-11-12T12:00:00Z", { deleted: true }),
    ]
    const groups = groupVersions(versions)
    expect(groups.map(group => group.day)).toEqual(["2026-11-12", "2026-11-11"])
    expect(groups[0].versions.map(version => version.version)).toEqual([10, 9, 8, 5])
    expect(groups[0].before?.version).toBe(2)
    expect(groups[0].after.version).toBe(10)
    expect(groups[1].before).toBeNull()
    expect(groups.flatMap(group => group.versions)).toHaveLength(versions.length)
    expect(versions[0].version).toBe(8)
  })

  test("uses an older lookahead across a page boundary without displaying it as a loaded save", () => {
    const previous = row(1, "2026-11-10T12:00:00Z")
    const groups = groupVersions([row(3, "2026-11-12T13:00:00Z"), row(2, "2026-11-12T12:00:00Z")], previous)
    expect(groups[0].before).toEqual(previous)
    expect(groups[0].versions.map(version => version.version)).toEqual([3, 2])
  })

  test("combines a repeated day even when transaction timestamps and revisions cross midnight out of order", () => {
    const versions = [row(4, "2026-11-13T00:00:02Z"), row(3, "2026-11-12T23:59:59Z"), row(2, "2026-11-13T00:00:01Z"), row(1, "2026-11-12T23:59:58Z")]
    const groups = groupVersions(versions)
    expect(groups.map(group => group.day)).toEqual(["2026-11-13", "2026-11-12"])
    expect(groups[0].versions.map(version => version.version)).toEqual([4, 2])
    expect(groups[0].after.version).toBe(4)
    expect(groups.flatMap(group => group.versions).map(version => version.version).sort()).toEqual([1, 2, 3, 4])
  })

  test("names current authors and distinguishes unavailable names from deleted accounts", () => {
    expect(historyAuthorName(AUTHOR, [{ user_id: AUTHOR, email: "ada@example.test", name: "Ada" }])).toBe("Ada")
    expect(historyAuthorName(AUTHOR, [{ user_id: AUTHOR, email: "ada@example.test", name: null }])).toBe("ada@example.test")
    expect(historyAuthorName(AUTHOR, [])).toBe(`Account (${AUTHOR})`)
    expect(historyAuthorName(null, [])).toBe("Deleted account")
  })

  test("says what made a version other than an ordinary save", () => {
    expect(historyOrigin({})).toBeNull()
    expect(historyOrigin({ origin: "save", origin_version: null })).toBeNull()
    expect(historyOrigin({ origin: "automatic" })).toBe("Typed live")
    expect(historyOrigin({ origin: "restore", origin_version: 4 })).toBe("Restored version 4")
    expect(historyOrigin({ origin: "revert", origin_version: 5 })).toBe("Undid version 5")
    expect(historyOrigin({ origin: "review" })).toBe("Accepted suggestions")
  })

  test("tells a history with live typing from one of ordinary saves", () => {
    expect(writtenLive([])).toBe(false)
    expect(writtenLive([{}, { origin: "save", started_at: null }])).toBe(false)
    expect(writtenLive([{}, { origin: "review", started_at: null }])).toBe(true)
    // Typed live, and then saved by hand.
    expect(writtenLive([{ origin: "save", started_at: "2026-11-12T10:00:00Z" }])).toBe(true)
  })

  test("names everyone who typed in a version, whoever typed last first", () => {
    const [ben, cy] = ["30000000-0000-4000-8000-000000000002", "30000000-0000-4000-8000-000000000003"]
    const people = [{ user_id: AUTHOR, name: "Zoe" }, { user_id: ben, name: "Ben" }, { user_id: cy, name: "Cy" }].map(person => ({ ...person, email: "one@example.test" }))
    const names = (coauthors?: { user_id: string | null }[]) => historyAuthorNames({ author_id: AUTHOR, coauthors }, people)
    expect(names()).toBe("Zoe")
    expect(names([])).toBe("Zoe")
    expect(names([{ user_id: ben }])).toBe("Zoe and Ben")
    expect(names([{ user_id: cy }, { user_id: ben }])).toBe("Zoe, Ben, and Cy")
    expect(names([{ user_id: null }, { user_id: null }])).toBe("Zoe and Deleted account")
  })

  describe("the newest days loaded again", () => {
    const loaded: FileHistoryPage = {
      versions: [row(20, "2026-11-13T10:00:00Z", { first_version: 17 }), row(9, "2026-11-12T10:00:00Z"), row(5, "2026-11-11T10:00:00Z")], more: true, previous: row(2, "2026-11-10T10:00:00Z"),
    }
    const numbers = (page: FileHistoryPage) => page.versions.map(({ version }) => version)

    test("adds what is new and keeps every earlier day that was loaded", () => {
      const next = withNewest(loaded, { versions: [row(25, "2026-11-14T09:00:00Z", { origin: "restore", origin_version: 9 }), row(20, "2026-11-13T10:00:00Z", { first_version: 17 })], more: true, previous: row(9, "2026-11-12T10:00:00Z") })
      expect(numbers(next)).toEqual([25, 20, 9, 5])
      expect(next).toMatchObject({ more: true, previous: { version: 2 } })
      // The same row, so nothing that shows it loads again.
      expect(next.versions[1]).toBe(loaded.versions[0])
      expect(numbers(withNewest({ ...loaded, more: false, previous: null }, { versions: [row(25, "2026-11-14T09:00:00Z")], more: true, previous: row(20, "2026-11-13T10:00:00Z") }))).toEqual([25, 20, 9, 5])
    })
    test("has a version once when it grew, also into the next day", () => {
      const grown = row(24, "2026-11-14T00:10:00Z", { first_version: 17 })
      const next = withNewest(loaded, { versions: [row(25, "2026-11-14T09:00:00Z"), grown], more: true, previous: row(9, "2026-11-12T10:00:00Z") })
      expect(numbers(next)).toEqual([25, 24, 9, 5])
      expect([versionKey(grown), versionKey(loaded.versions[0]), versionKey(loaded.versions[1])]).toEqual([17, 17, 9])
    })
    test("is all there is when nothing earlier is left to load", () => {
      const next = withNewest({ ...loaded, versions: loaded.versions.slice(0, 1) }, { versions: [row(25, "2026-11-14T09:00:00Z"), ...loaded.versions], more: false, previous: null })
      expect(numbers(next)).toEqual([25, 20, 9, 5])
      expect(next).toMatchObject({ more: false, previous: null })
    })
  })
})
