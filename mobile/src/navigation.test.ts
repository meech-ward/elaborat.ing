import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"
import { historyBackScript, historyScript, oauthReturn } from "./navigation"

const site = "https://notes.example"
const auth = "https://auth.example"
function authorize(at: string, to: string) {
  const url = new URL(at)
  url.searchParams.set("redirect_to", to)
  return url.href
}

test("only the configured provider and exact workbench callback start a native auth session", () => {
  const endpoint = auth + "/auth/v1/authorize"
  expect(oauthReturn(authorize(endpoint, site + "/sign-in?next=%2Fprojects%2Fa"), auth, site)).toBe(site + "/sign-in")
  for (const address of [
    authorize(endpoint, "https://other.example/sign-in"),
    authorize(endpoint, site + "/sign-in-extra"),
    authorize("https://other.example/auth/v1/authorize", site + "/sign-in"),
    authorize("https://name@auth.example/auth/v1/authorize", site + "/sign-in"),
    authorize(auth + "/another/path", site + "/sign-in"),
    "malformed",
  ]) expect(oauthReturn(address, auth, site)).toBeNull()
})

test("Android returns one router entry only in the expected top-level page", () => {
  const path = "/projects/a/note.md"
  const script = historyBackScript(site, path)
  let moves = 0
  const window = {}
  const page = {
    window, top: window, location: { origin: site, pathname: path },
    history: { state: { __TSR_index: 1 }, back: () => moves++ },
  }
  runInNewContext(script, { ...page, top: {} })
  runInNewContext(script, { ...page, location: { origin: site, pathname: "/" } })
  runInNewContext(script, { ...page, location: { origin: auth, pathname: path } })
  runInNewContext(script, { ...page, history: { ...page.history, state: { __TSR_index: 0 } } })
  runInNewContext(script, { ...page, history: { ...page.history, state: null } })
  expect(moves).toBe(0)
  runInNewContext(script, page)
  expect(moves).toBe(1)
})

test("history distinguishes Home from in-workbench returns without exposing search or auth values", () => {
  const reports: { path: string; back: boolean; forward: boolean; backPath: string | null }[] = []
  const location = { origin: site, pathname: "/" }
  const history = {
    state: { __TSR_index: 0 },
    pushState(state: { __TSR_index: number }, _title: string, url: string) { this.state = state; location.pathname = new URL(url, site).pathname },
    replaceState(state: { __TSR_index: number }, _title: string, url: string) { this.state = state; location.pathname = new URL(url, site).pathname },
  }
  let pop = () => {}
  const window = { ReactNativeWebView: { postMessage: (raw: string) => reports.push(JSON.parse(raw)) } }
  runInNewContext(historyScript(site, "capability"), { window, top: window, history, location, addEventListener: (_name: string, listener: () => void) => { pop = listener } })
  history.pushState({ __TSR_index: 1 }, "", "/search")
  history.replaceState({ __TSR_index: 1 }, "", "/search?q=private-query")
  expect(reports.at(-1)).toMatchObject({ path: "/search", backPath: "/", back: true })
  history.pushState({ __TSR_index: 2 }, "", "/projects/a/note.md")
  expect(reports.at(-1)).toMatchObject({ backPath: "/search", forward: false })
  history.state = { __TSR_index: 1 }; location.pathname = "/search"; pop()
  expect(reports.at(-1)).toMatchObject({ backPath: "/", forward: true })
  history.pushState({ __TSR_index: 2 }, "", "/sign-in?token=private-token#private-fragment")
  expect(reports.at(-1)).toMatchObject({ path: "/sign-in", backPath: "/search", forward: false })
  expect(JSON.stringify(reports)).not.toContain("private-")
})
