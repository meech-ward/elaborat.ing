import { expect, test } from "bun:test"
import type { LivePerson, LiveShown, LiveState } from "../binding"
import type { Passage } from "../sinceLooked"
import { changesWords, doing, headerWords, liveWords, peopleHere, peopleNews, peopleWords, tellNews, trimmed, wholeWords, type Told } from "./words"

const shown = (more: Partial<LiveShown> = {}): LiveShown => ({ mode: "live", state: "saved", dirty: false, draft: false, fromBefore: false, waiting: false, kept: [], ...more })
const passage = (short: string | null, more: Partial<Passage> = {}): Passage => ({
  id: 1,
  from: 0,
  to: 1,
  by: short ? [{ key: short, name: `${short}, for Ana`, short }] : [],
  at: 0,
  parts: [],
  waiting: false,
  ...more,
})
const person = (name: string, more: Partial<LivePerson> = {}): LivePerson => ({ key: name, name, agent: null, own: false, writing: false, wroteAt: null, ...more })

test("the button has one of a few words, and the sentence says what happens to the text", () => {
  const words = (more: Partial<LiveShown>) => liveWords(shown(more)).word
  expect(words({})).toBe("Live")
  expect(words({ mode: "manual" })).toBe("Saved")
  expect(words({ state: "saving" })).toBe("Saving…")
  expect(words({ mode: "manual", state: "private" })).toBe("Private draft")
  expect(words({ state: "offline" })).toBe("Offline")
  for (const state of ["retrying", "not-kept", "refused"] as LiveState[]) expect(words({ state })).toBe("Not saved")
  for (const state of ["view-only", "no-access", "archived"] as LiveState[]) expect(words({ state })).toBe("View only")
  // Only a private draft waits for a Save. What was typed in Live, or saved before the network went, goes by itself.
  for (const mode of ["live", "manual-live", "manual"] as const) expect(liveWords(shown({ state: "offline", dirty: true, mode })).sentence).toContain("sent when you are back online")
  expect(liveWords(shown({ state: "offline", dirty: true, draft: true, mode: "manual-live" })).sentence).toContain("Save it when")
  const before = { mode: "manual-live", state: "private", dirty: true, draft: true, fromBefore: true } as const
  expect(liveWords(shown(before)).sentence).toBe("Private draft from before. Others see it when you save.")
  expect(liveWords(shown({ ...before, thenLive: true })).sentence).toBe("Private draft from before. Others see it when you save. After that the note is live.")
  expect(liveWords(shown(), 1)).toMatchObject({ word: "1 left out", sentence: "1 passage of yours is not in the note. Choose what to do with it." })
  expect(liveWords(shown({ state: "offline" }), 1).word).toBe("Offline")
  expect(liveWords(shown({ state: "refused" })).sentence).toStartWith("This note is full, so")
  expect(liveWords(shown({ state: "refused", projectFull: true })).sentence).toStartWith("This project is full, so")
})

test("for someone who suggests, or can, the button says so, and what stops them still comes first", () => {
  const word = (more: Partial<LiveShown>, who: { commenter: boolean; suggesting: boolean }, kept = 0) => headerWords(shown(more), kept, who).word
  const reads = { commenter: true, suggesting: false },
    suggests = { commenter: true, suggesting: true },
    editor = { commenter: false, suggesting: true }
  expect(word({ state: "view-only" }, reads)).toBe("Comment only")
  expect(word({ state: "view-only" }, suggests)).toBe("Suggesting")
  expect(word({}, editor)).toBe("Suggesting")
  expect(word({ state: "saving" }, editor)).toBe("Suggesting")
  // A private draft under it waits for a Save, and a passage that was left out for a choice.
  expect(word({ mode: "manual", state: "private" }, editor)).toBe("Private draft")
  expect(word({}, editor, 1)).toBe("1 left out")
  for (const state of ["offline", "no-access", "archived", "refused"] as LiveState[]) expect(headerWords(shown({ state }), 0, suggests)).toEqual(liveWords(shown({ state })))
  expect(headerWords(shown(), 0, { commenter: false, suggesting: false })).toEqual(liveWords(shown()))
  // Whoever only reads the note itself hears it too when the connection is gone.
  const offline = { state: "view-only", offline: true } as const
  expect(headerWords(shown(offline), 0, suggests)).toEqual({ word: "Offline", sentence: "Offline. What you suggest is kept on this device and sent when you are back online.", tone: "away" })
  expect(headerWords(shown(offline), 0, reads).sentence).toBe("Offline. You see the note as it was when the connection went.")
  expect(word(offline, { commenter: false, suggesting: false })).toBe("Offline")
})

test("no sentence uses the words of the code, or a long dash", () => {
  const states: LiveState[] = ["saved", "saving", "private", "offline", "retrying", "not-kept", "refused", "view-only", "no-access", "archived", "off", "ended"]
  for (const state of states)
    for (const mode of ["live", "manual-live", "manual"] as const)
      for (const dirty of [true, false])
        for (const waiting of [true, false])
          for (const kept of [0, 2]) {
            const { word, sentence } = liveWords(shown({ state, mode, dirty, waiting }), kept)
            expect(`${word} ${sentence}`).not.toMatch(/sync|session|room|merge|crdt|journal|\u2014/i)
            expect(sentence).toEndWith(".")
          }
})

test("changes are counted, and with one writer the writer is named", () => {
  const list = (passages: Passage[], waiting = false) => changesWords({ passages, waiting, lookedAt: 0 })
  expect(list([passage("Claude"), passage("Claude"), passage("Claude")])).toEqual({ short: "3 changes", long: "Claude changed 3 passages", name: "Claude changed 3 passages since you last looked" })
  expect(list([passage("Claude")]).long).toBe("Claude changed 1 passage")
  expect(list([passage("Claude"), passage("Ana")]).long).toBe("2 changes")
  expect(list([passage("Claude"), passage(null)]).long).toBe("2 changes")
  // What waits says so, also with one writer.
  expect(list([passage("Claude", { waiting: true }), passage("Ana")], true)).toEqual({ short: "1 waiting", long: "1 waiting from Claude", name: "1 change from Claude waiting for you to take it in" })
  expect(list([passage("Claude", { waiting: true }), passage("Ana", { waiting: true })], true)).toEqual({ short: "2 waiting", long: "2 waiting", name: "2 changes waiting for you to take them in" })
  const whole = { label: "Restored version 3", changed: 4, came: 1, went: 0 }
  expect(list([passage("Ana", { whole })]).long).toBe("Ana changed most of the note")
  expect(wholeWords(whole)).toBe("Restored version 3. 4 lines changed, 1 line came.")
  expect(wholeWords({ ...whole, changed: 0, came: 0 })).toBe("Restored version 3.")
})

test("people: who is here, who writes, and what is new", () => {
  const ana = person("Ana"),
    claude = person("Ana2", { name: "Ana", agent: "Claude" })
  expect(doing(ana, () => "2 minutes ago")).toBe("Here")
  expect(doing({ ...ana, wroteAt: 1 }, () => "2 minutes ago")).toBe("Wrote 2 minutes ago")
  expect(doing({ ...ana, writing: true, wroteAt: 1 }, () => "")).toBe("Writing now")
  expect(peopleWords([ana, { ...claude, writing: true }])).toBe("People in this note: 2. Writing now: Claude, for Ana")
  expect(peopleHere([])).toBe("")
  expect(peopleHere([ana, claude])).toBe("Ana and Claude, for Ana are here too.")
  expect(peopleHere([ana, { ...claude, writing: true }])).toBe("Claude, for Ana is writing now.")
  expect(peopleNews([], [ana])).toBe("Ana is here.")
  expect(peopleNews([ana], [ana, { ...claude, writing: true }])).toBe("Claude, for Ana is here. Claude, for Ana is writing.")
  expect(peopleNews([ana, claude], [])).toBe("Ana and Claude, for Ana left.")
  expect(peopleNews([ana], [ana])).toBe("")
})

test("a screen reader hears each time that someone writes, and nobody leaves when that cannot be told", () => {
  const ana = person("Ana"),
    writing = { ...ana, writing: true }
  let told: Told = { people: [], at: 0 }
  const hear = (people: readonly LivePerson[] | null, at: number) => {
    const next = tellNews(told, people, at)
    told = next.told
    return next.news
  }
  expect(hear([ana], 1)).toBe("Ana is here.")
  expect(hear([writing], 2)).toBe("Ana is writing.")
  expect(hear([ana], 3)).toBe("")
  expect(told.at).toBe(2)
  expect(hear([writing], 4)).toBe("Ana is writing.")
  expect(hear(null, 5)).toBe("")
  expect(hear([writing], 6)).toBe("")
  expect(hear([], 7)).toBe("Ana left.")
})

test("a passage begins and ends with words", () => {
  expect(trimmed([{ kind: "same", text: "\n\n" }, { kind: "came", text: "New.\n" }])).toEqual([{ kind: "came", text: "New." }])
})
