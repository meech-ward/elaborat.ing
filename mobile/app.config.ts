import type { ExpoConfig } from "expo/config"
import { AndroidConfig, withAndroidManifest, withStringsXml } from "expo/config-plugins"
import { hostedAuthOrigin, passkeyDomain } from "./src/passkeyDomain.ts"

const workspace = new URL(process.env.ELABORATING_MOBILE_ORIGIN || "https://elaborat.ing")
if (workspace.protocol !== "https:" || workspace.href !== workspace.origin + "/") {
  throw new Error("ELABORATING_MOBILE_ORIGIN must be an HTTPS origin without a path or credentials.")
}
const identifier = "ing.elaborat.mobile"
const linkHost = { scheme: "https", host: workspace.hostname, ...(workspace.port ? { port: workspace.port } : {}) }
const authOrigin = process.env.ELABORATING_MOBILE_AUTH_ORIGIN ||
  (workspace.origin === "https://elaborat.ing" ? hostedAuthOrigin : undefined)
if (authOrigin && (new URL(authOrigin).protocol !== "https:" || new URL(authOrigin).origin !== authOrigin)) {
  throw new Error("ELABORATING_MOBILE_AUTH_ORIGIN must be the HTTPS origin of the workbench's Supabase project.")
}
const relyingParty = passkeyDomain(workspace.origin, authOrigin)
const credentialDomains = [...new Set([workspace.hostname, relyingParty])]
const config: ExpoConfig = {
  name: "elaborat.ing",
  slug: "elaborating-mobile",
  scheme: "elaborating",
  version: "0.2.0",
  icon: "./assets/icon.png",
  platforms: ["ios", "android"],
  ios: {
    bundleIdentifier: identifier,
    userInterfaceStyle: "automatic",
    supportsTablet: true,
    associatedDomains: [`applinks:${workspace.hostname}`, ...credentialDomains.map(domain => `webcredentials:${domain}`)],
    infoPlist: {
      // The owner's declaration for build 1. Reassess when adding cryptography.
      ITSAppUsesNonExemptEncryption: false,
      WKAppBoundDomains: [workspace.hostname],
      NSCameraUsageDescription: "Take a photo to add it to your project.",
      NSPhotoLibraryUsageDescription: "Choose a photo to add it to your project.",
    },
  },
  android: {
    package: identifier,
    intentFilters: [{
      action: "VIEW",
      autoVerify: true,
      category: ["BROWSABLE", "DEFAULT"],
      data: [
        ...["/projects/", "/s/"].map(pathPrefix => ({ ...linkHost, pathPrefix })),
        ...["/sign-in", "/update-password"].map(path => ({ ...linkHost, path })),
      ],
    }],
  },
  extra: { workspaceOrigin: workspace.origin, authOrigin, passkeyDomain: relyingParty },
}

// Credential Manager reads the association for this build's relying-party domain.
const withCredentialManifest = withAndroidManifest(config, mod => {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults)
  AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, "asset_statements", "@string/asset_statements", "resource")
  return mod
})
export default withStringsXml(withCredentialManifest, mod => {
  const statement = JSON.stringify([{ include: `https://${relyingParty}/.well-known/assetlinks.json` }])
  mod.modResults = AndroidConfig.Strings.setStringItem([{
    $: { name: "asset_statements", translatable: "false" },
    _: statement.replaceAll('"', '\\"'),
  }], mod.modResults)
  return mod
})
