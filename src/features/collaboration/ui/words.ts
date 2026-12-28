/** What a live note says about its text, in words. Everything here is for people. */
import type { LiveChanges, LivePerson, LiveShown } from "../binding"
import { personLabel } from "../people"
import type { Part, Passage } from "../sinceLooked"

/** `quiet`: nothing to see to. `busy`: it passes by itself. `draft`: private text. `bad`: something needs the person. */
export type Tone = "ok" | "busy" | "draft" | "away" | "bad" | "quiet"
export type Words = { word: string; sentence: string; tone: Tone }

const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`

export function keptWords(kept: number): string {
  return `${count(kept, "passage")} of yours ${kept === 1 ? "is" : "are"} not in the note`
}

/** The word on the button, and the sentence at the top of its menu. */
export function liveWords({ mode, state, projectFull, dirty, draft, fromBefore, thenLive, waiting }: LiveShown, kept = 0): Words {
  if (kept && (state === "saved" || state === "saving" || state === "private"))
    return { word: `${kept} left out`, sentence: `${keptWords(kept)}. Choose what to do with ${kept === 1 ? "it" : "them"}.`, tone: "bad" }
  switch (state) {
    case "saved":
      if (waiting) return { word: "Saved", sentence: "Others changed this note. Take in their changes when you are ready.", tone: "ok" }
      return mode === "live"
        ? { word: "Live", sentence: "Saved for everyone in the project.", tone: "ok" }
        : { word: "Saved", sentence: "Saved. What you type next is private until you save.", tone: "ok" }
    case "saving":
      return { word: "Saving…", sentence: "Saving what you typed.", tone: "busy" }
    case "private":
      return { word: "Private draft", sentence: `Private draft${fromBefore ? " from before" : ""}. Others see it when you save.${thenLive ? " After that the note is live." : ""}`, tone: "draft" }
    case "offline":
      return {
        word: "Offline",
        sentence: !dirty
          ? "Offline. What you type is kept on this device."
          : draft
            ? "Offline. Your draft is kept on this device. Save it when you are back online."
            : "Offline. Your changes are kept on this device and sent when you are back online.",
        tone: "away",
      }
    case "retrying":
      return { word: "Not saved", sentence: "Not saved yet. Your changes are kept on this device and sent as soon as the server answers.", tone: "bad" }
    case "not-kept":
      return { word: "Not saved", sentence: "This browser cannot keep your changes on this device. Keep this page open until they are saved.", tone: "bad" }
    case "refused":
      return {
        word: "Not saved",
        sentence: `${projectFull ? "This project is full" : "This note is full"}, so your last changes are only on this device. ${projectFull ? "Make room in it" : "Make it shorter"}, or export a copy.`,
        tone: "bad",
      }
    case "view-only":
      return { word: "View only", sentence: "You can read this note but not change it.", tone: "quiet" }
    case "archived":
      return { word: "View only", sentence: "This project is archived. Nobody can change its notes.", tone: "quiet" }
    case "no-access":
      return { word: "View only", sentence: "This note was deleted, or you no longer have access to it.", tone: "bad" }
    case "off":
    case "ended":
      return { word: "Saved", sentence: "Live editing is off for now. Save as usual.", tone: "quiet" }
  }
}

/** The same where what someone types is a suggestion, or could be: the note's own state says nothing of that. */
export function headerWords(shown: LiveShown, kept: number, { commenter, suggesting }: { commenter: boolean; suggesting: boolean }): Words {
  const words = liveWords(shown, kept)
  if (shown.offline && shown.state === "view-only")
    return { word: "Offline", sentence: suggesting ? "Offline. What you suggest is kept on this device and sent when you are back online." : "Offline. You see the note as it was when the connection went.", tone: "away" }
  if (suggesting && !kept && (shown.state === "view-only" || shown.state === "saved" || shown.state === "saving"))
    return { word: "Suggesting", sentence: "What you type is a suggestion. The note changes when someone accepts it.", tone: "ok" }
  if (commenter && shown.state === "view-only") return { word: "Comment only", sentence: "You can comment on this note and suggest changes to it.", tone: "quiet" }
  return words
}

const names = (people: readonly string[]) => (people.length > 2 ? `${people[0]} and ${people.length - 1} others` : people.join(" and "))

/** "3 changes", and with room "Claude changed 3 passages". `name` is for a screen reader. */
export function changesWords({ passages, waiting }: LiveChanges): { short: string; long: string; name: string } {
  const waits = waiting ? passages.filter((passage) => passage.waiting) : passages
  const authors = new Map(waits.flatMap(({ by }) => by.map((author) => [author.key, author.short])))
  const only = authors.size === 1 && waits.every(({ by }) => by.length) ? [...authors.values()][0] : null
  if (waiting) {
    const from = only ? ` from ${only}` : ""
    return {
      short: `${waits.length} waiting`,
      long: `${waits.length} waiting${from}`,
      name: `${count(waits.length, "change")}${from} waiting for you to take ${waits.length === 1 ? "it" : "them"} in`,
    }
  }
  const short = count(waits.length, "change"),
    whole = waits.length === 1 && waits[0].whole,
    long = only ? `${only} changed ${whole ? "most of the note" : count(waits.length, "passage")}` : short
  return { short, long, name: `${long} since you last looked` }
}

export const authorsOf = ({ by }: Pick<Passage, "by">) => (by.length ? names(by.map(({ name }) => name)) : "Someone")
export function wholeWords({ label, changed, came, went }: NonNullable<Passage["whole"]>): string {
  const lines = [changed && `${count(changed, "line")} changed`, came && `${count(came, "line")} came`, went && `${count(went, "line")} went`].filter(Boolean)
  return `${label}.${lines.length ? ` ${lines.join(", ")}.` : ""}`
}
/** A passage's words without the lines around it that nobody changed. */
export function trimmed(parts: readonly Part[]): Part[] {
  const shown = parts.map((part) => ({ ...part }))
  if (shown[0]) shown[0].text = shown[0].text.replace(/^\s+/, "")
  const last = shown.at(-1)
  if (last) last.text = last.text.replace(/\s+$/, "")
  return shown.filter(({ text }) => text)
}

/** What a person in the list is doing. `ago` says how long ago something was. */
export function doing({ writing, wroteAt }: LivePerson, ago: (time: number) => string): string {
  if (writing) return "Writing now"
  return wroteAt === null ? "Here" : `Wrote ${ago(wroteAt)}`
}
/** The people button's name. */
export function peopleWords(people: readonly LivePerson[]): string {
  const writing = people.filter((person) => person.writing).map(personLabel)
  return `People in this note: ${people.length}${writing.length ? `. Writing now: ${names(writing)}` : ""}`
}
/** Who is here in one line, for where there is no room for the button. */
export function peopleHere(people: readonly LivePerson[]): string {
  if (!people.length) return ""
  const writing = people.filter((person) => person.writing).map(personLabel)
  if (writing.length) return `${names(writing)} ${writing.length === 1 ? "is" : "are"} writing now.`
  return `${names(people.map(personLabel))} ${people.length === 1 ? "is" : "are"} here too.`
}
/** What a screen reader hears when the people have changed, or nothing. */
export function peopleNews(before: readonly LivePerson[], now: readonly LivePerson[]): string {
  const was = new Map(before.map((person) => [person.key, person]))
  const is = new Set(now.map(({ key }) => key))
  const came = now.filter(({ key }) => !was.has(key)).map(personLabel),
    left = before.filter(({ key }) => !is.has(key)).map(personLabel),
    writing = now.filter((person) => person.writing && !was.get(person.key)?.writing).map(personLabel)
  const verb = (list: string[], one: string, many: string) => (list.length ? `${names(list)} ${list.length === 1 ? one : many}.` : "")
  return [verb(came, "is here", "are here"), verb(left, "left", "left"), verb(writing, "is writing", "are writing")].filter(Boolean).join(" ")
}
/** The people a screen reader knows of, and when it was last told something. */
export type Told = { people: readonly LivePerson[]; at: number }
/** What it hears next. `people` is null while nobody can tell who is here: that nobody has left. */
export function tellNews(told: Told, people: readonly LivePerson[] | null, now: number): { told: Told; news: string } {
  if (!people) return { told, news: "" }
  const news = peopleNews(told.people, people)
  // Also without news they are known from now on: who stopped writing is news when they write again.
  return { told: { people, at: news ? now : told.at }, news }
}
