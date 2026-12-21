import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hostedAuthOrigin, passkeyDomain } from "../../mobile/src/passkeyDomain"
import { releaseTeam } from "../../mobile/scripts/testflight"

const workspace = "https://mobile-preview.elaborat.ing"
const domain = new URL(workspace).hostname
const relyingParty = passkeyDomain(workspace, hostedAuthOrigin)
const bundle = "ing.elaborat.mobile"
const team = releaseTeam(process.env.ELABORATING_IOS_TEAM_ID)
const appID = team + "." + bundle

export function checkWorkbench(html: string) {
  if (!html.includes('<meta name="elaborating-apple-workbench" content="1"')) {
    throw new Error("The editor does not declare support for the Swift project browser and edge controls.")
  }
}

// A device upgrading from build 4 can reconnect to a persisted scene by name.
export function checkScenes(info: Record<string, unknown>) {
  const manifest = info.UIApplicationSceneManifest as {
    UIApplicationSupportsMultipleScenes?: boolean
    UISceneConfigurations?: {
      UIWindowSceneSessionRoleApplication?: { UISceneConfigurationName?: string, UISceneDelegateClassName?: string }[]
    }
  } | undefined
  const application = manifest?.UISceneConfigurations?.UIWindowSceneSessionRoleApplication?.[0]
  if (application?.UISceneConfigurationName !== "Default Configuration" ||
    application.UISceneDelegateClassName !== "elaborating.SceneDelegate") {
    throw new Error("The scene configuration cannot restore build 4 windows.")
  }
  if (manifest?.UIApplicationSupportsMultipleScenes !== true) throw new Error("Missing iPad window support.")
}

export function checkSignature(info: Record<string, unknown>, signature: Record<string, unknown>) {
  if (info.CFBundleIdentifier !== bundle || signature["application-identifier"] !== appID ||
    signature["com.apple.developer.team-identifier"] !== team) throw new Error("Check the application ID and team.")
  if (info.WorkspaceHost !== domain || info.WorkspacePort !== "443" || info.AuthHost !== new URL(hostedAuthOrigin).hostname ||
    JSON.stringify(info.WKAppBoundDomains) !== JSON.stringify([domain])) throw new Error("The upgrade would change the workspace or account origin.")
  const schemes = (info.CFBundleURLTypes as {CFBundleURLSchemes?: string[]}[] | undefined)?.flatMap(type => type.CFBundleURLSchemes ?? [])
  if (schemes?.length !== 1 || schemes[0] !== "elaborating") throw new Error("Incorrect workspace link scheme.")
  if (!info.CFBundleShortVersionString || !info.CFBundleVersion) throw new Error("Missing version or build number.")
  const domains = signature["com.apple.developer.associated-domains"]
  for (const entry of ["applinks:" + domain, "webcredentials:" + domain, "webcredentials:" + relyingParty]) {
    if (!Array.isArray(domains) || !domains.includes(entry)) throw new Error("Missing signed entitlement for " + entry)
  }
}

function checkArchive(archive: string) {
  const products = join(archive, "Products", "Applications")
  const applications = readdirSync(products).filter(name => name.endsWith(".app"))
  if (applications.length !== 1) throw new Error("Expected one application in an Xcode archive.")
  const app = join(products, applications[0])
  if (["Guest.bundle", "main.jsbundle", "EXConstants.bundle"].some(file => existsSync(join(app, file))) ||
    !existsSync(join(app, "Workspace.js"))) throw new Error("Unexpected test, legacy or missing editor resources.")
  const scratch = mkdtempSync(join(tmpdir(), "elaborating-signature-"))
  try {
    const der = join(scratch, "entitlements.der")
    const xml = join(scratch, "entitlements.plist")
    execFileSync("codesign", ["--verify", "--deep", "--strict", app])
    execFileSync("codesign", ["-d", "--entitlements", der, "--der", app])
    execFileSync("derq", ["query", "-i", der, "--xml", "-o", xml])
    const plist = (file: string) => JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }))
    const info = plist(join(app, "Info.plist"))
    checkSignature(info, plist(xml))
    checkScenes(info)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function read(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error("Could not check " + url)
  return response
}

async function checkHost() {
  for (const host of new Set([domain, relyingParty])) {
    const response = await read("https://" + host + "/.well-known/apple-app-site-association")
    const record = await response.json() as {
      webcredentials?: { apps: string[] }
      applinks?: { details: { appIDs: string[], components: { "/": string, exclude?: boolean }[] }[] }
    }
    if (!record.webcredentials?.apps.includes(appID)) throw new Error("No credential association on " + host)
    if (host === domain) {
      const routes = record.applinks?.details.find(entry => entry.appIDs.includes(appID))?.components
      for (const path of ["/projects/*", "/s/*", "/sign-in", "/update-password"]) {
        if (!routes?.some(entry => !entry.exclude && entry["/"] === path)) throw new Error("Missing app link for " + path)
      }
    }
  }
  checkWorkbench(await (await read(workspace + "/")).text())
}

if (import.meta.main) {
  const [archive, extra] = Bun.argv.slice(2)
  if (!archive || extra) throw new Error("Pass --host-only or a signed .xcarchive path.")
  if (archive !== "--host-only") checkArchive(archive)
  await checkHost()
  console.log(archive === "--host-only" ? "Hosted workbench and app associations passed." : "Archive and host passed.")
}
