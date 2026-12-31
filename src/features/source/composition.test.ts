import { afterEach, beforeEach, expect, it, jest } from "bun:test"
import { COMPOSITION_PAUSE_MS, watchComposition } from "./composition"

beforeEach(() => {
  jest.useFakeTimers()
})
afterEach(() => {
  jest.useRealTimers()
})
const watch = (settle?: number) => {
  const heard: boolean[] = []
  return { heard, composition: watchComposition((on) => heard.push(on), settle) }
}

it("says it once at the start, and once when it ends", () => {
  const { heard, composition } = watch(60)
  composition.ended()
  composition.active()
  composition.active()
  expect(heard).toEqual([true])
  composition.ended()
  jest.advanceTimersByTime(59)
  expect(heard).toEqual([true])
  jest.advanceTimersByTime(1)
  expect(heard).toEqual([true, false])
})

it("goes on when the next word starts before the last one has settled", () => {
  const { heard, composition } = watch(60)
  composition.active()
  composition.ended()
  composition.active()
  jest.advanceTimersByTime(1000)
  expect(heard).toEqual([true])
})

it("lets go after a pause, and holds again with the next letter", () => {
  const { heard, composition } = watch()
  composition.active()
  jest.advanceTimersByTime(COMPOSITION_PAUSE_MS - 1)
  composition.active()
  jest.advanceTimersByTime(COMPOSITION_PAUSE_MS - 1)
  expect(heard).toEqual([true])
  jest.advanceTimersByTime(1)
  expect(heard).toEqual([true, false])
  composition.active()
  expect(heard).toEqual([true, false, true])
})

it("lets go when the editor goes away", () => {
  const { heard, composition } = watch()
  composition.active()
  composition.dispose()
  composition.dispose()
  jest.runAllTimers()
  expect(heard).toEqual([true, false])
})
