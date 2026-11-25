import { expect, test } from "./fixtures.ts"
import { frameOf, load, openHarness } from "./rendered-support.ts"
import { SANDBOX_URL } from "./urls.ts"

// The note frame's page on a sandbox domain (docs/architecture.md, Component
// isolation): the harness loads it from a second origin, served through the
// sandbox domain's Worker (tests/browser/sandbox-server.ts). When that page
// cannot load, the note renders in the srcdoc frame instead.

// As in rendered.spec.ts: Playwright's service worker blocking throws inside
// the sandboxed frame, and the harness registers no worker.
test.use({ serviceWorkers: "allow" })

const FRAME = 'iframe[title="Isolated document preview"]'
const SANDBOX = new URL(SANDBOX_URL).origin

test("a cached srcdoc connects when it announces readiness before passive mount effects", async ({ page }) => {
  await openHarness(page)
  // A second editor can mount its iframe immediately from the cached srcdoc module.
  await load(page, "# First note\n\nPreviews are ready.\n", "md", "Previews are ready.")

  const origin = await page.evaluate(() => new Promise<string>(resolve => {
    window.addEventListener("rendered-harness-document-mounted", () => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe[title="Isolated document preview"]')!
      const host: EventTarget = window
      const add = host.addEventListener
      const afterReady: (() => void)[] = []
      let posts = 0
      window.addEventListener("message", event => {
        if (event.source !== frame.contentWindow || event.data?.kind !== "ready") return
        frame.dataset.readyPosts = String(++posts)
        if (posts !== 1) return
        // Deliver the genuine child post before releasing registrations from later effects.
        setTimeout(() => {
          host.addEventListener = add
          for (const register of afterReady) register()
          resolve(event.origin)
        }, 0)
      })
      host.addEventListener = function (...args) {
        if (args[0] === "message") afterReady.push(() => add.apply(this, args))
        else add.apply(this, args)
      }
    }, { once: true })
    window.renderedHarness.load("# Second note\n\nOpened from the cache.\n", "md")
  }))

  expect(origin).toBe("null")
  await expect(frameOf(page).getByRole("heading", { name: "Second note" })).toBeVisible()
  await expect(frameOf(page).locator(".ProseMirror")).toHaveAttribute("contenteditable", "true")
  await expect(page.locator(FRAME)).toHaveAttribute("data-ready-posts", "1")
})

const chartNote = `# Orders

Fruit this week.

<ChartContainer config={{ apples: { label: "Apples", color: "rgb(200, 60, 40)" }, pears: { label: "Pears", color: "rgb(60, 160, 60)" } }} aria-label="Fruit orders">
  <PieChart>
    <Pie data={[{ fruit: "apples", orders: 40 }, { fruit: "pears", orders: 35 }]} dataKey="orders" nameKey="fruit" isAnimationActive={false}>
      <Cell fill="var(--color-apples)" />
      <Cell fill="var(--color-pears)" />
    </Pie>
  </PieChart>
</ChartContainer>

\`\`\`js
const total = 40 + 35
\`\`\`
`

const localFormNote = `import { useState } from 'react'

export const LocalGreeting = () => {
  const [greeting, setGreeting] = useState('No greeting yet')
  return <form onSubmit={event => {
    event.preventDefault()
    setGreeting('Hello, ' + new FormData(event.currentTarget).get('name'))
  }}>
    <label>Your name <input name="name" required /></label>
    <button type="submit">Show greeting</button>
    <p role="status">{greeting}</p>
  </form>
}

# Local form

This form only changes its own state.

<LocalGreeting />
`

for (const mode of ['sandbox domain', 'srcdoc'] as const) {
  test(`native component forms in the ${mode} handle clicks and Enter without changing the note`, async ({page}) => {
    const reached: string[] = []
    await page.route('https://form-probe.example/**', route => {
      reached.push(route.request().url())
      return route.fulfill({status: 200, body: 'Unexpected form request'})
    })
    const errors = await openHarness(page, mode === 'srcdoc' ? '' : `?sandbox=${encodeURIComponent(SANDBOX)}`)
    await load(page, localFormNote, 'mdx', 'This form only changes its own state.')
    const frame = frameOf(page)
    await expect(page.locator(FRAME)).toHaveAttribute('sandbox', 'allow-scripts allow-forms')
    await frame.getByRole('textbox', {name: 'Your name'}).fill('Ada')
    await frame.getByRole('button', {name: 'Show greeting'}).click()
    await expect(frame.getByRole('status')).toHaveText('Hello, Ada')
    await frame.getByRole('textbox', {name: 'Your name'}).fill('Grace')
    await frame.getByRole('textbox', {name: 'Your name'}).press('Enter')
    await expect(frame.getByRole('status')).toHaveText('Hello, Grace')
    expect(await page.evaluate(() => window.renderedHarness.source())).toBe(localFormNote)
    expect(reached).toEqual([])
    expect(errors).toEqual([])
  })

  test(`form-action in the ${mode} blocks native and programmatic submissions while the frame stays opaque`, async ({page}) => {
    const reached: string[] = []
    await page.route('https://form-probe.example/**', route => {
      reached.push(route.request().url())
      return route.fulfill({status: 200, contentType: 'text/html', body: '<p>Unexpected form navigation</p>'})
    })
    const errors = await openHarness(page, mode === 'srcdoc' ? '' : `?sandbox=${encodeURIComponent(SANDBOX)}`)
    const note = `# Unhandled form

The browser must not send this form anywhere.

<form aria-label="Network probe" action="https://form-probe.example/initial" method="get">
  <input type="hidden" name="probe" value="sandbox-marker" />
  <button type="submit">Send probe</button>
</form>

<button type="button" onClick={event => {
  try {document.querySelector('form[aria-label="Network probe"]').submit()} catch {}
  event.currentTarget.dataset.attempted = 'submit'
}}>Submit programmatically</button>

<button type="button" onClick={event => {
  try {document.querySelector('form[aria-label="Network probe"]').requestSubmit()} catch {}
  event.currentTarget.dataset.attempted = 'requestSubmit'
}}>Request submit programmatically</button>
`
    await load(page, note, 'mdx', 'The browser must not send this form anywhere.')
    const frame = frameOf(page)
    const initialFrameUrl = await frame.locator('html').evaluate(() => location.href)
    const initialPageUrl = page.url()
    const navigations: string[] = []
    page.on('framenavigated', navigated => {navigations.push(navigated.url())})
    await frame.locator('html').evaluate(() => {
      const state = window as unknown as {formViolations: string[]}
      state.formViolations = []
      document.addEventListener('securitypolicyviolation', event => {
        if (event.effectiveDirective === 'form-action') state.formViolations.push(event.blockedURI)
      })
    })
    let attempts = 0
    for (const method of ['get', 'post'] as const) {
      for (const trigger of ['click', 'submit', 'requestSubmit'] as const) {
        await frame.getByRole('form', {name: 'Network probe'}).evaluate((form, {method, trigger}) => {
          form.setAttribute('method', method)
          form.setAttribute('action', `https://form-probe.example/${method}/${trigger}`)
        }, {method, trigger})
        if (trigger === 'click') await frame.getByRole('button', {name: 'Send probe'}).click()
        else {
          // Run from a real in-page event. Firefox's native blocked-submit
          // exception does not serialize consistently through evaluate. The
          // fixture catches it, marks completion, and must produce a fresh CSP
          // violation below; unrelated errors cannot satisfy that requirement.
          const probe = frame.getByRole('button', {name: trigger === 'submit' ? 'Submit programmatically' : 'Request submit programmatically', exact: true})
          await probe.evaluate(button => button.removeAttribute('data-attempted'))
          await probe.click()
          await expect(probe).toHaveAttribute('data-attempted', trigger)
        }
        attempts++
        // An observed CSP refusal proves each path actually attempted a
        // submission; zero network requests alone could hide a dead button.
        await expect.poll(() => frame.locator('html').evaluate(() =>
          (window as unknown as {formViolations: string[]}).formViolations.length)).toBe(attempts)
      }
    }
    expect(reached).toEqual([])
    expect(navigations).toEqual([])
    expect(await frame.locator('html').evaluate(() => location.href)).toBe(initialFrameUrl)
    expect(page.url()).toBe(initialPageUrl)
    await expect(page.locator(FRAME)).toHaveAttribute('sandbox', 'allow-scripts allow-forms')
    expect(await frame.locator('html').evaluate(() => {
      const blocked = (operation: () => void) => {try {operation(); return false} catch {return true}}
      return {
        parent: blocked(() => {void window.parent.document.title}),
        local: blocked(() => {localStorage.setItem('form-probe', 'blocked')}),
        session: blocked(() => {sessionStorage.setItem('form-probe', 'blocked')}),
      }
    })).toEqual({parent: true, local: true, session: true})
    expect(await page.evaluate(() => window.renderedHarness.source())).toBe(note)
    expect(errors).toEqual([])
  })
}

for (const mode of ['sandbox domain', 'srcdoc'] as const) {
  test(`nested documents in the ${mode} keep opaque origins and block document network access`, async ({page}) => {
    const reached: string[] = []
    await page.route('https://embed-probe.example/**', route => {
      reached.push(route.request().url())
      return route.fulfill({status:200, headers:{'access-control-allow-origin':'*'}, body:'open'})
    })
    await openHarness(page, mode === 'srcdoc' ? '' : `?sandbox=${encodeURIComponent(SANDBOX)}`)
    const leaf = `export const Probe = () => {
      let host = 'host readable'; try { void window.parent.parent.document.title } catch { host = 'host blocked' }
      let storage = 'storage available'; try { localStorage.setItem('probe','1') } catch { storage = 'storage blocked' }
      fetch('https://embed-probe.example/data').catch(() => {})
      return <p>{host}, {storage}</p>
    }

<Probe />

\`\`\`cpp
int embedded = 1;
\`\`\`
`
    await page.evaluate(({leaf}) => window.renderedHarness.setEmbeddedDocuments({
      'child.mdx':'# Child\n\n<Document src="leaf.mdx" />\n', 'leaf.mdx':leaf,
    }), {leaf})
    await load(page, '# Parent\n\nOuter paragraph.\n\n<Document src="child.mdx" />\n', 'mdx', 'Outer paragraph.')
    const child = frameOf(page).locator('[data-document-embed="child.mdx"]').frameLocator('iframe')
    const nested = child.locator('[data-document-embed="leaf.mdx"]').frameLocator('iframe')
    await expect(nested.getByText('host blocked, storage blocked', {exact:true})).toBeVisible({timeout:20_000})
    await expect(nested.locator('.shiki')).toContainText('int embedded = 1;')
    expect(reached).toEqual([])
    expect(await nested.locator('html').evaluate(() => location.href)).toBe('about:srcdoc')
    await expect(child.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts allow-forms')
    expect(await page.evaluate(() => window.renderedHarness.state().error)).toBeNull()
  })
}

test("a note renders in the sandbox domain's frame, which loads its own charts and highlighter", async ({ page }) => {
  const parts: string[] = []
  page.on("request", (request) => {
    if (/\/(charts|highlighter)(-[^/]+)?\.js$/.test(new URL(request.url()).pathname)) parts.push(request.url())
  })
  const errors = await openHarness(page, `?sandbox=${encodeURIComponent(SANDBOX)}`)
  await load(page, chartNote, "mdx", "Fruit this week.")

  // The frame is the sandbox origin's page, in this build's folder.
  const frame = page.locator(FRAME)
  expect(await frame.getAttribute("src")).toMatch(new RegExp(`^${SANDBOX}/frame/[0-9a-f]{16}/$`))
  expect(await frame.getAttribute("srcdoc")).toBeNull()
  expect(await frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms")

  const slices = frameOf(page).getByRole("group", { name: "Fruit orders" }).locator(".recharts-pie-sector path")
  await expect(slices).toHaveCount(2)
  await expect(frameOf(page).locator(".document-code-highlight .shiki")).toContainText("const total = 40 + 35")
  // Its modules came from beside its page; it never asked the app for them.
  expect(parts.sort()).toEqual([expect.stringMatching(new RegExp(`^${SANDBOX}/frame/[0-9a-f]{16}/charts\\.js$`)), expect.stringMatching(new RegExp(`^${SANDBOX}/frame/[0-9a-f]{16}/highlighter\\.js$`))])
  expect(await page.evaluate(() => window.frameMessages.some((message) => message.kind === "load-module"))).toBe(false)
  expect(errors).toEqual([])
})

test("when the sandbox domain's page cannot load, the note renders in the srcdoc frame", async ({ page }) => {
  // Nothing listens on this port: the frame's page fails to load, as offline.
  const errors = await openHarness(page, `?sandbox=${encodeURIComponent("http://127.0.0.1:4179")}`)
  await page.evaluate((text) => window.renderedHarness.load(text, "mdx"), chartNote)
  await expect(frameOf(page).locator("p").filter({ hasText: "Fruit this week." })).toBeVisible({ timeout: 20_000 })
  const frame = page.locator(FRAME)
  expect(await frame.getAttribute("src")).toBeNull()
  expect(await frame.getAttribute("srcdoc")).toContain("<!doctype html>")
  // Its charts come from the app, as a srcdoc frame's do.
  await expect(frameOf(page).getByRole("group", { name: "Fruit orders" }).locator(".recharts-pie-sector path")).toHaveCount(2)
  expect(errors).toEqual([])
})

// A page the frame navigates to that never finishes loading, so the frame
// never loads a second time: it records what it is sent, and says ready as
// the frame does.
const AWAY = `${SANDBOX}/away`
const awayPage = `<!doctype html><title>Away</title><script>
window.received = []
addEventListener("message", (event) => received.push(event.data && event.data.kind))
parent.postMessage({ kind: "ready", session: "pending" }, "*")
</script><img src="/never" alt="">`

for (const mode of ["sandbox domain", "srcdoc"] as const) {
  test(`a page the ${mode} frame navigates to is sent nothing and heard from never, even one that never finishes loading`, async ({ page }) => {
    await page.route(AWAY, (route) => route.fulfill({ contentType: "text/html", body: awayPage }))
    await page.route(`${SANDBOX}/never`, () => {})
    const errors = await openHarness(page, mode === "srcdoc" ? "" : `?sandbox=${encodeURIComponent(SANDBOX)}`)
    // The note's code leaves its frame when asked.
    const note = `# Away\n\nStill here.\n\n{(() => { addEventListener("leave", () => { location.href = ${JSON.stringify(AWAY)} }); return null })()}\n`
    const { session } = await load(page, note, "mdx", "Still here.")
    await frameOf(page).locator("body").evaluate(() => dispatchEvent(new Event("leave")))
    await expect.poll(() => page.frames().some((frame) => frame.url() === AWAY)).toBe(true)
    const away = page.frames().find((frame) => frame.url() === AWAY)!
    await expect.poll(() => away.evaluate(() => Array.isArray((window as unknown as { received?: unknown }).received))).toBe(true)

    // The person edits the note, and the app has new pixels and colours to send.
    await page.evaluate((text) => {
      window.renderedHarness.edit(`${text}\nMore.\n`)
      window.renderedHarness.setResources({ "flow.d2": '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"></svg>' })
      window.renderedHarness.appearance("supabase-green", "dark")
    }, note)
    // The page speaks as the frame would, with the note's session.
    const revision = await page.evaluate(() => window.renderedHarness.state().revision)
    await away.evaluate(([session, revision]) => parent.postMessage({ kind: "render-error", session, revision, message: "Forged" }, "*"), [session, revision] as const)
    await page.waitForTimeout(1_000)

    expect(await away.evaluate(() => (window as unknown as { received: unknown[] }).received)).toEqual([])
    expect((await page.evaluate(() => window.renderedHarness.state().error)) ?? "").not.toContain("Forged")
    expect(errors).toEqual([])
  })
}

test("a frame that navigates itself is replaced, and the preview stops when it keeps doing so", async ({ page, appErrors }) => {
  appErrors.expect("The preview stopped: this note's code keeps leaving it.")
  const errors = await openHarness(page, `?sandbox=${encodeURIComponent(SANDBOX)}`)
  // The note's code reloads its frame every time it runs.
  await page.evaluate((text) => window.renderedHarness.load(text, "mdx"), "# Away\n\nStill here.\n\n{(() => { location.reload(); return null })()}\n")
  await expect(page.getByText("The preview stopped: this note's code keeps leaving it.")).toBeVisible()
  await expect(page.locator(FRAME)).toHaveCount(0)
  expect(await page.evaluate(() => window.renderedHarness.source())).toContain("Still here.")
  expect(errors).toEqual([])
})
