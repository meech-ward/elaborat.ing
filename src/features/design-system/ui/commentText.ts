export { COMMENT_MAX_LENGTH, commentLength, type CommentLength } from "../../../../shared/commentContract"

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" })
const dayMonth = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" })
const dayMonthYear = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" })
const full = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" })

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * When something happened, as a comment shows it: "just now", "5 minutes
 * ago", "3 hours ago", "yesterday", "4 days ago", then the date ("Sep 12",
 * with the year when it is not this year's). A time a little in the future
 * (another device's clock) reads as just now.
 */
export function relativeTime(when: string | Date, now: Date = new Date()): string {
  const then = new Date(when)
  const ago = now.getTime() - then.getTime()
  if (ago < 45_000) return "just now"
  if (ago < HOUR) return relative.format(-Math.max(1, Math.round(ago / MINUTE)), "minute")
  if (ago < DAY) return relative.format(-Math.round(ago / HOUR), "hour")
  if (ago < 7 * DAY) return relative.format(-Math.round(ago / DAY), "day")
  return (then.getFullYear() === now.getFullYear() ? dayMonth : dayMonthYear).format(then)
}

/** The full date and time, for a tooltip: "Sep 27, 2026, 3:04 PM". */
export function absoluteTime(when: string | Date): string {
  return full.format(new Date(when))
}
