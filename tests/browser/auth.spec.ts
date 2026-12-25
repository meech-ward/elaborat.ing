import AxeBuilder from "./axe.ts"
import { expect, test } from "./fixtures.ts"
import { emailTokenHash, fakeSupabase, otpCode, person as user, signedIn, SUPABASE } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { navigationScript } from "../../mobile/src/navigation"

// Sign-in and an agent's consent request, against the stand-in Supabase in
// fake-supabase.ts (the build points at it through `.env.browser-test`).

const fakeAuth = async (page: import("@playwright/test").Page, decision?: { redirect: string }) =>
  (await fakeSupabase(page, { consentRedirect: decision?.redirect })).requests

/** Sign in with the password, the sign-in card's other option. */
async function signInWithPassword(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Use a password instead" }).click()
  await page.getByLabel("Email", { exact: true }).fill(user.email)
  await page.getByLabel("Password", { exact: true }).fill("a password")
  await page.getByRole("button", { name: "Sign in" }).click()
}

test("the sign-in page offers an emailed link, and a password instead, with no accessibility problems", async ({ page }) => {
  await fakeAuth(page)
  await page.goto(new URL("sign-in", APP_URL).href)
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible()
  await page.getByRole("button", { name: "Use a password instead" }).click()
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible()
  const results = await new AxeBuilder({ page }).analyze()
  expect(results.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
})

for (const [choice, button] of [
  ["approve", "Allow access"],
  ["deny", "Deny"],
] as const) {
  test(`an agent's request sends a signed-out person to sign in, then back to ${choice} it`, async ({ page }) => {
    const back = `https://claude.ai/api/mcp/auth_callback?result=${choice}`
    const seen = await fakeAuth(page, { redirect: back })
    await page.route("https://claude.ai/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Back at the agent</title>" }))

    await page.goto(new URL("oauth/consent?authorization_id=auth-123", APP_URL).href)
    await expect(page).toHaveURL(new URL("sign-in?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dauth-123", APP_URL).href)
    await signInWithPassword(page)

    await expect(page).toHaveURL(new URL("oauth/consent?authorization_id=auth-123", APP_URL).href)
    await expect(page.getByText("Authorize Claude")).toBeVisible()
    await expect(page.getByRole("main").getByText(user.email)).toBeVisible()
    await page.getByRole("button", { name: button }).click()
    await expect(page).toHaveURL(back)
    const consent = seen.find((request) => new URL(request.url()).pathname.endsWith("/consent"))
    expect(consent?.method()).toBe("POST")
    expect(consent?.postDataJSON()).toMatchObject({ action: choice })
  })
}

test("an emailed sign-in link is asked for, returning to the page that needed it", async ({ page }) => {
  const seen = await fakeAuth(page)
  await page.goto(new URL("sign-in?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dauth-123", APP_URL).href)
  await page.getByLabel("Email", { exact: true }).last().fill(user.email)
  await page.getByRole("button", { name: "Email me a sign-in link" }).click()
  await expect(page.getByRole("status")).toContainText(`Check ${user.email}`)
  const otp = seen.find((request) => new URL(request.url()).pathname.endsWith("/otp"))
  expect(otp?.postDataJSON()).toMatchObject({ email: user.email })
  expect(new URL(otp!.url()).searchParams.get("redirect_to")).toBe(new URL("sign-in?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dauth-123", APP_URL).href)
})

const consentNext = "sign-in?next=%2Foauth%2Fconsent%3Fauthorization_id%3Dauth-123"

test("a direct email link verifies once, removes its credential and continues in the app", { tag: "@mobile-parity" }, async ({ page }) => {
  const seen = await fakeAuth(page)
  const fragment = new URLSearchParams({ token_hash: emailTokenHash, type: "email", redirect_to: new URL(consentNext, APP_URL).href })
  await page.goto(new URL(`sign-in#${fragment}`, APP_URL).href)
  await expect(page).toHaveURL(new URL("oauth/consent?authorization_id=auth-123", APP_URL).href)
  await expect(page.getByText("Authorize Claude")).toBeVisible()
  const verification = seen.filter(request => new URL(request.url()).pathname.endsWith("/verify"))
  expect(verification).toHaveLength(1)
  expect(verification[0]!.postDataJSON()).toMatchObject({ token_hash: emailTokenHash, type: "email" })
  expect(seen.every(request => !request.url().includes(emailTokenHash))).toBe(true)
})

test("an expired email link still permits a fresh password sign-in", { tag: "@mobile-parity" }, async ({ page, appErrors }) => {
  appErrors.expect("This sign-in link has expired")
  await fakeAuth(page)
  await page.goto(new URL(`${consentNext}#token_hash=expired-email-token-hash-123456&type=email`, APP_URL).href)
  await expect(page.getByRole("alert")).toContainText("This sign-in link has expired")
  expect(new URL(page.url()).hash).toBe("")
  await signInWithPassword(page)
  await expect(page).toHaveURL(new URL("oauth/consent?authorization_id=auth-123", APP_URL).href)
  await expect(page.getByText("Authorize Claude")).toBeVisible()
})

test("a warm email link verifies while the installed app is already waiting at sign-in", { tag: "@mobile-parity" }, async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: navigator.userAgent + " ElaboratingMobile/1" })
  })
  const seen = await fakeAuth(page)
  await page.goto(new URL("sign-in", APP_URL).href)
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible()
  const fragment = new URLSearchParams({ token_hash: emailTokenHash, type: "email", redirect_to: new URL(consentNext, APP_URL).href })
  await page.evaluate(navigationScript(new URL(APP_URL).origin, { action: "open", url: new URL(`sign-in#${fragment}`, APP_URL).href }))
  await expect(page.getByText("Authorize Claude")).toBeVisible()
  expect(new URL(page.url()).hash).toBe("")
  expect(seen.filter(request => new URL(request.url()).pathname.endsWith("/verify"))).toHaveLength(1)
})

/** Ask for the emailed link and code, on the sign-in page that `next` leads back from. */
async function emailMe(page: import("@playwright/test").Page) {
  await page.getByLabel("Email", { exact: true }).last().fill(user.email)
  await page.getByRole("button", { name: "Email me a sign-in link" }).click()
  await expect(page.getByRole("status")).toContainText(`Check ${user.email}`)
}

test("the emailed code signs in and continues to the page that needed it", { tag: "@mobile-parity" }, async ({ page }) => {
  const seen = await fakeAuth(page)
  await page.goto(new URL(consentNext, APP_URL).href)
  await emailMe(page)
  await page.getByLabel("Code from the email").fill(otpCode)
  await page.getByRole("button", { name: "Sign in with the code" }).click()

  await expect(page).toHaveURL(new URL("oauth/consent?authorization_id=auth-123", APP_URL).href)
  await expect(page.getByText("Authorize Claude")).toBeVisible()
  const verify = seen.find((request) => new URL(request.url()).pathname.endsWith("/verify"))
  expect(verify?.postDataJSON()).toMatchObject({ email: user.email, token: otpCode, type: "email" })
})

test("a wrong code says so, and the person can send a new one or try again", async ({ page, appErrors }) => {
  appErrors.expect("That code did not work (Token has expired or is invalid).")
  const seen = await fakeAuth(page)
  await page.goto(new URL(consentNext, APP_URL).href)
  await emailMe(page)
  await page.getByLabel("Code from the email").fill("000000")
  await page.getByRole("button", { name: "Sign in with the code" }).click()
  await expect(page.getByRole("alert")).toHaveText(
    "That code did not work (Token has expired or is invalid). Check it and try again, or send a new one.",
  )
  await expect(page).toHaveURL(new URL(consentNext, APP_URL).href)

  await page.getByRole("button", { name: "Send a new link and code" }).click()
  await expect(page.getByRole("status")).toHaveText(`Sent a new link and code to ${user.email}.`)
  expect(seen.filter((request) => new URL(request.url()).pathname.endsWith("/otp"))).toHaveLength(2)

  await page.getByLabel("Code from the email").fill(otpCode)
  await page.getByRole("button", { name: "Sign in with the code" }).click()
  await expect(page).toHaveURL(new URL("oauth/consent?authorization_id=auth-123", APP_URL).href)
})

test("a provider Auth has on gets a button that starts its sign-in, returning to the page that needed it", async ({ page }) => {
  await fakeSupabase(page, { providers: { github: true } })
  await page.goto(new URL(consentNext, APP_URL).href)
  await page.getByRole("button", { name: "Continue with GitHub" }).click()
  await expect(page).toHaveTitle("Provider sign-in")
  const authorize = new URL(page.url())
  expect(`${authorize.origin}${authorize.pathname}`).toBe(`${SUPABASE}/auth/v1/authorize`)
  expect(authorize.searchParams.get("provider")).toBe("github")
  expect(authorize.searchParams.get("redirect_to")).toBe(new URL(consentNext, APP_URL).href)
})

test("back from a provider that refused, the page says sign-in did not finish and drops the provider's words", async ({ page, appErrors }) => {
  await fakeSupabase(page, { providers: { github: true } })
  appErrors.expect("Sign-in didn’t finish. Try again or choose another method.")
  await page.goto(new URL("sign-in?next=%2Fsearch#error=access_denied&error_description=Words+from+elsewhere", APP_URL).href)
  await expect(page.getByRole("alert")).toHaveText("Sign-in didn’t finish. Try again or choose another method.")
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible()
  await expect(page.getByText("Words from elsewhere")).toHaveCount(0)
  await expect(page).toHaveURL(new URL("sign-in?next=%2Fsearch", APP_URL).href)
})

test("with GitHub and Google off, no provider buttons show", async ({ page }) => {
  await fakeAuth(page)
  const settings = page.waitForResponse((response) => response.url().endsWith("/auth/v1/settings"))
  await page.goto(new URL("sign-in", APP_URL).href)
  await settings
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible()
  await expect(page.getByRole("button", { name: /^Continue with/ })).toHaveCount(0)
})

for (const width of [1280, 390]) {
  test(`at ${width}px, the sign-in page with providers and the code step has no accessibility problems`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await fakeSupabase(page, { providers: { github: true, google: true } })
    await page.goto(new URL("sign-in", APP_URL).href)
    await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible()
    const check = async () => {
      const results = await new AxeBuilder({ page }).analyze()
      expect(results.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    }
    await check()
    await emailMe(page)
    await expect(page.getByLabel("Code from the email")).toBeVisible()
    await check()
  })
}

test("a consent page without a request says so", async ({ page, appErrors }) => {
  appErrors.expect("This page needs an authorization_id.")
  await fakeAuth(page)
  await page.goto(new URL("oauth/consent", APP_URL).href)
  await expect(page.getByRole("alert")).toContainText("authorization_id")
})

test("the home page shows who is signed in, and signing out forgets the account on this device", async ({ page }) => {
  const seen = await fakeAuth(page)
  await page.goto(new URL("sign-in", APP_URL).href)
  await signInWithPassword(page)

  await expect(page).toHaveURL(APP_URL)
  await expect(page.getByText(`Signed in as ${user.email}`)).toBeVisible()
  const remembered = () => page.evaluate(() => localStorage.getItem("elaborating.offline-account.v1"))
  expect(JSON.parse((await remembered())!)).toMatchObject({ userId: user.id, email: user.email })

  // Sign out is in the account's menu, which the account in the top bar opens.
  await page.getByRole("banner").getByRole("button", { name: `Signed in as ${user.email}` }).click()
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Settings", "Connected agents", "Sign out"])
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await expect(page.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible()
  expect(await remembered()).toBeNull()
  // Only this device is signed out: the person's other ones stay signed in.
  const signedOut = seen.map((request) => new URL(request.url())).filter((url) => url.pathname.endsWith("/logout"))
  expect(signedOut.map((url) => url.searchParams.get("scope"))).toEqual(["local"])
})

test("the signed-out home offers Sign in, Start writing and sign up, and Sign in leads to the sign-in page", async ({ page }) => {
  await fakeAuth(page)
  await page.goto(APP_URL)
  const banner = page.getByRole("banner")
  await expect(banner.getByRole("button", { name: /^Signed in as/ })).toHaveCount(0)
  await expect(banner.getByRole("link", { name: "Start writing" })).toHaveAttribute("href", "/projects/6c0ca1a0-0000-4000-8000-000000000001")
  await expect(page.getByRole("main").getByRole("link", { name: "sign up" })).toHaveAttribute("href", "/sign-up")
  await banner.getByRole("link", { name: "Sign in" }).click()
  await expect(page).toHaveURL(new URL("sign-in", APP_URL).href)
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible()
})

for (const scheme of ["light", "dark"] as const) {
  for (const width of [1280, 390]) {
    test(`in Supabase Green ${scheme} at ${width}px, the home, sign-in and consent pages fit and axe finds nothing`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.emulateMedia({ colorScheme: scheme })
      const fake = await fakeSupabase(page, { providers: { github: true } })
      await fake.server.remote(user.id).createProject(crypto.randomUUID(), "Notes")
      const check = async () => {
        expect(await page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.scheme])).toEqual(["supabase-green", scheme])
        const results = await new AxeBuilder({ page }).analyze()
        expect(results.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      }

      await page.goto(APP_URL)
      await expect(page.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible()
      await check()
      await page.goto(new URL("sign-in", APP_URL).href)
      await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible()
      await check()

      await signedIn(page)
      await page.goto(APP_URL)
      await expect(page.getByRole("link", { name: "Notes" })).toBeVisible()
      await check()
      await page.goto(new URL("oauth/consent?authorization_id=auth-123", APP_URL).href)
      await expect(page.getByText("Authorize Claude")).toBeVisible()
      await check()
    })
  }
}
