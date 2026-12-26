import { expect, test } from "bun:test"
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router"
import { installMobileNavigation } from "./mobileNavigation"
import { registerBeforeSignOut } from "../features/auth/useAuth"
import { DepartureBarrier } from "../features/project-storage/departureBarrier"
import { MOBILE_BACKGROUND } from "../../shared/mobileLifecycle"

for (const refuse of [false, true]) test(`a sign-in return waits for the background draft and ${refuse ? "respects a refusal" : "checks again before leaving"}`, async () => {
  const pending = Promise.withResolvers<void>()
  const result = Promise.withResolvers<string>()
  const barrier = new DepartureBarrier()
  let attempts = 0
  const unregister = registerBeforeSignOut(async () => {
    attempts++
    const release = barrier.begin()
    if (attempts === 1) await pending.promise
    else if (refuse) {
      release()
      throw new Error("Draft has not been saved")
    }
    return release
  })
  const page = new class extends EventTarget {
    get top() { return this }
    readonly history = { state: null, replaceState() { throw Error("unexpected replacement") } }
    readonly location = {
      origin: "https://elaborat.ing", pathname: "/projects/local", search: "",
      assign(url: string) { result.resolve(url) }, reload() { throw Error("unexpected reload") },
    }
    alert() { result.resolve("stayed") }
  }()
  const url = page.location.origin + "/sign-in"
  try {
    installMobileNavigation({ navigate: async () => { throw Error("unexpected router navigation") } }, page)
    page.dispatchEvent(new Event(MOBILE_BACKGROUND))
    page.dispatchEvent(new CustomEvent("elaborating:navigate:v1", { cancelable: true, detail: { action: "open", url } }))
    expect(attempts).toBe(1)
    pending.resolve()
    expect(await result.promise).toBe(refuse ? "stayed" : url)
    expect(attempts).toBe(2)
    await barrier.wait()
  } finally {
    pending.resolve()
    unregister()
  }
})

test("only an explicit return Home replaces the initial Android link", () => {
  const page = new class extends EventTarget {
    get top() { return this }
    readonly history = { state: null, replaceState() { throw Error("unexpected replacement") } }
    readonly location = { origin: "https://elaborat.ing", pathname: "/projects/local", search: "", assign() {}, reload() {} }
    alert() { throw Error("unexpected alert") }
  }()
  const visits: unknown[] = []
  installMobileNavigation({ navigate: async options => { visits.push(options) } }, page)
  function open(path: string, replace?: boolean) {
    const detail = { action: "open", url: page.location.origin + path, replace }
    page.dispatchEvent(new CustomEvent("elaborating:navigate:v1", { cancelable: true, detail }))
  }
  open("/", true)
  open("/projects/local", true)
  open("/")
  expect(visits).toEqual([
    { href: "/", replace: true },
    { href: "/projects/local", replace: false },
    { href: "/", replace: false },
  ])
})

test("a native open starts the destination while the initial route is loading before RouterProvider subscribes", async () => {
  const startedHome = Promise.withResolvers<void>()
  const releaseHome = Promise.withResolvers<void>()
  const startedTarget = Promise.withResolvers<void>()
  const root = createRootRoute()
  const home = createRoute({ getParentRoute: () => root, path: "/", loader: () => {
    startedHome.resolve()
    return releaseHome.promise
  } })
  const project = createRoute({ getParentRoute: () => root, path: "/projects/$projectId", loader: () => {
    startedTarget.resolve()
    return null
  } })
  const history = createMemoryHistory({ initialEntries: ["/"] })
  const router = createRouter({ routeTree: root.addChildren([home, project]), history, isServer: false, origin: "https://elaborat.ing" })
  const page = new class extends EventTarget {
    get top() { return this }
    readonly history = { state: null, replaceState() { throw Error("unexpected replacement") } }
    readonly location = { origin: "https://elaborat.ing", pathname: "/", search: "", assign() { throw Error("unexpected page reload") }, reload() { throw Error("unexpected reload") } }
    alert() { throw Error("unexpected navigation error") }
  }()
  installMobileNavigation(router, page)
  const initial = router.load()
  await startedHome.promise
  const href = "/projects/42?view=source#heading"
  const send = (url: string) => page.dispatchEvent(new CustomEvent("elaborating:navigate:v1", { cancelable: true, detail: { action: "open", url } }))
  try {
    expect(history.subscribers.size).toBe(0)
    expect(send("https://another.example" + href)).toBe(true)
    expect(history.location.pathname).toBe("/")
    expect(send(page.location.origin + href)).toBe(false)
    // Writing browser history alone never starts this loader without a subscriber.
    await startedTarget.promise
  } finally { releaseHome.resolve() }
  await initial
  expect(router.state.location.href).toBe(href)
  expect(router.state.matches.at(-1)?.routeId).toBe(project.id)
})
