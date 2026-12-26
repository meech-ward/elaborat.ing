import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { appLinkResponse } from "../../worker/appLinks"
import {
  buildIdentifiers, checkAssociation, checkCandidate, checkDistribution, checkHost, checkScenes, checkSignature, checkWorkbench,
} from "./verify-release"
import { releaseTeam } from "../../mobile/scripts/testflight"

test("the shared entry point advertises the controls this shell requires", () => {
  const index = readFileSync(new URL("../../index.html", import.meta.url), "utf8")
  expect(() => checkWorkbench(index)).not.toThrow()
  expect(() => checkWorkbench("<html><head></head></html>")).toThrow("Swift project browser")
})

test("the installed scene identity survives an upgrade and supports iPad windows", () => {
  const scene = { UISceneConfigurationName: "Default Configuration", UISceneDelegateClassName: "elaborating.SceneDelegate" }
  const info = {
    UIApplicationSceneManifest: {
      UIApplicationSupportsMultipleScenes: true,
      UISceneConfigurations: { UIWindowSceneSessionRoleApplication: [scene] },
    },
  }
  expect(() => checkScenes(info)).not.toThrow()
  expect(() => checkScenes({})).toThrow("restore build 4")
  info.UIApplicationSceneManifest.UIApplicationSupportsMultipleScenes = false
  expect(() => checkScenes(info)).toThrow("iPad window")
  scene.UISceneDelegateClassName = "Elaborating.SceneDelegate"
  expect(() => checkScenes(info)).toThrow("restore build 4")
  scene.UISceneDelegateClassName = "elaborating.SceneDelegate"
  scene.UISceneConfigurationName = "Default"
  expect(() => checkScenes(info)).toThrow("restore build 4")
})

test("an unsigned QA origin or missing passkey domain prevents an archive passing", () => {
  const team = releaseTeam(process.env.ELABORATING_IOS_TEAM_ID)
  const host = "mobile-preview.elaborat.ing"
  const info = {
    CFBundleIdentifier: "ing.elaborat.mobile", CFBundleShortVersionString: "0.3.0", CFBundleVersion: "5",
    CFBundleURLTypes: [{ CFBundleURLSchemes: ["elaborating"] }],
    WorkspaceHost: host, PublicWorkspaceHost: "elaborat.ing", WorkspacePort: "443", WKAppBoundDomains: [host], AuthHost: "njxjkmtvconypwujbiur.supabase.co",
  }
  const signed = {
    "application-identifier": team + ".ing.elaborat.mobile",
    "com.apple.developer.team-identifier": team,
    "com.apple.developer.associated-domains": [
      "applinks:" + host, "webcredentials:" + host, "webcredentials:elaborat.ing",
    ],
  }
  expect(() => checkSignature(info, signed)).not.toThrow()
  expect(() => checkSignature({ ...info, WorkspaceHost: "localhost" }, signed)).toThrow("origin")
  expect(() => checkSignature({ ...info, PublicWorkspaceHost: host }, signed)).toThrow("sharing host")
  expect(() => checkSignature({ ...info, CFBundleIdentifier: "ing.elaborat.mobile.SwiftQA" }, signed)).toThrow("application ID")
  const qa = { ...info, CFBundleURLTypes: [{ CFBundleURLSchemes: ["elaborating-qa"] }] }
  expect(() => checkSignature(qa, signed)).toThrow("link scheme")
  expect(() => checkSignature(info, {})).toThrow("team")
  signed["com.apple.developer.associated-domains"].pop()
  expect(() => checkSignature(info, signed)).toThrow("webcredentials:elaborat.ing")
})

test("a signed candidate must use the current version, build and editor bridge", () => {
  const config = readFileSync(new URL("../Configuration/App.xcconfig", import.meta.url), "utf8")
  const entries = Object.fromEntries(config.split("\n").filter(line => line.includes(" = ")).map(line => line.split(" = ")))
  const info = { CFBundleShortVersionString: entries.MARKETING_VERSION, CFBundleVersion: entries.CURRENT_PROJECT_VERSION }
  const bridge = readFileSync(new URL("../App/Workspace.js", import.meta.url))
  expect(() => checkCandidate(info, bridge)).not.toThrow()
  expect(() => checkCandidate({ ...info, CFBundleVersion: "0" }, bridge)).toThrow("App.xcconfig")
  expect(() => checkCandidate({ ...info, CFBundleShortVersionString: "0" }, bridge)).toThrow("App.xcconfig")
  expect(() => checkCandidate(info, Buffer.from("previous bridge"))).toThrow("Workspace.js")
})

test("the exported executable has the archive's build identifiers regardless of its new path", () => {
  const id = "F1E6D825-2992-44E7-81CE-110147AA9A0A"
  const archived = buildIdentifiers(`UUID: ${id} (arm64) Products/Applications/Elaborating.app/Elaborating`)
  expect(buildIdentifiers(`UUID: ${id} (arm64) Payload/Elaborating.app/Elaborating`)).toBe(archived)
  expect(buildIdentifiers(`UUID: ${id} (x86_64) Payload/Elaborating.app/Elaborating`)).not.toBe(archived)
  expect(buildIdentifiers(`UUID: ${id.replace("F1E6", "221A")} (arm64) Elaborating`)).not.toBe(archived)
  expect(() => buildIdentifiers("No UUID")).toThrow("UUID")
})

const appID = releaseTeam(process.env.ELABORATING_IOS_TEAM_ID) + ".ing.elaborat.mobile"

test("the distribution check refuses development, ad hoc, expired and unrelated profiles", () => {
  const signed = { "get-task-allow": false }
  const grants = { "application-identifier": appID, "beta-reports-active": true, "get-task-allow": false }
  const tomorrow = new Date(Date.now() + 86400000).toISOString()
  expect(() => checkDistribution(signed, grants, tomorrow)).not.toThrow()
  expect(() => checkDistribution({ "get-task-allow": true }, grants, tomorrow)).toThrow("debugging")
  expect(() => checkDistribution(signed, { ...grants, "get-task-allow": true }, tomorrow)).toThrow("debugging")
  expect(() => checkDistribution(signed, { ...grants, "beta-reports-active": false }, tomorrow)).toThrow("App Store")
  expect(() => checkDistribution(signed, { ...grants, "application-identifier": appID + ".QA" }, tomorrow)).toThrow("App Store")
  expect(() => checkDistribution(signed, grants, "2020-01-01T00:00:00Z")).toThrow("expiration")
  expect(() => checkDistribution(signed, grants, "")).toThrow("expiration")
})

test("a timeout identifies the failing origin, Apple cache or workbench", async () => {
  const association = "/.well-known/apple-app-site-association"
  const preview = "https://mobile-preview.elaborat.ing"
  for (const failing of [
    preview + association,
    "https://app-site-association.cdn-apple.com/a/v1/mobile-preview.elaborat.ing",
    preview + "/",
  ]) {
    const timeout = new DOMException("The operation timed out.", "TimeoutError")
    const check = checkHost(async url => {
      if (url === failing) throw timeout
      const response = appLinkResponse(association, "GET", { MOBILE_APPLE_APP_ID: appID })
      if (!response) throw new Error("Missing test association")
      return response
    })
    await expect(check).rejects.toMatchObject({ message: "Check " + failing, cause: timeout })
  }
})

test("Apple and the origin must each serve the app’s credential and callback associations", async () => {
  const host = "mobile-preview.elaborat.ing"
  const response = appLinkResponse("/.well-known/apple-app-site-association", "GET", { MOBILE_APPLE_APP_ID: appID })
  const record = await response?.json() as {
    webcredentials: { apps: string[] }
    applinks: { details: { components: Record<string, unknown>[] }[] }
  }
  expect(() => checkAssociation(host, record)).not.toThrow()
  expect(() => checkAssociation("elaborat.ing", { webcredentials: record.webcredentials })).not.toThrow()
  expect(() => checkAssociation(host, { webcredentials: record.webcredentials })).toThrow("app link")
  expect(() => checkAssociation(host, { webcredentials: { apps: [appID + ".QA"] } })).toThrow("credential")
  const rules = record.applinks.details[0].components
  rules.unshift({ "/": "/sign-in", exclude: true })
  expect(() => checkAssociation(host, record)).toThrow("/sign-in")
  rules.shift()
  record.applinks.details[0].components = rules.filter(rule => rule["/"] !== "/sign-in")
  record.applinks.details[0].components.push({ "/": "/sign-in", "?": { next: "*" } })
  expect(() => checkAssociation(host, record)).toThrow("/sign-in")
})
