import { expect, test } from "bun:test"
import { listenForWorkspaceLinks } from "./incomingLinks"

const origin = "https://elaborat.ing"
const cold = origin + "/projects/one"
const retained = "elaborating://projects/two"
const event = "elaborating://projects/three"

function fixture(cached: string | null = null) {
  let receive: ((url: string) => void) | undefined
  let resolve!: (url: string | null) => void
  let reject!: () => void
  const pending = new Promise<string | null>((yes, no) => { resolve = yes; reject = no })
  const starts: string[] = []
  const opens: string[] = []
  const stop = listenForWorkspaceLinks(origin, {
    subscribe: listener => { receive = listener; return () => { receive = undefined } },
    getInitial: () => { expect(receive).toBeDefined(); return pending },
    getRetained: () => cached,
    clearRetained: () => { cached = null },
  }, url => starts.push(url), url => opens.push(url))
  return {
    starts, opens, stop, cached: () => cached,
    fail: async () => { reject(); await pending.catch(() => null) },
    emit: (url: string) => { cached = url; receive?.(url) },
    finish: async (url: string | null) => { resolve(url); await pending },
  }
}

test("a link retained by iOS before JS subscribed takes precedence over the launch options", async () => {
  const app = fixture(retained)
  await app.finish(cold)
  expect(app.starts).toEqual([origin + "/projects/two"])
  expect(app.cached()).toBeNull()
  expect(app.opens).toEqual([])
})

test("the latest valid live link wins while the launch options are settling", async () => {
  const app = fixture(retained)
  app.emit(retained)
  app.emit(event)
  app.emit("https://external.example/projects/invalid")
  await app.finish(cold)
  expect(app.starts).toEqual([origin + "/projects/three"])
  for (let i = 0; i < 2; i++) app.emit(event)
  expect(app.opens).toEqual([origin + "/projects/three", origin + "/projects/three"])
  expect(app.cached()).toBeNull()
})

test("invalid cached links fall back to trusted cold launch options", async () => {
  const app = fixture("elaborating://sign-in")
  await app.finish(cold)
  expect(app.starts).toEqual([cold])
  expect(app.cached()).toBeNull()
})

test("ordinary startup goes home and a missed initial-URL read still checks the retained link", async () => {
  const ordinary = fixture()
  await ordinary.finish(null)
  expect(ordinary.starts).toEqual([origin + "/"])
  const app = fixture(retained)
  await app.fail()
  expect(app.starts).toEqual([origin + "/projects/two"])
})

test("an unmounted subscriber leaves the pending native URL for its replacement", async () => {
  const app = fixture(retained)
  app.stop()
  await app.finish(cold)
  expect(app.starts).toEqual([])
  expect(app.opens).toEqual([])
  expect(app.cached()).toBe(retained)
})
