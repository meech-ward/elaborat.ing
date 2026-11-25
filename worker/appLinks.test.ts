import { expect, test } from "bun:test"
import { handle } from "./index"

const site = "https://site.test/.well-known/"
const apple = site + "apple-app-site-association"
const android = site + "assetlinks.json"
const config = {
  ASSETS: { fetch: async () => new Response("web app") },
  MOBILE_APPLE_APP_ID: "ABCDE12345.ing.elaborat.mobile",
  MOBILE_ANDROID_CERT_FINGERPRINTS: Array(32).fill("ab").join(":"),
}

test("serves the signed Apple app and only the supported content and account routes", async () => {
  const response = await handle(new Request(apple), config)
  expect(response.status).toBe(200)
  expect(response.headers.get("Content-Type")).toBe("application/json")
  expect(await response.json()).toEqual({
    applinks: { details: [{ appIDs: [config.MOBILE_APPLE_APP_ID], components: [
      { "/": "/projects/*" }, { "/": "/s/*" }, { "/": "/sign-in" }, { "/": "/update-password" },
    ] }] },
    webcredentials: { apps: [config.MOBILE_APPLE_APP_ID] },
  })
})

test("Android accepts multiple configured signing fingerprints and a self-hosted package", async () => {
  const other = Array(32).fill("CD").join(":")
  const fingerprints = config.MOBILE_ANDROID_CERT_FINGERPRINTS + ", " + other
  const override = { ...config, MOBILE_ANDROID_CERT_FINGERPRINTS: fingerprints, MOBILE_ANDROID_PACKAGE: "org.example.mobile" }
  const response = await handle(new Request(android), override)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual([{
    relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
    target: { namespace: "android_app", package_name: "org.example.mobile", sha256_cert_fingerprints: [config.MOBILE_ANDROID_CERT_FINGERPRINTS.toUpperCase(), other] },
  }])
})

test("association endpoints fail closed when unconfigured and honor HEAD", async () => {
  for (const url of [apple, android]) {
    const empty = await handle(new Request(url), { ASSETS: config.ASSETS })
    expect(empty.status).toBe(404)
    expect(empty.headers.get("Cache-Control")).toBe("no-store")
    expect((await handle(new Request(url, { method: "POST" }), config)).status).toBe(405)
    const head = await handle(new Request(url, { method: "HEAD" }), config)
    expect(head.status).toBe(200)
    expect(await head.text()).toBe("")
  }
  expect((await handle(new Request(apple), { ...config, MOBILE_APPLE_APP_ID: "ing.elaborat.mobile" })).status).toBe(404)
  expect((await handle(new Request(android), { ...config, MOBILE_ANDROID_CERT_FINGERPRINTS: "AB:CD" })).status).toBe(404)
  expect(await (await handle(new Request(apple + ".json"), config)).text()).toBe("web app")
})
