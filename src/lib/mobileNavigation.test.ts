import { expect, test } from "bun:test"
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router"
import { installMobileNavigation } from "./mobileNavigation"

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
