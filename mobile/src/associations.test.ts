import { expect, test } from "bun:test"
import config from "../app.config"
import { appLinkResponse } from "../../worker/appLinks"
import { workbenchLink } from "./links"

test("Android filters, Apple's association and the native link handler agree on workbench routes", async () => {
  const origin = String(config.extra?.workspaceOrigin)
  const filter = config.android?.intentFilters?.find(item => item.autoVerify)
  const entries = filter?.data
  if (!Array.isArray(entries)) throw new Error("Expected an Android HTTPS intent filter")
  const androidPaths = entries.map(entry => entry.path ?? entry.pathPrefix + "*").sort()
  const response = appLinkResponse("/.well-known/apple-app-site-association", "GET", {
    MOBILE_APPLE_APP_ID: "ABCDE12345." + config.ios?.bundleIdentifier,
  })
  const apple = await response?.json() as { applinks: { details: { components: { "/": string }[] }[] } }
  expect(apple.applinks.details[0].components.map(item => item["/"]).sort()).toEqual(androidPaths)
  for (const pattern of androidPaths) {
    const example = origin + pattern.replace("*", "example")
    expect(workbenchLink(example, origin)).toBe(example)
  }
})
