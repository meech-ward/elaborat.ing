import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"
import { MOBILE_FORGET, MOBILE_FORGET_PREFIX } from "../../shared/mobileLifecycle"
import { cleanupAcknowledgment, cleanupScript, forgottenPartition, reducedTransparencyScript } from "./lifecycle"

test("a deleted account's cleanup survives an interrupted page and clears only its acknowledged marker", () => {
  const origin = "https://elaborat.ing"
  const partition = JSON.stringify(["https://backend.example", crypto.randomUUID()])
  const marker = MOBILE_FORGET_PREFIX + partition
  const saved = new Map([[marker, "1"], ["project preference", "keep"]])
  const localStorage = {
    get length() { return saved.size },
    key: (index: number) => [...saved.keys()][index],
    removeItem: (key: string) => saved.delete(key),
  }
  const reports: string[] = []
  const top = Object.assign(new EventTarget(), { ReactNativeWebView: { postMessage: (msg: string) => reports.push(msg) } })
  const context = { window: top, top, location: {origin}, localStorage }
  runInNewContext(cleanupScript(origin, "cap"), { ...context, top: {} })
  runInNewContext(cleanupScript(origin, "cap"), { ...context, location: {origin:"https://sandbox.example"} })
  expect(reports).toEqual([])
  runInNewContext(cleanupScript(origin, "cap"), context)
  expect(reports.map(raw => forgottenPartition(JSON.parse(raw), "cap"))).toEqual([partition])
  expect(saved.has(marker)).toBe(true)
  top.dispatchEvent(new CustomEvent(MOBILE_FORGET, {detail:partition}))
  expect(reports).toHaveLength(2)
  const otherMarker = MOBILE_FORGET_PREFIX + JSON.stringify(["https://backend.example", crypto.randomUUID()])
  saved.set(otherMarker, "1")
  runInNewContext(cleanupAcknowledgment(origin, partition), context)
  expect([...saved]).toEqual([["project preference", "keep"], [otherMarker, "1"]])
})

test("native transparency preference applies and clears only in the trusted top-level workbench", () => {
  const origin = "https://elaborat.ing"
  const top = { ReactNativeWebView: {} }
  const dataset: Record<string, string> = {}
  const context = { window: top, top, location: { origin }, document: { documentElement: { dataset } } }
  runInNewContext(reducedTransparencyScript(origin, true), { ...context, top: {} })
  runInNewContext(reducedTransparencyScript(origin, true), { ...context, location: { origin: "https://preview.example" } })
  runInNewContext(reducedTransparencyScript(origin, null), context)
  expect(dataset).toEqual({})
  runInNewContext(reducedTransparencyScript(origin, true), context)
  expect(dataset.nativeReduceTransparency).toBe("1")
  runInNewContext(reducedTransparencyScript(origin, false), context)
  expect(dataset.nativeReduceTransparency).toBe("0")
})
