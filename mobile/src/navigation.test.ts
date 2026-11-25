import { expect, test } from "bun:test"
import { oauthReturn } from "./navigation"

const site = "https://notes.example"
const auth = "https://auth.example"
function authorize(at: string, to: string) {
  const url = new URL(at)
  url.searchParams.set("redirect_to", to)
  return url.href
}

test("only the configured provider and exact workbench callback start a native auth session", () => {
  const endpoint = auth + "/auth/v1/authorize"
  expect(oauthReturn(authorize(endpoint, site + "/sign-in?next=%2Fprojects%2Fa"), auth, site)).toBe(site + "/sign-in")
  for (const address of [
    authorize(endpoint, "https://other.example/sign-in"),
    authorize(endpoint, site + "/sign-in-extra"),
    authorize("https://other.example/auth/v1/authorize", site + "/sign-in"),
    authorize("https://name@auth.example/auth/v1/authorize", site + "/sign-in"),
    authorize(auth + "/another/path", site + "/sign-in"),
    "malformed",
  ]) expect(oauthReturn(address, auth, site)).toBeNull()
})
