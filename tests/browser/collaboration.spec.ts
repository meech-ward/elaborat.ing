import { expect, test, type Page } from './fixtures.ts'
import { fakeSupabase, signedIn } from './fake-supabase.ts'
import { FakeLiveNotes } from './fake-live-notes.ts'
import { APP_URL } from './urls.ts'
import { showView } from './views.ts'
import { readFileSync } from 'node:fs'
import AxeBuilder from './axe.ts'

const PATH = 'live.md'
const SOURCE = '# Working together\n\nHuman passage.\n\nAgent passage.\n'
test.describe.configure({ timeout: 60_000 })
const source = (page: Page) => page.getByRole('textbox', { name: 'Live note source' })
const syncLabels = { live: 'Live', 'manual-live': 'Manual save · live updates', manual: 'Manual save · manual updates' }
async function chooseMode(page: Page, mode: keyof typeof syncLabels) {
  await page.getByRole('button', { name: 'Document sync mode', exact: true }).click()
  await page.getByRole('menuitemradio', { name: syncLabels[mode], exact: true }).click()
}

async function setup(page: Page, content = SOURCE) {
  const fake = await fakeSupabase(page)
  const id = crypto.randomUUID()
  const owner = fake.server.remote('0b6a4a52-6f3e-4c1a-9d59-3b7f1c2a9e01')
  await owner.createProject(id, 'Live notes')
  await owner.saveFiles(id, crypto.randomUUID(), [{ op: 'put', path: PATH, content }])
  const live = new FakeLiveNotes(fake, id, PATH)
  await live.attach(page, fake)
  await signedIn(page)
  const url = new URL(`projects/${id}/${PATH}`, APP_URL).href
  await page.goto(url)
  await expect(page.getByLabel('Document sync mode')).toBeVisible()
  await showView(page, 'Source')
  await expect(source(page)).toBeVisible()
  return { fake, live, url }
}

test('an offline live draft survives reopening and merges on reconnect @mobile-parity', async ({ page, appErrors }) => {
  appErrors.expect(/Failed to send a request|fetch|NetworkError/)
  const { live } = await setup(page)
  live.offline = true
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Offline addition.')
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeVisible()
  page.on('dialog', dialog => dialog.accept())
  await page.reload()
  await expect(source(page)).toContainText('Offline addition.')
  live.offline = false
  live.signal()
  await expect.poll(() => live.source()).toContain('Offline addition.')
  await expect(page.getByRole('status').filter({ hasText: 'Saved to server' })).toBeVisible()
})

test('human and agent edits preserve the source editor and selective undo @mobile-parity', async ({ page }) => {
  const { live } = await setup(page)
  const editor = await source(page).elementHandle()
  await source(page).click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('Human addition.')
  await live.agent('Agent passage.', 'Agent passage improved.')
  await expect(source(page)).toContainText('Human addition.')
  await expect(source(page)).toContainText('Agent passage improved.')
  await page.getByRole('button', { name: 'File actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Undo', exact: true }).click()
  await expect(source(page)).not.toContainText('Human addition.')
  await expect(source(page)).toContainText('Agent passage improved.')
  expect(await editor!.evaluate(node => node.isConnected)).toBe(true)
  await page.getByRole('button', { name: /changes · review|Review changes/i }).click()
  await expect(page.getByRole('region', { name: 'Remote changes' })).toBeVisible()
  await expect.poll(() => live.source()).toContain('Agent passage improved.')
  await expect.poll(() => live.checkpoints).toBeGreaterThan(0)
  expect(live.checkpoints).toBeLessThan(live.updates)
})

test('two tabs converge and a lost acknowledgement survives reload without duplicate text', async ({ page, context, appErrors }) => {
  appErrors.expect(/Failed to send a request|fetch|NetworkError/)
  const { fake, live, url } = await setup(page)
  const other = await context.newPage()
  await live.attach(other, await fakeSupabase(other, { server: fake.server }))
  await other.goto(url)
  await expect(source(other)).toBeVisible()
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('First tab.')
  await source(other).click(); await other.keyboard.press('ControlOrMeta+Home'); await other.keyboard.type('Second tab. ')
  await expect(source(page)).toContainText('Second tab.')
  await expect(source(other)).toContainText('First tab.')
  live.dropNextReply = true
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type(' Uncertain send.')
  await expect.poll(() => live.dropNextReply).toBe(false)
  page.on('dialog', dialog => dialog.accept())
  await page.reload()
  await expect(source(page)).toContainText('Uncertain send.')
  await expect(page.getByRole('status').filter({ hasText: 'Saved to server' })).toBeVisible()
  expect(live.source().match(/Uncertain send\./g)).toHaveLength(1)
  await other.close()
})

test('live preview stays mounted while incoming edits arrive', async ({ page }) => {
  const { live } = await setup(page)
  await showView(page, 'Split')
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  await expect(frame.getByText('Agent passage.', { exact: true })).toBeVisible()
  const element = await page.locator('iframe[title="Isolated document preview"]').elementHandle()
  for (let index = 0; index < 20; index++) await live.agent(index ? `Agent update ${index}.` : 'Agent passage.', `Agent update ${index + 1}.`)
  await expect(frame.getByText('Agent update 20.', { exact: true })).toBeVisible()
  expect(await element!.evaluate(node => node.isConnected)).toBe(true)
  await expect(source(page)).toContainText('Agent update 20.')
})

test('typing batches transport and checkpoints without remounts or a React commit per key', async ({ page }, info) => {
  await page.addInitScript(() => {
    if (window !== window.top) return
    const metrics = { commits: 0, writes: 0, latencies: [] as number[] }
    Object.assign(window, { liveMetrics: metrics })
    Object.defineProperty(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__', { value: {
      supportsFiber: true, isDisabled: false, renderers: new Map(), inject: () => 1,
      onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {}, setStrictMode: () => {},
      onCommitFiberRoot: () => { metrics.commits++ },
    } })
    const transact = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      if (this.name === 'elaborating-live-notes' && args[1] === 'readwrite') metrics.writes++
      return transact.apply(this, args)
    } as IDBDatabase['transaction']
    document.addEventListener('input', event => {
      if (!(event.target instanceof HTMLElement) || event.target.getAttribute('aria-label') !== 'Live note source') return
      const start = performance.now()
      requestAnimationFrame(() => metrics.latencies.push(performance.now() - start))
    }, true)
  })
  const { live } = await setup(page)
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End')
  const editor = await source(page).elementHandle()
  await page.evaluate(() => Object.assign((window as unknown as { liveMetrics: object }).liveMetrics, { commits: 0, writes: 0, latencies: [] }))
  const typed = 'Steady live typing with another participant and no file version per character. '.repeat(3)
  await page.keyboard.type(typed, { delay: 3 })
  const stats = await page.evaluate(() => (window as unknown as { liveMetrics: { commits: number; writes: number; latencies: number[] } }).liveMetrics)
  const ordered = stats.latencies.sort((a, b) => a - b)
  const p95 = ordered[Math.floor(ordered.length * 0.95)]
  expect(ordered.length).toBeGreaterThan(50)
  expect(p95).toBeLessThan(100)
  expect(stats.commits).toBeLessThan(typed.length / 2)
  expect(live.updates).toBeLessThan(typed.length / 4)
  expect(live.checkpoints).toBeLessThanOrEqual(1)
  expect(await editor!.evaluate(node => node.isConnected)).toBe(true)
  await info.attach('live-typing-metrics', { body: JSON.stringify({ characters: typed.length, ...stats, p95, updates: live.updates, checkpoints: live.checkpoints }), contentType: 'application/json' })
})

test('CRLF and Unicode source bytes survive concurrent passage edits', async ({ page }) => {
  const original = SOURCE.replace(/\n/g, '\r\n') + '\r\nEmoji 🙂 remain intact.\r\n'
  const { live } = await setup(page, original)
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Typed at the end.')
  await live.agent('Agent passage.', 'Agent corrected the passage.')
  await expect.poll(() => live.source()).toBe(original.replace('Agent passage.', 'Agent corrected the passage.') + 'Typed at the end.')
})

test('a long live source keeps its reading position through offscreen agent edits', async ({ page }) => {
  const content = SOURCE + Array.from({ length: 1200 }, (_, index) => `Line ${index}: unchanged text with a stable reading position.\n\n`).join('')
  const { live } = await setup(page, content)
  const scroller = page.locator('.cm-scroller:visible')
  await scroller.evaluate(element => { element.scrollTop = 16000 })
  await expect.poll(() => scroller.evaluate(element => [...element.querySelectorAll('.cm-line')].some(line =>
    line.textContent?.startsWith('Line ') && line.getBoundingClientRect().top > element.getBoundingClientRect().top + 20 &&
    line.getBoundingClientRect().top < element.getBoundingClientRect().bottom))).toBe(true)
  const before = await scroller.evaluate(element => {
    const lines = [...element.querySelectorAll('.cm-line')]
    const visible = lines.find(line => line.textContent?.trim() && line.getBoundingClientRect().top > element.getBoundingClientRect().top + 20)!
    return { text: visible.textContent!, top: visible.getBoundingClientRect().top }
  })
  await live.agent('Agent passage.', 'Agent passage.\n\nAn insertion above the viewport.\n\nAnother line.')
  await expect.poll(() => scroller.locator('.cm-line').filter({ hasText: before.text }).first().evaluate((element, top) => Math.abs(element.getBoundingClientRect().top - top), before.top)).toBeLessThanOrEqual(2)
  await expect.poll(() => live.source()).toContain('An insertion above the viewport.')
})

test('a failed recovery write pauses editing and exports the unacknowledged text', async ({ page, appErrors }) => {
  appErrors.expect('Live recovery storage is unavailable')
  await setup(page)
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      if (this.transaction.db.name === 'elaborating-live-notes') throw new DOMException('Synthetic storage quota', 'QuotaExceededError')
      return add.apply(this, args)
    }
  })
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('X')
  await expect(page.getByRole('status').filter({ hasText: 'Saving paused' })).toBeVisible()
  await expect(page.getByText('Live recovery storage is unavailable. Export the current note before closing it.')).toBeVisible()
  await expect(source(page)).toHaveAttribute('contenteditable', 'false')
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export recovery copy' }).click()
  expect(readFileSync((await (await downloading).path())!, 'utf8')).toBe(SOURCE + 'X')
})

test('manual save receives remote edits while both tabs keep their own drafts private @mobile-parity', async ({ page, context }) => {
  const { live, fake, url } = await setup(page)
  await chooseMode(page, 'manual-live')
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Private human sentence.')
  await expect(page.getByRole('status').filter({ hasText: 'not saved to server' })).toBeVisible()
  const other = await context.newPage()
  await live.attach(other, await fakeSupabase(other, { server: fake.server }))
  await other.goto(url); await expect(source(other)).toBeVisible()
  await live.agent('Agent passage.', 'Agent improvement.')
  await expect(source(page)).toContainText('Agent improvement.')
  await expect(source(page)).toContainText('Private human sentence.')
  await expect(source(other)).not.toContainText('Private human sentence.')
  expect(live.source()).not.toContain('Private human sentence.')
  await page.bringToFront()
  await page.getByRole('button', { name: /^Save(?:,|$)/ }).click()
  await expect.poll(() => live.source()).toContain('Private human sentence.')
  await expect(source(other)).toContainText('Private human sentence.')
  await other.close()
})

test('reviewing manual incoming updates does not pull them; reload and pull retain the private draft @mobile-parity', async ({ page }) => {
  const { live } = await setup(page)
  await chooseMode(page, 'manual')
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Private draft.')
  await live.agent('Agent passage.', 'Agent improvement.')
  await expect(page.getByRole('button', { name: 'Updates available · review' })).toBeVisible()
  await page.getByRole('button', { name: 'Updates available · review' }).click()
  await expect(page.getByRole('region', { name: 'Remote changes' })).toContainText('have not been pulled')
  // The modal correctly hides the underlying editor from accessibility,
  // while its mounted source must remain unchanged.
  await expect(page.getByRole('textbox', { name: 'Live note source', includeHidden: true })).not.toContainText('Agent improvement.')
  await page.getByRole('button', { name: 'Mark reviewed', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Pull updates', exact: true })).toBeVisible()
  page.on('dialog', dialog => dialog.accept())
  await page.reload()
  await expect(page.getByLabel('Document sync mode')).toHaveAttribute('data-mode', 'manual')
  await expect(source(page)).toContainText('Private draft.')
  await expect(source(page)).not.toContainText('Agent improvement.')
  await page.getByRole('button', { name: 'Pull updates', exact: true }).click()
  await expect(source(page)).toContainText('Agent improvement.')
  await expect(source(page)).toContainText('Private draft.')
  expect(live.source()).not.toContain('Private draft.')
})

test('switching back to Live explicitly publishes this draft and shows another editor’s activity', async ({ page, context }) => {
  const { live, fake, url } = await setup(page)
  const other = await context.newPage()
  await live.attach(other, await fakeSupabase(other, { server: fake.server }))
  await other.goto(url); await expect(source(other)).toBeVisible()
  await page.bringToFront()
  await chooseMode(page, 'manual-live')
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Private typing.')
  await expect(other.getByLabel('People and agents in this document')).toContainText('editing now')
  await chooseMode(page, 'live')
  await expect(page.getByRole('button', { name: 'Publish draft and switch to Live' })).toBeVisible()
  expect(live.source()).not.toContain('Private typing.')
  await page.getByRole('button', { name: 'Publish draft and switch to Live' }).click()
  await expect.poll(() => live.source()).toContain('Private typing.')
  await expect(page.getByLabel('Document sync mode')).toHaveAttribute('data-mode', 'live')
  await other.close()
})

test('closing and reopening the document resumes its manual draft without publishing it', async ({ page, context }) => {
  const { live, fake, url } = await setup(page)
  await chooseMode(page, 'manual')
  await source(page).click(); await page.keyboard.press('ControlOrMeta+End'); await page.keyboard.type('Private after closing.')
  await expect(page.getByRole('status').filter({ hasText: 'Draft kept in this tab' })).toBeVisible()
  await page.close()
  const reopened = await context.newPage()
  await live.attach(reopened, await fakeSupabase(reopened, { server: fake.server }))
  await reopened.goto(url)
  await expect(reopened.getByLabel('Document sync mode')).toHaveAttribute('data-mode', 'manual')
  await expect(source(reopened)).toContainText('Private after closing.')
  expect(live.source()).not.toContain('Private after closing.')
  await reopened.close()
})

test('rendered typing saves through the same live document and preserves concurrent agent edits', async ({ page }) => {
  const { live } = await setup(page)
  await showView(page, 'Rendered')
  const frame = page.frameLocator('iframe[title="Isolated document preview"]')
  const prose = frame.locator('.ProseMirror')
  await expect(prose).toHaveAttribute('contenteditable', 'true')
  await frame.getByText('Human passage.', { exact: true }).click()
  await page.keyboard.press('End')
  await Promise.all([page.keyboard.type(' Human addition.', { delay: 30 }), live.agent('Agent passage.', 'Agent improvement.')])
  await expect.poll(() => live.source()).toContain('Human addition.')
  await expect(prose).toContainText('Agent improvement.')
  await expect(prose).toContainText('Human addition.')
  await showView(page, 'Source')
  await expect(source(page)).toContainText('Human addition.')
  await expect(source(page)).toContainText('Agent improvement.')
})


test('sync controls use the app menu, support the keyboard, and keep comparisons out of the document layout @mobile-parity', async ({ page }, info) => {
  const { live } = await setup(page)
  const mode = page.getByRole('button', { name: 'Document sync mode', exact: true })
  await expect(mode).toHaveAttribute('data-mode', 'live')
  await mode.click()
  const options = page.getByRole('menu', { name: 'Document sync mode' })
  await expect(options.getByRole('menuitemradio')).toHaveCount(3)
  await expect(options.getByRole('menuitemradio', { name: 'Live', exact: true })).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: info.outputPath('sync-menu.png') })
  expect((await new AxeBuilder({ page }).include('[aria-label="Document sync options"]').analyze()).violations).toEqual([])
  await options.getByRole('menuitemradio', { name: 'Live', exact: true }).focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(mode).toHaveAttribute('data-mode', 'manual-live')
  await chooseMode(page, 'manual')
  await live.agent('Agent passage.', 'An update to review.')
  await expect(page.getByRole('button', { name: 'Updates available · review' })).toBeVisible()
  const before = await source(page).boundingBox()
  await page.getByRole('button', { name: 'Updates available · review' }).click()
  await expect(page.getByRole('dialog', { name: 'Document changes' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Remote changes' })).toBeVisible()
  await expect(page.locator('.monaco-diff-editor')).toBeVisible()
  const dialogBounds = await page.getByRole('dialog', { name: 'Document changes' }).boundingBox()
  const pullBounds = await page.getByRole('button', { name: 'Pull updates', exact: true }).boundingBox()
  expect(pullBounds!.y + pullBounds!.height).toBeLessThanOrEqual(dialogBounds!.y + dialogBounds!.height - 8)
  await page.screenshot({ path: info.outputPath('sync-review.png') })
  await page.getByRole('button', { name: 'Close comparison', exact: true }).click()
  expect(await source(page).boundingBox()).toEqual(before)
  const width = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }))
  expect(width.document).toBeLessThanOrEqual(width.viewport + 1)
  await page.screenshot({ path: info.outputPath('sync-toolbar.png') })
})
