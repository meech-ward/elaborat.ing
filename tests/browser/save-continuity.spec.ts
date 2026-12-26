import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, quiet, signedIn, SUPABASE } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"
import { press } from "./rendered-support.ts"

test.describe.configure({ timeout: 60_000 })

async function openNote(page: Page) {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const remote = fake.server.remote(person.id)
  await remote.createProject(id, "Continuity")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "put", path: "a.md", content: "# Reading\n\nA quiet paragraph.\n" },
    { op: "put", path: "b.md", content: "# Another note\n" },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/a.md`, APP_URL).href)
  await showView(page, "Rendered")
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(frame.getByText("A quiet paragraph.")).toBeVisible()
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  await quiet(fake)
  return { fake, id, frame }
}

/** Catch even a temporary shell removal or sidebar shift between assertions. */
async function trackShell(page: Page) {
  return page.evaluateHandle(() => {
    const selectors = ['.wb-explorer-panel', '.wb-tabline', '[role="tab"][aria-selected="true"]', 'iframe[title="Isolated document preview"]']
    const nodes = selectors.map(selector => {
      const node = document.querySelector(selector)
      if (!(node instanceof HTMLElement)) throw new Error(`Missing continuity target: ${selector}`)
      return node
    })
    const row = document.querySelector('[data-tree-row="file"]')!
    const top = row.getBoundingClientRect().top
    let maxShift = 0
    const detached = new Set<string>()
    let stopped = false
    let animation = 0
    const sample = () => {
      for (let i = 0; i < nodes.length; i++) if (!nodes[i].isConnected) detached.add(selectors[i])
      maxShift = Math.max(maxShift, Math.abs(row.getBoundingClientRect().top - top))
    }
    const observer = new MutationObserver(records => {
      for (const record of records) for (const removed of record.removedNodes) {
        for (let i = 0; i < nodes.length; i++) if (removed === nodes[i] || removed.contains(nodes[i])) detached.add(selectors[i])
      }
      sample()
    })
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })
    const frame = () => {
      sample()
      if (!stopped) animation = requestAnimationFrame(frame)
    }
    animation = requestAnimationFrame(frame)
    return {
      stop() {
        stopped = true
        cancelAnimationFrame(animation)
        observer.disconnect()
        sample()
        return { detached: [...detached], maxShift }
      },
    }
  })
}

test("saving alone keeps the sidebar, tabs and rendered frame in place", { tag: "@private-draft" }, async ({ page }) => {
  const { fake, id, frame } = await openNote(page)
  await frame.getByText("A quiet paragraph.").click()
  await press(page, "End")
  await page.keyboard.type(" Saved here.")
  await expect(page.getByRole("tab", { name: "a.md, unsaved changes" })).toBeVisible()
  const shell = await trackShell(page)
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, "a.md")).toContain("Saved here.")
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  await quiet(fake)
  expect(await shell.evaluate(value => value.stop())).toEqual({ detached: [], maxShift: 0 })
})

test("incoming saves keep the sidebar and tabs still during background preparation", async ({ page }) => {
  const { fake, id, frame } = await openNote(page)
  const shell = await trackShell(page)
  // Hold the final catalog recheck after the new text has been published.
  // The durable partial marker must not insert a preparation banner into
  // an already usable project while this independent request is pending.
  let catalogReads = 0
  let waiting = false
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(`${SUPABASE}/rest/v1/rpc/list_projects`, async route => {
    if (route.request().method() !== "OPTIONS" && ++catalogReads === 2) {
      waiting = true
      await held
    }
    await route.fallback()
  })
  await fake.agentChanges.save(person.id, id, "a.md", "# Reading\n\nA quiet paragraph.\n\nAn update arrived.\n")
  fake.signal(id, fake.server.projects.get(id)!.revision)
  try {
    await expect(frame.getByText("An update arrived.")).toBeVisible()
    await expect.poll(() => waiting).toBe(true)
    await expect(page.getByText(/Preparing the offline copy:/)).toBeHidden()
  } finally {
    release()
  }
  await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible()
  await quiet(fake)
  expect(await shell.evaluate(value => value.stop())).toEqual({ detached: [], maxShift: 0 })
})
