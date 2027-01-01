import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod/mini"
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
  if (info.PublicWorkspaceHost !== "elaborat.ing") throw new Error("Check the public sharing host.")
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

type Plist = Record<string, unknown>

function plist(file: string): Plist {
  return JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }))
}

// A version and build number can be shared by several local archives.
export function checkCandidate(info: Plist, bridge: Buffer) {
  const config = readFileSync(new URL("../Configuration/App.xcconfig", import.meta.url), "utf8")
  const version = /^MARKETING_VERSION\s*=\s*(\S+)/m.exec(config)?.[1]
  const build = /^CURRENT_PROJECT_VERSION\s*=\s*(\S+)/m.exec(config)?.[1]
  if (!version || !build || info.CFBundleShortVersionString !== version || info.CFBundleVersion !== build) {
    throw new Error("The candidate version or build differs from App.xcconfig.")
  }
  if (!bridge.equals(readFileSync(new URL("../App/Workspace.js", import.meta.url)))) {
    throw new Error("The candidate does not contain this checkout's Workspace.js. Check the archive revision.")
  }
}

export function checkDistribution(signature: Plist, grants: Plist, expiry: string) {
  if (signature["get-task-allow"] === true || grants["get-task-allow"] === true) {
    throw new Error("This export permits debugging. Select an App Store Connect export.")
  }
  if (grants["application-identifier"] !== appID || grants["beta-reports-active"] !== true) {
    throw new Error("The export lacks an App Store profile for this app.")
  }
  if (!(Date.parse(expiry) > Date.now())) throw new Error("The App Store profile has no valid expiration date.")
}

function checkProfile(app: string, signature: Plist) {
  const input = execFileSync("security", ["cms", "-D", "-i", join(app, "embedded.mobileprovision")])
  function extract(key: string, format: "raw" | "json") {
    return execFileSync("plutil", ["-extract", key, format, "-o", "-", "-"], { input, encoding: "utf8" }).trim()
  }
  checkDistribution(signature, JSON.parse(extract("Entitlements", "json")), extract("ExpirationDate", "raw"))
}

// Signing changes the executable's signature but preserves the build identifiers.
export function buildIdentifiers(listing: string) {
  const ids = Array.from(listing.matchAll(/^UUID: ([0-9a-f-]{36}) \(([^)]+)\)/gim),
    ([, id, arch]) => arch + " " + id.toLowerCase())
  if (!ids.length) throw new Error("Missing executable build UUID.")
  return ids.sort().join("\n")
}

function checkApp(products: string, scratch: string, archivedUUIDs?: string) {
  const applications = readdirSync(products).filter(name => name.endsWith(".app"))
  if (applications.length !== 1) throw new Error("Expected a single application in " + products)
  const app = join(products, applications[0])
  if (["Guest.bundle", "main.jsbundle", "EXConstants.bundle"].some(file => existsSync(join(app, file))) ||
    !existsSync(join(app, "Workspace.js"))) throw new Error("Unexpected test, legacy or missing editor resources.")
  const der = join(scratch, "entitlements.der")
  const xml = join(scratch, "entitlements.plist")
  execFileSync("codesign", ["--verify", "--deep", "--strict", app])
  execFileSync("codesign", ["-d", "--entitlements", der, "--der", app])
  execFileSync("derq", ["query", "-i", der, "--xml", "-o", xml])
  const info = plist(join(app, "Info.plist"))
  const signature = plist(xml)
  checkSignature(info, signature)
  checkScenes(info)
  checkCandidate(info, readFileSync(join(app, "Workspace.js")))
  const listing = execFileSync("xcrun", ["dwarfdump", "--uuid", join(app, "Elaborating")], { encoding: "utf8" })
  const uuids = buildIdentifiers(listing)
  if (archivedUUIDs) {
    if (uuids !== archivedUUIDs) throw new Error("This IPA does not match the archived executable.")
    checkProfile(app, signature)
  }
  return uuids
}

function checkArchive(archive: string, ipa?: string) {
  const scratch = mkdtempSync(join(tmpdir(), "elaborating-signature-"))
  try {
    const uuids = checkApp(join(archive, "Products", "Applications"), scratch)
    if (ipa) {
      const unpacked = join(scratch, "export")
      execFileSync("ditto", ["-x", "-k", ipa, unpacked])
      const inspection = join(scratch, "inspection")
      mkdirSync(inspection)
      checkApp(join(unpacked, "Payload"), inspection, uuids)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

async function read(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error("HTTP " + response.status)
  return response
}

const association = z.object({
  webcredentials: z.object({ apps: z.array(z.string()) }),
  applinks: z.optional(z.object({
    details: z.array(z.object({
      appIDs: z.array(z.string()),
      components: z.array(z.looseObject({ "/": z.optional(z.string()), exclude: z.optional(z.boolean()) })),
    })),
  })),
})

export function checkAssociation(host: string, record: unknown) {
  const parsed = association.safeParse(record)
  if (!parsed.success || !parsed.data.webcredentials.apps.includes(appID)) {
    throw new Error("No credential association on " + host)
  }
  if (host !== domain) return
  const routes = parsed.data.applinks?.details.find(entry => entry.appIDs.includes(appID))?.components
  // Each callback must work without a particular query or fragment.
  for (const path of ["/projects/*", "/s/*", "/sign-in", "/update-password"]) {
    const entry = routes?.find(rule => rule["/"] === path)
    if (!entry || entry.exclude || "?" in entry || "#" in entry) throw new Error("Missing app link for " + path)
  }
}

export async function checkHost(request = read) {
  for (const host of new Set([domain, relyingParty])) {
    for (const url of [
      "https://" + host + "/.well-known/apple-app-site-association",
      "https://app-site-association.cdn-apple.com/a/v1/" + host,
    ]) {
      try {
        const response = await request(url)
        checkAssociation(host, await response.json())
      } catch (error) {
        throw new Error("Check " + url, { cause: error })
      }
    }
  }
  const url = workspace + "/"
  try {
    const response = await request(url)
    checkWorkbench(await response.text())
  } catch (error) {
    throw new Error("Check " + url, { cause: error })
  }
}

if (import.meta.main) {
  const args = Bun.argv.slice(2)
  const [archive, flag, ipa] = args
  const hostOnly = archive === "--host-only"
  const pairedExport = args.length === 3 && !hostOnly && flag === "--ipa" && ipa
  if (!archive || (args.length !== 1 && !pairedExport)) {
    throw new Error("Pass --host-only or a signed .xcarchive path optionally followed by --ipa <App Store export>.")
  }
  if (!hostOnly) checkArchive(archive, ipa)
  await checkHost()
  if (hostOnly) console.log("Hosted workbench and app associations passed.")
  else if (ipa) console.log("Archive, App Store export and host checks passed. Nothing was uploaded.")
  else console.log("Archive and host passed. Distribution signing was not checked.")
}
