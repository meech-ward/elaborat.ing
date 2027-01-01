import { spawnSync } from "node:child_process"
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { passkeyDomain } from "../src/passkeyDomain"

export function releaseMode(args: string[]) {
  if (args.length === 0) return "upload"
  if (args.length === 1 && args[0] === "--check") return "check"
  if (args.length === 1 && args[0] === "--archive-only") return "archive"
  throw new Error("Usage: bun run ios:testflight [--check | --archive-only]")
}

function run(args: string[], cwd: string, log?: number, capture = false) {
  const result = spawnSync(args[0], args.slice(1), {
    cwd, encoding: "utf8", stdio: ["ignore", capture ? "pipe" : (log ?? "ignore"), log ?? "ignore"],
    env: releaseEnvironment(process.env, args[0] === "bun" && args[1] === "install"),
  })
  if (result.error || result.status !== 0) throw new Error(`${args[0]} ${args[1]} failed. ${result.error?.message ?? `Exit code ${result.status}.`}`)
  return capture ? result.stdout : ""
}

export function releaseEnvironment(input: Record<string, string | undefined>, installing = false) {
  const env: NodeJS.ProcessEnv = { CI: "1", EXPO_NO_DOTENV: "1", NODE_ENV: installing ? "development" : "production" }
  // Pass the local toolchain, language and Xcode account's home through. Release config comes from the commit.
  for (const key of ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG", "DEVELOPER_DIR", "GEM_HOME", "GEM_PATH", "BUN_INSTALL"]) {
    const value = input[key]
    if (value) env[key] = value
  }
  for (const [key, value] of Object.entries(input)) if (key.startsWith("LC_") && value) env[key] = value
  return env
}

export function cleanRevision(root: string) {
  const changes = run(["git", "status", "--porcelain", "--untracked-files=no"], root, undefined, true)
  if (changes) throw new Error("Commit or set aside tracked changes before releasing.")
  return run(["git", "rev-parse", "--verify", "HEAD^{commit}"], root, undefined, true).trim()
}

export function releaseTeam(value?: string) {
  const team = value ?? "7GT6EK8D4J"
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error("ELABORATING_IOS_TEAM_ID must contain a ten-character Apple team ID.")
  return team
}

type Target = { bundle: string, team: string, workspaceOrigin: string, authOrigin: string | null }

export function verifyApp(info: Record<string, unknown>, entitlements: Record<string, unknown>, extra: Record<string, unknown>, jsBytes: number, target: Target) {
  const { bundle, team, workspaceOrigin, authOrigin } = target
  const host = new URL(workspaceOrigin).hostname
  const relyingParty = passkeyDomain(workspaceOrigin, authOrigin)
  for (const value of [workspaceOrigin, authOrigin]) {
    if (value !== null && (new URL(value).protocol !== "https:" || new URL(value).origin !== value)) throw new Error("Expected a public HTTPS origin.")
  }
  if (extra.workspaceOrigin !== workspaceOrigin || (extra.authOrigin ?? null) !== authOrigin) throw new Error("The embedded workspace or auth origin does not match.")
  if (extra.passkeyDomain !== undefined && extra.passkeyDomain !== relyingParty) throw new Error("The embedded passkey domain does not match Auth.")
  if (info.CFBundleIdentifier !== bundle || entitlements["com.apple.developer.team-identifier"] !== team ||
      entitlements["application-identifier"] !== `${team}.${bundle}`) throw new Error("The archived bundle or signing team does not match.")
  const domains = entitlements["com.apple.developer.associated-domains"]
  if (!Array.isArray(domains) || !["applinks", "webcredentials"].every(kind => domains.includes(`${kind}:${host}`))) {
    throw new Error("The signed app is missing its associated domains.")
  }
  if (!domains.includes(`webcredentials:${relyingParty}`)) throw new Error("The signed app is missing its passkey relying-party domain.")
  if (!Array.isArray(info.WKAppBoundDomains) || !info.WKAppBoundDomains.includes(host)) throw new Error("The app lacks its workbench domain.")
  if (jsBytes <= 0) throw new Error("The Release app has no bundled JavaScript.")
  if (typeof info.CFBundleShortVersionString !== "string" || !info.CFBundleShortVersionString ||
      typeof info.CFBundleVersion !== "string" || !info.CFBundleVersion) throw new Error("The archived app is missing its version or build number.")
  return { ...target, version: info.CFBundleShortVersionString, archiveBuild: info.CFBundleVersion }
}

export function uploadOptions(team: string) {
  return { method: "app-store-connect", destination: "upload", signingStyle: "automatic", teamID: team, manageAppVersionAndBuildNumber: true }
}

export function verifyArchive(archive: string, target: Target, scratch: string, log?: number) {
  const apps = join(archive, "Products", "Applications")
  const names = readdirSync(apps).filter(name => name.endsWith(".app"))
  if (names.length !== 1) throw new Error("Expected one archived application.")
  const app = join(apps, names[0])
  run(["codesign", "--verify", "--deep", "--strict", app], scratch, log)
  const plist = (file: string) => JSON.parse(run(["plutil", "-convert", "json", "-o", "-", file], scratch, log, true))
  // Xcode signs modern iOS entitlements as DER. Ask Apple's tools for the signed values.
  const der = join(scratch, "entitlements.der")
  const xml = join(scratch, "entitlements.plist")
  run(["codesign", "-d", "--entitlements", der, "--der", app], scratch, log)
  run(["derq", "query", "-i", der, "--xml", "-o", xml], scratch, log)
  const { extra } = JSON.parse(readFileSync(join(app, "EXConstants.bundle", "app.config"), "utf8"))
  return verifyApp(plist(join(app, "Info.plist")), plist(xml), extra, statSync(join(app, "main.jsbundle")).size, target)
}

function release(args: string[]) {
  const mode = releaseMode(args)
  const team = releaseTeam(process.env.ELABORATING_IOS_TEAM_ID)
  const root = run(["git", "rev-parse", "--show-toplevel"], process.cwd(), undefined, true).trim()
  const commit = cleanRevision(root)
  if (process.platform !== "darwin") throw new Error("A Mac with Xcode and CocoaPods is required.")
  if (!process.env.DEVELOPER_DIR && existsSync("/Applications/Xcode.app/Contents/Developer")) {
    process.env.DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer"
  }
  const xcode = run(["xcodebuild", "-version"], root, undefined, true).trim().split("\n")[0]
  run(["xcrun", "--sdk", "iphoneos", "--show-sdk-path"], root)
  run(["pod", "--version"], root)
  if (!/^v24\./.test(run(["node", "--version"], root, undefined, true))) throw new Error("Use Node 24 for this release.")
  const mobile = join(root, "mobile")
  const { packageManager } = JSON.parse(readFileSync(join(mobile, "package.json"), "utf8"))
  if (packageManager !== `bun@${Bun.version}`) throw new Error(`Use ${packageManager} for this release.`)
  console.log(`${xcode} · ${commit} · team ${team}`)
  if (mode === "check") return

  // Build only committed mobile and shared sources. Existing native projects and local environment files stay outside the archive.
  process.umask(0o077)
  const releases = join(mobile, "build", "testflight")
  mkdirSync(releases, { recursive: true })
  const output = mkdtempSync(join(releases, `${new Date().toISOString().slice(0, 10)}-${commit.slice(0, 8)}-`))
  console.log(`Release files and private log: ${output}`)
  const log = openSync(join(output, "release.log"), "wx", 0o600)
  const scratch = mkdtempSync(join(tmpdir(), "elaborating-testflight-"))
  try {
    const source = join(scratch, "mobile")
    const tar = join(scratch, "source.tar")
    run(["git", "archive", "--format=tar", "-o", tar, commit, "mobile", "shared"], root, log)
    run(["tar", "-xf", tar], scratch, log)
    run(["bun", "install", "--frozen-lockfile"], source, log)
    const config = JSON.parse(run(["bunx", "--no-install", "expo", "config", "--type", "public", "--json"], source, log, true))
    const bundle = config.ios?.bundleIdentifier
    if (typeof bundle !== "string" || !bundle) throw new Error("Expo has no iOS bundle identifier.")
    const target = { bundle, team, workspaceOrigin: config.extra.workspaceOrigin, authOrigin: config.extra.authOrigin ?? null }
    run(["bunx", "--no-install", "expo", "prebuild", "--platform", "ios", "--no-install"], source, log)
    run(["pod", "install", "--project-directory=ios"], source, log)
    const archive = join(output, "elaborating.xcarchive")
    run(["xcodebuild", "-quiet", "-hideShellScriptEnvironment", "-workspace", "ios/elaborating.xcworkspace", "-scheme", "elaborating",
      "-configuration", "Release", "-destination", "generic/platform=iOS", "-derivedDataPath", join(scratch, "DerivedData"),
      "-archivePath", archive, "-allowProvisioningUpdates", `DEVELOPMENT_TEAM=${team}`, "CODE_SIGN_STYLE=Automatic", "archive"], source, log)
    const identity = verifyArchive(archive, target, scratch, log)
    const receipt = (status: "archived" | "uploaded") => writeFileSync(join(output, "receipt.json"),
      JSON.stringify({ commit, ...identity, xcode, status, at: new Date().toISOString() }, null, 2) + "\n")
    receipt("archived")
    if (mode === "archive") return

    const options = join(scratch, "ExportOptions.plist")
    writeFileSync(options, JSON.stringify(uploadOptions(team)))
    run(["plutil", "-convert", "xml1", options], source, log)
    run(["xcodebuild", "-exportArchive", "-archivePath", archive, "-exportPath", join(output, "export"),
      "-exportOptionsPlist", options, "-allowProvisioningUpdates"], source, log)
    receipt("uploaded")
    console.log("Upload accepted. Check TestFlight for the processed build number.")
  } finally {
    closeSync(log)
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try { release(process.argv.slice(2)) } catch (error) {
    console.error(error instanceof Error ? error.message : "TestFlight release failed.")
    process.exitCode = 1
  }
}
