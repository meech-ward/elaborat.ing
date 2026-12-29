import { expect, test } from "bun:test"
import { QuietPulls } from "./quietPulls"

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
function pulls(every: number) {
  const made: number[] = []
  const quiet = new QuietPulls(every)
  const end = quiet.start(async () => {
    quiet.pulling()
    made.push(Date.now())
  })
  return { quiet, made, end }
}

test("many versions with only typing are fetched at once first, and then once in a while", async () => {
  const { quiet, made } = pulls(80)
  for (let count = 0; count < 20; count++) {
    quiet.heard()
    await after(5)
  }
  expect(made.length).toBeGreaterThanOrEqual(2)
  expect(made.length).toBeLessThanOrEqual(3)
  await after(100)
  const { length } = made
  await after(120)
  expect(made).toHaveLength(length)
})
test("who needs the files gets what was heard of now, and nothing is fetched for nothing", async () => {
  const { quiet, made } = pulls(10_000)
  await quiet.now()
  expect(made).toHaveLength(0)
  quiet.heard()
  expect(made).toHaveLength(1)
  quiet.heard()
  expect(made).toHaveLength(1)
  await quiet.now()
  await quiet.now()
  expect(made).toHaveLength(2)
})
test("a fetch for another reason brings them along", async () => {
  const { quiet, made, end } = pulls(30)
  quiet.pulling()
  quiet.heard()
  quiet.pulling()
  await after(50)
  expect(made).toHaveLength(0)
  quiet.heard()
  end()
  await after(50)
  expect(made).toHaveLength(1)
})
