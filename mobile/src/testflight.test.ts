import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cleanRevision, releaseEnvironment, releaseMode, releaseTeam, uploadOptions, verifyApp } from "../scripts/testflight"
import { hostedAuthOrigin } from "./passkeyDomain"

test("preflight and archive-only require exact flags and never select an upload", () => {
  expect(releaseMode([])).toBe("upload")
  expect(releaseMode(["--check"])).toBe("check")
  expect(releaseMode(["--archive-only"])).toBe("archive")
  for (const args of [["--archive"], ["--check", "--archive-only"], ["--upload"]]) {
    expect(() => releaseMode(args)).toThrow("Usage")
  }
  const team = releaseTeam("B123456789")
  expect(uploadOptions(team)).toMatchObject({ destination: "upload", method: "app-store-connect", manageAppVersionAndBuildNumber: true, teamID: team })
  expect(releaseTeam()).toBe("7GT6EK8D4J")
  expect(() => releaseTeam("")).toThrow("team ID")
})

test("release tools use the committed Expo origins and exclude unrelated shell credentials and signing overrides", () => {
  const env = releaseEnvironment({
    HOME: "/Users/test", PATH: "/bin", DEVELOPER_DIR: "/Xcode", LC_CTYPE: "en_US.UTF-8",
    ELABORATING_MOBILE_ORIGIN: "https://stage.example.org", ELABORATING_MOBILE_AUTH_ORIGIN: "https://qa.example.org",
    GH_TOKEN: "local-only", XCODE_XCCONFIG_FILE: "/different.xcconfig", EXPO_NO_DOTENV: "0",
  })
  expect(env).toEqual({ HOME: "/Users/test", PATH: "/bin", DEVELOPER_DIR: "/Xcode", LC_CTYPE: "en_US.UTF-8", CI: "1", EXPO_NO_DOTENV: "1", NODE_ENV: "production" })
  expect(releaseEnvironment({ NODE_ENV: "production" }, true).NODE_ENV).toBe("development")
})

test("a release uses a named commit and rejects both staged and unstaged tracked edits", () => {
  const dir = mkdtempSync(join(tmpdir(), "testflight-git-"))
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  try {
    git("init", "-q")
    const file = join(dir, "source")
    writeFileSync(file, "first")
    git("add", "source")
    git("-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgSign=false", "commit", "-qm", "release")
    writeFileSync(join(dir, "local-only"), "outside release")
    expect(cleanRevision(dir)).toBe(git("rev-parse", "HEAD").trim())
    writeFileSync(file, "changed")
    expect(() => cleanRevision(dir)).toThrow("tracked changes")
    git("add", "source")
    expect(() => cleanRevision(dir)).toThrow("tracked changes")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 20_000)

test("release verification checks the signed identity, both links, workbench config and bundled JS", () => {
  const bundle = "org.example.notes"
  const team = "B123456789"
  const host = "example.org"
  const extra = { workspaceOrigin: "https://example.org", authOrigin: "https://auth.example.org" }
  const target = { bundle, team, ...extra }
  const info = { CFBundleIdentifier: bundle, CFBundleVersion: "1", CFBundleShortVersionString: "0.1.0", WKAppBoundDomains: [host] }
  const signed = { "com.apple.developer.team-identifier": team, "application-identifier": `${team}.${bundle}`,
    "com.apple.developer.associated-domains": ["applinks:example.org", "webcredentials:example.org"] }
  const verify = (app: Record<string, unknown>, entitlements: Record<string, unknown>, bytes = 100) =>
    verifyApp(app, entitlements, extra, bytes, target)
  expect(verify(info, signed)).toEqual({ ...target, version: "0.1.0", archiveBuild: "1" })
  expect(() => verify({ ...info, CFBundleIdentifier: "org.other" }, signed)).toThrow("bundle or signing team")
  expect(() => verify(info, { ...signed, "com.apple.developer.team-identifier": "other" })).toThrow("bundle or signing team")
  expect(() => verify(info, { ...signed, "application-identifier": "other" })).toThrow("bundle or signing team")
  expect(() => verify(info, { ...signed, "com.apple.developer.associated-domains": ["applinks:example.org"] })).toThrow("associated domains")
  expect(() => verify({ ...info, WKAppBoundDomains: [] }, signed)).toThrow("workbench domain")
  expect(() => verify(info, signed, 0)).toThrow("JavaScript")
  expect(() => verify({ ...info, CFBundleVersion: "" }, signed)).toThrow("build number")
  expect(() => verifyApp(info, signed, { ...extra, authOrigin: "https://qa.example.org" }, 100, target)).toThrow("embedded workspace or auth")
  expect(() => verifyApp(info, signed, { ...extra, workspaceOrigin: "https://example.org:9000" }, 100, target)).toThrow("embedded workspace or auth")
})

test("a first-party preview must sign the existing passkey RP as well as its link domain", () => {
  const host = "mobile-preview.elaborat.ing"
  const extra = { workspaceOrigin: `https://${host}`, authOrigin: hostedAuthOrigin, passkeyDomain: "elaborat.ing" }
  const target = { bundle: "ing.elaborat.mobile", team: "7GT6EK8D4J", ...extra }
  const info = { CFBundleIdentifier: target.bundle, CFBundleVersion: "4", CFBundleShortVersionString: "0.2.0", WKAppBoundDomains: [host] }
  const signed = { "com.apple.developer.team-identifier": target.team, "application-identifier": `${target.team}.${target.bundle}`,
    "com.apple.developer.associated-domains": [`applinks:${host}`, `webcredentials:${host}`] }
  expect(() => verifyApp(info, signed, extra, 100, target)).toThrow("passkey relying-party domain")
  signed["com.apple.developer.associated-domains"].push("webcredentials:elaborat.ing")
  expect(verifyApp(info, signed, extra, 100, target).archiveBuild).toBe("4")
  expect(() => verifyApp(info, signed, { ...extra, passkeyDomain: host }, 100, target)).toThrow("passkey domain")
})
