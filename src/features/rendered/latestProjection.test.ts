import { test, expect } from 'bun:test'
import { latestProjection } from './latestProjection'

test('a burst retains only the running and newest projection, settling obsolete callers', async () => {
  const ran: number[] = []
  const finish: (() => void)[] = []
  const queue = latestProjection(async (value: number) => { ran.push(value); await new Promise<void>(resolve => finish.push(resolve)); return value })
  const first = queue.request(0)
  const waiting = Array.from({ length: 100 }, (_, index) => queue.request(index + 1))
  expect(ran).toEqual([0])
  expect(await Promise.all(waiting.slice(0, -1))).toEqual(Array(99).fill(null))
  finish.shift()!()
  expect(await first).toBe(0)
  expect(ran).toEqual([0, 100])
  finish.shift()!()
  expect(await waiting.at(-1)).toBe(100)
})

test('failure and cancellation release callers without blocking the next projection', async () => {
  let reject!: (error: Error) => void
  const queue = latestProjection(() => new Promise<string>((_, fail) => { reject = fail }))
  const first = queue.request().catch(error => error.message)
  const next = queue.request()
  queue.cancel()
  expect(await next).toBeNull()
  reject(new Error('invalid intermediate source'))
  expect(await first).toBe('invalid intermediate source')
})
