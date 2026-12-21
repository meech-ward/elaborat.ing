import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { checkScenes, checkSignature, checkWorkbench } from "./verify-release"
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
    WorkspaceHost: host, WorkspacePort: "443", WKAppBoundDomains: [host], AuthHost: "njxjkmtvconypwujbiur.supabase.co",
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
  expect(() => checkSignature({ ...info, CFBundleIdentifier: "ing.elaborat.mobile.SwiftQA" }, signed)).toThrow("application ID")
  const qa = { ...info, CFBundleURLTypes: [{ CFBundleURLSchemes: ["elaborating-qa"] }] }
  expect(() => checkSignature(qa, signed)).toThrow("link scheme")
  expect(() => checkSignature(info, {})).toThrow("team")
  signed["com.apple.developer.associated-domains"].pop()
  expect(() => checkSignature(info, signed)).toThrow("webcredentials:elaborat.ing")
})
