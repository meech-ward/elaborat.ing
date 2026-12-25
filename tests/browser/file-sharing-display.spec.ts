import AxeBuilder from './axe.ts'
import { expect, test, type Locator, type Page, type Route } from './fixtures.ts'
import { fakeSupabase, signedIn, SUPABASE } from './fake-supabase.ts'
import { APP_URL } from './urls.ts'

// How a file link opens, and what the person reading it can change for themselves.
test.describe.configure({ timeout: 60_000 })
const TOKEN = 'ab'.repeat(32)
const OTHER_TOKEN = 'cd'.repeat(32)
const SHARE = 'a0000000-0000-4000-8000-000000000001'
const FILE = 'f0000000-0000-4000-8000-000000000001'
const link = (token = TOKEN) => new URL(`s/${token}`, APP_URL).href
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' }
const LINK_VIEW = 'elaborating.link-view.v1'
const OWN_READING = 'elaborating.reading.v1'
const FRAME = 'iframe[title="Isolated document preview"]'
const frame = (page: Page) => page.frameLocator(FRAME).first()
type View = Record<string, unknown>

const box = (id: string, y: number, width = 500, height = 200) => ({
  id, type: 'rectangle', x: 0, y, width, height, angle: 0, strokeColor: '#1e1e1e', backgroundColor: '#a5d8ff', fillStyle: 'solid',
  strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, index: id, roundness: null,
  seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false,
})
const scene = (...elements: unknown[]) => JSON.stringify({ type: 'excalidraw', version: 2, appState: {}, files: {}, elements })
/** 520 x 2120 once drawn. */
const TALL = scene(box('a0', 0), box('a1', 900), box('a2', 1900))
const words = Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1}, long enough that a wider column or larger text puts it on a different number of lines, which is what moves the page while somebody is reading it.`).join('\n\n')
const NOTE = `# Shared guide\n\nThe first paragraph fills the reading column at every width, so its box is as wide as the column is.\n\n<Drawing src="tall.excalidraw" />\n\n${words}\n`

async function setup(page: Page, options: { view?: View; views?: Record<string, View>; path?: string; content?: string; others?: Record<string, string>; own?: View; signedIn?: boolean; stream?: boolean; threads?: unknown[] } = {}) {
  await fakeSupabase(page)
  if (options.signedIn) await signedIn(page)
  if (options.own) await page.addInitScript(([key, value]) => { if (window === window.top && !localStorage.getItem(key)) localStorage.setItem(key, value) }, [OWN_READING, JSON.stringify(options.own)] as const)
  const path = options.path ?? 'guide.mdx'
  const state = { view: options.view, failing: false, calls: [] as { name: string; args: Record<string, unknown> }[] }
  const share = { id: SHARE, file_id: FILE, path, version: 7, revision: 7, archived: false }
  const files = [{ id: FILE, path, content: options.content ?? NOTE, version: 7 },
    ...Object.entries({ ...(path === 'guide.mdx' ? { 'tall.excalidraw': TALL } : {}), ...options.others })
      .map(([other, content], index) => ({ id: `f0000000-0000-4000-8000-00000000000${index + 2}`, path: other, content, version: 7 }))]
  const json = (route: Route, value: unknown) => route.fulfill({ headers: CORS, contentType: 'application/json', body: JSON.stringify(value) })
  await page.route(`${SUPABASE}/functions/v1/file-share`, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    if (state.failing) return route.fulfill({ status: 503, headers: CORS })
    const args = route.request().postDataJSON() as Record<string, unknown>
    state.calls.push({ name: 'read', args })
    const view = options.views?.[String(args.token)] ?? state.view
    const look = view === undefined ? {} : { view }
    if (args.known) return json(route, { unchanged: true, share, ...look })
    if (!options.stream) return json(route, { share, files, images: [], ...look })
    const events = [{ type: 'start', share, ...look }, ...files.map((file, index) => ({ type: 'file', file, pendingPaths: index === 0 ? files.slice(1).map(other => other.path) : [], pendingImages: [] })), { type: 'complete' }]
    return route.fulfill({ headers: CORS, contentType: 'application/x-ndjson', body: events.map(event => JSON.stringify(event) + '\n').join('') })
  })
  await page.route(`${SUPABASE}/rest/v1/rpc/*file_share*`, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    state.calls.push({ name: new URL(route.request().url()).pathname.split('/').pop()!, args: route.request().postDataJSON() as Record<string, unknown> })
    return json(route, { share_id: SHARE, file_id: FILE, file_version: 7, archived: false, can_moderate: false, threads: options.threads ?? [] })
  })
  return state
}

const stored = (page: Page, key: string) => page.evaluate(name => { const value = localStorage.getItem(name); return value === null ? null : JSON.parse(value) as unknown }, key)
/** What the note's frame shows: the column, its text and the tall drawing. */
const look = (page: Page) => frame(page).locator('html').evaluate(root => {
  const paragraph = root.querySelector('.reading-document > p')!
  const drawing = root.querySelector('[data-resource-pixels="tall.excalidraw"]')
  return {
    column: Math.round(paragraph.getBoundingClientRect().width), text: getComputedStyle(paragraph).fontSize,
    drawing: drawing && Math.round(drawing.getBoundingClientRect().height), cut: drawing?.hasAttribute('data-clipped') ?? null,
    wideMedia: root.dataset.wideMedia, wideTables: root.dataset.wideTables, wideCode: root.dataset.wideCode, fullHeightDrawings: root.dataset.fullHeightDrawings,
  }
})
async function openNote(page: Page, token = TOKEN) {
  await page.goto(link(token))
  await noteReady(page)
}
async function noteReady(page: Page) {
  await expect(frame(page).getByRole('heading', { name: 'Shared guide' })).toBeVisible({ timeout: 20_000 })
  await expect(frame(page).locator('[data-resource-pixels="tall.excalidraw"] > svg')).toBeAttached({ timeout: 20_000 })
}
async function display(page: Page) {
  await page.getByRole('button', { name: 'Display', exact: true }).click()
  const popup = page.getByRole('dialog', { name: 'Display', exact: true })
  await expect(popup).toBeVisible()
  return popup
}
async function choose(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

for (const visitor of [{ name: 'signed out', signedIn: false }, { name: 'signed in', signedIn: true }]) {
  test(`a visitor who is ${visitor.name} gets the owner's view, not their own settings`, async ({ page }) => {
    const own = { width: 'full', textSize: 'larger', wideMedia: true, wideTables: true }
    await setup(page, { signedIn: visitor.signedIn, own, view: { width: 'wide', textSize: 'large', fullHeightDrawings: true } })
    await openNote(page)
    await expect.poll(() => look(page)).toEqual({ column: 1040, text: '17px', drawing: 2120, cut: false, wideMedia: 'false', wideTables: 'false', wideCode: 'false', fullHeightDrawings: 'true' })
    expect(await stored(page, LINK_VIEW)).toBeNull()
  })
}

test('a visitor changes only their own view, keeps it for every link and can go back', async ({ page }) => {
  const state = await setup(page, { views: { [TOKEN]: { width: 'wide', textSize: 'default' }, [OTHER_TOKEN]: { width: 'standard', textSize: 'large', fullHeightDrawings: true } } })
  await openNote(page)
  await expect.poll(async () => (await look(page)).column).toBe(1040)
  const before = await stored(page, OWN_READING)
  const popup = await display(page)
  await choose(page, 'Text size', 'Larger')
  // Choosing in the list leaves the controls open for the next change.
  await expect(popup).toBeVisible()
  await popup.getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
  await expect.poll(() => look(page)).toMatchObject({ column: 1040, text: '19px', drawing: 2120, cut: false })
  expect(await stored(page, LINK_VIEW)).toEqual({ textSize: 'larger', fullHeightDrawings: true })
  expect(await stored(page, OWN_READING)).toEqual(before)

  await page.reload()
  await noteReady(page)
  await expect.poll(() => look(page)).toMatchObject({ column: 1040, text: '19px', drawing: 2120 })
  // Another link: what they changed, on top of how that one opens.
  await openNote(page, OTHER_TOKEN)
  await expect.poll(() => look(page)).toMatchObject({ column: 680, text: '19px', drawing: 2120 })

  await (await display(page)).getByRole('button', { name: 'Reset to how it was shared' }).click()
  await expect.poll(() => look(page)).toMatchObject({ column: 680, text: '17px', drawing: 2120 })
  expect(await stored(page, LINK_VIEW)).toBeNull()
  // Reading and listing comments is all the page ever asks the server for.
  expect([...new Set(state.calls.map(call => call.name))].sort()).toEqual(['list_file_share_comments', 'read'])
  expect(state.calls.filter(call => call.name === 'read').every(call => Object.keys(call.args).every(key => ['token', 'mode', 'stream', 'known'].includes(key)))).toBe(true)
})

for (const [name, view] of [['nothing stored', undefined], ['settings this version does not know', { width: 'enormous', textSize: 'larger', palette: 'other' }]] as const) {
  test(`a link with ${name} opens with what is left of it`, async ({ page }) => {
    await setup(page, { view, own: { width: 'full', textSize: 'large', wideMedia: true, wideTables: true } })
    await openNote(page)
    await expect.poll(() => look(page)).toMatchObject({ column: 680, text: view ? '19px' : '15.5px', drawing: 480, cut: true })
  })
}

test('an owner changing the view reaches an open page without loading the note again', async ({ page }) => {
  const state = await setup(page, { view: { width: 'standard' } })
  await openNote(page)
  await (await display(page)).getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
  await page.keyboard.press('Escape')
  await expect.poll(() => look(page)).toMatchObject({ column: 680, drawing: 2120 })
  await frame(page).locator('html').evaluate(root => { root.dataset.sameFrame = 'yes' })
  state.view = { width: 'wide', textSize: 'large' }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => look(page)).toMatchObject({ column: 1040, text: '17px', drawing: 2120 })
  expect(await frame(page).locator('html').evaluate(root => root.dataset.sameFrame)).toBe('yes')
  // Only the cheap check asked again: the note was read once.
  expect(state.calls.filter(call => call.name === 'read' && !call.args.known)).toHaveLength(1)
})

test('a document inside the note, and that document opened on its own, follow the same view', async ({ page }) => {
  await setup(page, { view: { textSize: 'large', fullHeightDrawings: true }, content: '# Shared guide\n\nBefore.\n\n<Document src="child.mdx" title="Details" />\n\n<Drawing src="tall.excalidraw" />\n',
    others: { 'child.mdx': '# Inside\n\nWords inside.\n\n<Drawing src="tall.excalidraw" />\n' } })
  await openNote(page)
  const child = frame(page).locator('[data-document-embed="child.mdx"]')
  const inside = child.frameLocator('iframe')
  const seen = (surface: typeof inside) => surface.locator('html').evaluate(root => ({
    // The setting, not its size on screen: a narrow frame takes the phone's.
    text: root.style.getPropertyValue('--reading-font-size'),
    drawing: Math.round(root.querySelector('[data-resource-pixels="tall.excalidraw"]')?.getBoundingClientRect().height ?? 0) }))
  await expect(inside.locator('[data-resource-pixels="tall.excalidraw"] > svg')).toBeAttached({ timeout: 20_000 })
  await expect.poll(() => seen(inside)).toEqual({ text: '17px', drawing: 2120 })
  // The embedded document is as tall as what is in it, so nothing is cut there either.
  await expect.poll(async () => (await child.locator('iframe').boundingBox())!.height).toBeGreaterThan(2120)
  await (await display(page)).getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
  await page.keyboard.press('Escape')
  await expect.poll(() => seen(inside)).toEqual({ text: '17px', drawing: 480 })
  await child.getByRole('button', { name: /separately/i }).click()
  const alone = page.getByRole('dialog', { name: 'child.mdx', exact: true }).frameLocator(FRAME)
  await expect(alone.locator('[data-resource-pixels="tall.excalidraw"] > svg')).toBeAttached({ timeout: 20_000 })
  await expect.poll(() => seen(alone)).toEqual({ text: '17px', drawing: 480 })
})

for (const stream of [true, false]) {
  test(`the first paint is already in the link's view (${stream ? 'streamed' : 'one reply'})`, async ({ page }) => {
    // Every width the first paragraph ever has, from the moment it exists.
    await page.addInitScript(() => {
      if (window === window.top) return
      const widths: number[] = []
      Object.assign(window, { seenWidths: widths })
      const look = () => {
        const paragraph = document.querySelector('.reading-document > p')
        if (paragraph) { const width = Math.round(paragraph.getBoundingClientRect().width); if (width && widths.at(-1) !== width) widths.push(width) }
        requestAnimationFrame(look)
      }
      look()
    })
    await setup(page, { stream, view: { width: 'wide', textSize: 'large' }, own: { width: 'standard', textSize: 'default', wideMedia: false, wideTables: false } })
    await openNote(page)
    const seen = await frame(page).locator('html').evaluate(() => (window as unknown as { seenWidths: number[] }).seenWidths)
    expect(seen).toEqual([1040])
  })
}

test('what is being read stays in place when the view changes', async ({ page }) => {
  await setup(page, { view: {} })
  await openNote(page)
  const target = frame(page).getByText('Paragraph 15,', { exact: false })
  await target.evaluate(element => { document.scrollingElement!.scrollTop += element.getBoundingClientRect().top - 5 })
  const top = () => target.evaluate(element => element.getBoundingClientRect().top)
  await expect.poll(top).toBeLessThan(10)
  const popup = await display(page)
  await popup.getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
  await expect.poll(async () => (await look(page)).drawing).toBe(2120)
  expect(Math.abs(await top() - 5)).toBeLessThan(8)
  await choose(page, 'Text size', 'Larger')
  await expect.poll(async () => (await look(page)).text).toBe('19px')
  expect(Math.abs(await top() - 5)).toBeLessThan(8)
  await popup.getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
  await expect.poll(async () => (await look(page)).drawing).toBe(480)
  expect(Math.abs(await top() - 5)).toBeLessThan(8)
})

const rows = Array.from({ length: 50 }, (_, index) => `| ${index + 1} | Row ${index + 1}, with enough words that a wider table puts them on fewer lines, which changes how tall every row is. | ${'More about this step. '.repeat(4)}|`).join('\n')
const inside = Array.from({ length: 24 }, (_, index) => `Inside ${index + 1}, a paragraph of the tab below its drawing, long enough to fill more than one line of the reading column.`).join('\n\n')
/** Every place is inside something the note's text has no positions in. */
const PLACES = `# Shared guide\n\nBefore.\n\n| Step | What happens | Notes |\n|---|---|---|\n${rows}\n\n<Tabs>\n  <Tab name="Overview">\n\n<Drawing src="tall.excalidraw" />\n\n${inside}\n\n  </Tab>\n</Tabs>\n\n${words}\n\n<Drawing src="last.excalidraw" />\n\n${words}\n`
for (const [name, label, find, at] of [
  ['a row of a long table', 'Wide tables', (note: Locator) => note.locator('tr', { hasText: 'Row 25,' }), 5],
  ['a paragraph inside Tabs, below a drawing', 'Full-height drawings and diagrams', (note: Locator) => note.getByText('Inside 5,', { exact: false }), 5],
  ['a drawing that is cut off, with its top out of sight', 'Full-height drawings and diagrams', (note: Locator) => note.locator('[data-resource-pixels="last.excalidraw"]'), -60],
  ['a paragraph with the end of a drawing above it', 'Full-height drawings and diagrams', (note: Locator) => note.getByText('Inside 1,', { exact: false }), 60],
  ['a paragraph with the lower half of a drawing above it', 'Full-height drawings and diagrams', (note: Locator) => note.getByText('Inside 1,', { exact: false }), 240],
] as const) {
  test(`${name} stays in place when the view changes`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await setup(page, { view: {}, content: PLACES, others: { 'last.excalidraw': TALL } })
    await openNote(page)
    await expect(frame(page).locator('[data-resource-pixels="last.excalidraw"] > svg')).toBeAttached({ timeout: 20_000 })
    const target = find(frame(page).locator('body'))
    const top = () => target.evaluate(element => element.getBoundingClientRect().top)
    const height = () => frame(page).locator('html').evaluate(() => document.scrollingElement!.scrollHeight)
    await expect.poll(async () => {
      await target.evaluate((element, to) => { document.scrollingElement!.scrollTop += element.getBoundingClientRect().top - to }, at)
      return Math.abs(await top() - at)
    }).toBeLessThan(2)
    const setting = (await display(page)).getByRole('switch', { name: label, exact: true })
    // On, and off again.
    for (let times = 0; times < 2; times++) {
      const before = await height()
      await setting.click()
      await expect.poll(async () => Math.abs(await height() - before)).toBeGreaterThan(200)
      // The browser's own adjustment, if any, comes with the next frames.
      await frame(page).locator('html').evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      expect(Math.abs(await top() - at)).toBeLessThan(8)
    }
  })
}

test('comment markers and the Comment button follow their text when the view changes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const thread = (n: number) => {
    const exact = `Paragraph ${n}, long enough`, start = NOTE.indexOf(exact), end = start + exact.length
    return { id: `c0000000-0000-4000-8000-00000000000${n}`, file_id: FILE, path: 'guide.mdx', file_deleted: false, file_version: 7,
      anchor: { kind: 'text', quote: { type: 'TextQuoteSelector', exact, prefix: NOTE.slice(start - 32, start), suffix: NOTE.slice(end, end + 32) }, position: { type: 'TextPositionSelector', start, end } },
      created_at: '2026-11-03T10:00:00Z', resolved_at: null, resolved_by: null, ask_agent: false,
      comments: [{ id: `d0000000-0000-4000-8000-00000000000${n}`, author: { user_id: 'b0000000-0000-4000-8000-000000000001', email: null, name: 'Visitor' }, via_agent: false, agent: null, body: `About paragraph ${n}`, created_at: '2026-11-03T10:00:00Z', edited_at: null, deleted_at: null, file_version: null }] }
  }
  await setup(page, { view: {}, threads: [thread(1), thread(3)] })
  await openNote(page)
  const markers = page.locator('.rendered-comment-rail button')
  await expect(markers).toHaveCount(2, { timeout: 20_000 })
  await frame(page).getByText('Paragraph 2,', { exact: false }).dblclick({ position: { x: 40, y: 12 } })
  // Over the selection: the other Comment controls are in the bar and the list.
  const comment = page.locator('button.absolute.z-10')
  await expect(comment).toBeVisible()
  /** How far each control is from its text, down the page. */
  const apart = async () => {
    const [first, second, button] = await Promise.all([markers.nth(0), markers.nth(1), comment].map(async control => { const box = (await control.boundingBox())!; return box.y + box.height / 2 }))
    const text = await frame(page).locator('html').evaluate(root => ({
      lines: ['1', '3'].map(n => { const line = root.querySelector(`[data-comment-thread$="${n}"]`)!.getClientRects()[0]; return (line.top + line.bottom) / 2 }),
      selected: getSelection()!.getRangeAt(0).getBoundingClientRect().top,
    }))
    return { markers: Math.max(Math.abs(first - text.lines[0]), Math.abs(second - text.lines[1])), button: Math.abs(button - text.selected), selected: text.selected }
  }
  const before = await apart()
  expect(before.markers).toBeLessThan(3)
  await display(page)
  await choose(page, 'Text size', 'Larger')
  await expect.poll(async () => (await apart()).selected).toBeGreaterThan(before.selected + 20)
  await expect.poll(async () => { const now = await apart(); return now.markers < 3 && Math.abs(now.button - before.button) < 8 }).toBe(true)
})

test("a component's dialog keeps its tall drawing inside the window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await setup(page, { view: { fullHeightDrawings: true }, content: `import {useState} from 'react'

export function Details({children}) {
  const [open, setOpen] = useState(false)
  return <div>
    <button type="button" onClick={() => setOpen(true)}>Open details</button>
    {open ? <div role="dialog" aria-modal="true" aria-label="Plan details" style={{position:'fixed',top:'50%',left:'50%',transform:'translate(-50%, -50%)',width:600,padding:24,background:'white',color:'black'}}>
      {children}
      <button type="button" onClick={() => setOpen(false)}>Done</button>
    </div> : null}
  </div>
}

# Shared guide

<Details>

<Drawing src="tall.excalidraw" />

</Details>

<Drawing src="tall.excalidraw" />
` })
  await openNote(page)
  await expect.poll(async () => Math.round((await frame(page).locator('[data-resource-pixels]').boundingBox())!.height)).toBe(2120)
  await frame(page).getByRole('button', { name: 'Open details', exact: true }).click()
  const dialog = frame(page).getByRole('dialog', { name: 'Plan details' })
  await expect(dialog.locator('[data-resource-pixels][data-clipped]')).toBeVisible()
  const box = (await dialog.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(800)
})

test('without site data the changes last while the page is open, through a failed check too', async ({ page, appErrors }) => {
  await page.addInitScript(() => {
    if (window === window.top) Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError') } })
  })
  const state = await setup(page, { view: {} })
  await openNote(page)
  await display(page)
  await choose(page, 'Text size', 'Larger')
  await expect.poll(async () => (await look(page)).text).toBe('19px')
  appErrors.expect('The shared file could not load.')
  state.failing = true
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByRole('heading', { name: 'Shared file unavailable' })).toBeVisible()
  state.failing = false
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await noteReady(page)
  await expect.poll(async () => (await look(page)).text).toBe('19px')
})

for (const width of [1280, 390, 320]) {
  test(`the controls fit and are accessible at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await setup(page, { view: {}, signedIn: true })
    await openNote(page)
    const bar = page.getByRole('group', { name: 'Shared file controls' })
    await expect(bar.getByRole('button', { name: 'Display', exact: true })).toBeVisible()
    const inside = async (box: { x: number; y: number; width: number; height: number } | null) => {
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(width)
      expect(box!.y).toBeGreaterThanOrEqual(0); expect(box!.y + box!.height).toBeLessThanOrEqual(700)
    }
    await inside(await bar.boundingBox())
    const popup = await display(page)
    await inside(await popup.boundingBox())
    const axe = await new AxeBuilder({ page }).include('[data-slot="popover-content"]').analyze()
    expect(axe.violations.map(violation => ({ id: violation.id, nodes: violation.nodes.map(node => node.target) }))).toEqual([])
    await page.keyboard.press('Escape')
    await expect(popup).toBeHidden()
    await expect(bar.getByRole('button', { name: 'Display', exact: true })).toBeFocused()
  })
}

test('the controls load only when asked for, and say so when they cannot', async ({ page, appErrors }) => {
  await setup(page, { view: {} })
  let asked = 0
  await page.route(/\/SharedDisplayControls-[^/]+\.js$/, route => { asked++; return route.abort() })
  await openNote(page)
  expect(asked).toBe(0)
  appErrors.expect('This could not load. Check your connection and try again.')
  await expect((await display(page)).getByRole('alert')).toContainText('This could not load.')
  expect(asked).toBeGreaterThan(0)
})

// Runs on the phones' own browsers too (tests/mobile), so it names no exact size.
test('a reader makes the text larger and shows a drawing whole', { tag: '@mobile-parity' }, async ({ page }) => {
  await setup(page, { view: {} })
  await openNote(page)
  await expect.poll(() => look(page)).toMatchObject({ drawing: 480, cut: true })
  const before = await look(page)
  const popup = await display(page)
  const place = (await popup.boundingBox())!
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  expect(place.x).toBeGreaterThanOrEqual(0); expect(place.x + place.width).toBeLessThanOrEqual(size.width)
  expect(place.y).toBeGreaterThanOrEqual(0); expect(place.y + place.height).toBeLessThanOrEqual(size.height)
  await popup.getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
  await choose(page, 'Text size', 'Larger')
  await expect.poll(async () => {
    const now = await look(page)
    return { whole: now.drawing! > 1000 && !now.cut, larger: parseFloat(now.text) > parseFloat(before.text) }
  }).toEqual({ whole: true, larger: true })
  expect(await stored(page, LINK_VIEW)).toEqual({ fullHeightDrawings: true, textSize: 'larger' })
})

test('scrolling the note keeps Display open, and a press on the note puts it away', { tag: '@mobile-parity' }, async ({ page, hasTouch }) => {
  await setup(page, { view: {} })
  await openNote(page)
  const popup = await display(page)
  await popup.getByRole('switch', { name: 'Wide tables', exact: true }).click()
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  // Phones have no wheel to turn.
  if (!hasTouch) {
    await page.mouse.move(40, 60)
    await page.mouse.wheel(0, 200)
    await expect.poll(() => frame(page).locator('html').evaluate(() => document.scrollingElement!.scrollTop)).toBeGreaterThan(50)
    await expect(popup).toBeVisible()
  }
  // Above the panel on a phone, beside it on a computer.
  if (hasTouch) await page.touchscreen.tap(size.width / 2, 30)
  else await page.mouse.click(200, 200)
  await expect(popup).toBeHidden()
  // The note keeps the focus the press gave it: closing does not pull it back to the button.
  await expect(page.locator(FRAME).first()).toBeFocused()
  // And it opens again.
  await display(page)
})

for (const density of [1, 2, 3]) {
  test.describe(`on a screen of density ${density}`, () => {
    test.use({ deviceScaleFactor: density })
    test('a drawing is as large as its canvas shows it at 100%, and full height never enlarges it', async ({ page }) => {
      const small = scene(box('a0', 0, 280, 180)), ordinary = scene(box('a0', 0, 620, 580))
      await setup(page, { view: {}, content: '# Shared guide\n\n<Drawing src="small.excalidraw" />\n\n<Drawing src="ordinary.excalidraw" />\n\n<Drawing src="tall.excalidraw" />\n', others: { 'small.excalidraw': small, 'ordinary.excalidraw': ordinary } })
      await openNote(page)
      const sizes = () => frame(page).locator('html').evaluate(root => ['small', 'ordinary', 'tall'].map(name => {
        const pixels = root.querySelector(`[data-resource-pixels="${name}.excalidraw"]`)!
        const picture = pixels.querySelector('svg')!.getBoundingClientRect()
        return `${Math.round(picture.width)}x${Math.round(picture.height)} in ${Math.round(pixels.getBoundingClientRect().height)}`
      }))
      await expect.poll(sizes).toEqual(['300x200 in 200', '512x480 in 480', '390x1590 in 480'])
      await (await display(page)).getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
      await expect.poll(sizes).toEqual(['300x200 in 200', '640x600 in 600', '520x2120 in 2120'])
    })
  })
}

const width = async (image: Locator) => Math.round((await image.boundingBox())!.width)
/** How wide a picture can be in its area: some systems keep a place for the scrollbar. */
const room = (area: Locator) => area.evaluate(element => element.clientWidth - 32)

for (const [device, size] of [['computer', { width: 1280, height: 800 }], ['phone', { width: 390, height: 800 }]] as const) {
  test(`a tall drawing's own link on a ${device} fits the window, or shows whole and scrolls`, async ({ page }) => {
    await page.setViewportSize(size)
    await setup(page, { path: 'tall.excalidraw', content: TALL, view: {} })
    await page.goto(link())
    const image = page.getByRole('img', { name: 'Shared drawing tall.excalidraw' })
    await expect(image).toBeVisible({ timeout: 20_000 })
    await expect.poll(async () => (await image.boundingBox())!.height).toBeLessThanOrEqual(800)
    const popup = await display(page)
    await expect(popup.getByRole('switch')).toHaveCount(1)
    await expect(popup.getByRole('combobox')).toHaveCount(0)
    await popup.getByRole('switch', { name: 'Full-height drawings and diagrams' }).click()
    const area = page.getByRole('group', { name: 'Shared drawing', exact: true })
    await expect(area).toBeVisible()
    await expect.poll(async () => await width(image) === Math.min(520, await room(area))).toBe(true)
    await page.keyboard.press('Escape')
    await area.focus()
    await page.keyboard.press('End')
    await expect.poll(() => area.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true)
    expect(await area.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
}

/** 4920 x 580 once drawn: a thin strip on a phone. */
const WIDE = scene(...Array.from({ length: 12 }, (_, index) => ({ ...box(`a${index}`, (index % 3) * 180, 300, 200), x: index * 420 })))
/** The part of the picture's width at a place across the window: 0 to 1. Its height still fits, so it stays in the middle. */
const at = (image: Locator, x: number) => image.evaluate((element, x) => {
  const box = element.getBoundingClientRect()
  return Math.round((x - box.x) / box.width * 100) / 100
}, x)

for (const full of [false, true])
  test(`a wide drawing's own link on a phone opens whole and zooms in${full ? ', also at full height' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await setup(page, { path: 'wide.excalidraw', content: WIDE, view: { fullHeightDrawings: full } })
    await page.goto(link())
    const image = page.getByRole('img', { name: 'Shared drawing wide.excalidraw' })
    const area = page.getByRole('group', { name: 'Shared drawing', exact: true })
    const zoom = page.getByRole('group', { name: 'Zoom', exact: true })
    await expect(image).toBeVisible({ timeout: 20_000 })
    const whole = await room(area)
    await expect.poll(() => width(image)).toBe(whole)
    await expect(zoom.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
    expect(await area.evaluate(element => [element.scrollWidth > element.clientWidth, element.scrollHeight > element.clientHeight])).toEqual([false, false])
    // The middle stays in the middle, and the browser scrolls to the rest.
    for (let step = 0; step < 8; step++) await zoom.getByRole('button', { name: 'Zoom in' }).click()
    await expect.poll(() => width(image)).toBeGreaterThan(2000)
    expect(await at(image, whole / 2 + 16)).toBe(0.5)
    await area.evaluate(element => element.scrollTo({ left: 0 }))
    expect((await image.boundingBox())!.x).toBeGreaterThanOrEqual(0)
    // With Ctrl held the wheel zooms where the pointer is.
    await page.mouse.move(120, 330)
    const before = await at(image, 120)
    const small = await width(image)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -40)
    await page.keyboard.up('Control')
    await expect.poll(() => width(image)).toBeGreaterThan(small)
    expect(await at(image, 120)).toBe(before)
    expect(await new AxeBuilder({ page }).analyze().then(result => result.violations)).toEqual([])
    await zoom.getByRole('button', { name: 'Fit', exact: true }).click()
    await expect.poll(() => width(image)).toBe(whole)
    await expect(area).toBeVisible()
    await area.focus()
    await page.keyboard.press('+')
    await expect.poll(() => width(image)).toBeGreaterThan(400)
    await page.keyboard.press('0')
    await expect.poll(() => width(image)).toBe(whole)
  })

test.describe('with two fingers', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 800 } })
  test('a pinch zooms a shared drawing where the fingers are, and one finger scrolls it', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Playwright cannot send a pinch to Firefox')
    await setup(page, { path: 'wide.excalidraw', content: WIDE, view: {} })
    await page.goto(link())
    const image = page.getByRole('img', { name: 'Shared drawing wide.excalidraw' })
    await expect(image).toBeVisible({ timeout: 20_000 })
    const area = page.getByRole('group', { name: 'Shared drawing', exact: true })
    await expect.poll(async () => await width(image) === await room(area)).toBe(true)
    const session = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...points: [number, number][]) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })
    const before = await at(image, 100)
    await touch('touchStart', [90, 330], [110, 330])
    for (let apart = 20; apart <= 160; apart += 10) await touch('touchMove', [100 - apart / 2, 330], [100 + apart / 2, 330])
    await touch('touchEnd')
    await expect.poll(() => width(image)).toBeGreaterThan(2500)
    expect(await at(image, 100)).toBe(before)
    // The page itself did not zoom.
    expect(await page.evaluate(() => visualViewport!.scale)).toBe(1)
    const left = await area.evaluate(element => element.scrollLeft)
    await touch('touchStart', [300, 330])
    for (let x = 290; x >= 100; x -= 10) await touch('touchMove', [x, 330])
    await touch('touchEnd')
    await expect.poll(() => area.evaluate(element => element.scrollLeft)).toBeGreaterThan(left + 100)
  })
})

test.describe('on a computer', () => {
  const NORMAL = scene(box('a0', 0, 300), { ...box('a1', 500, 300), x: 700 })
  async function openDrawing(page: Page, path = 'normal.excalidraw') {
    await setup(page, { path, content: NORMAL })
    await page.goto(link())
    const image = page.getByRole('img', { name: `Shared drawing ${path}` })
    await expect(image).toBeVisible({ timeout: 20_000 })
    return { image, area: page.getByRole('group', { name: 'Shared drawing', exact: true }), zoom: page.getByRole('group', { name: 'Zoom', exact: true }) }
  }

  test('a drawing zoomed as far as it goes stays where it is scrolled to, and the keys go on working on its buttons', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    const { image, area, zoom } = await openDrawing(page)
    const largest = zoom.getByRole('button', { name: 'Zoom in' })
    await largest.focus()
    for (let press = 0; press < 14; press++) await page.keyboard.press('Enter')
    await expect(largest).toBeDisabled()
    await expect(largest).toBeFocused()
    await page.keyboard.press('+')
    await area.evaluate(element => element.scrollTo(0, 0))
    const source = await image.getAttribute('src')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(image).not.toHaveAttribute('src', source!)
    expect(await area.evaluate(element => [element.scrollLeft, element.scrollTop])).toEqual([0, 0])
    await page.keyboard.press('0')
    await expect.poll(() => area.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true)
  })

  test('a drawing zoomed all the way out still fits after the window gets smaller, and can be seen in a very low one', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 1000 })
    const { image, area, zoom } = await openDrawing(page)
    await zoom.getByRole('button', { name: 'Zoom in' }).click()
    await zoom.getByRole('button', { name: 'Zoom out' }).click()
    await expect(zoom.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
    await page.setViewportSize({ width: 500, height: 600 })
    await expect.poll(() => area.evaluate(element => [element.scrollWidth <= element.clientWidth, element.scrollHeight <= element.clientHeight])).toEqual([true, true])
    // A small screen at 400% zoom.
    await page.setViewportSize({ width: 320, height: 150 })
    await expect.poll(async () => (await image.boundingBox())!.height).toBeGreaterThan(100)
  })

  for (const width of [860, 1000, 1280])
    test(`a long file name leaves the zoom buttons free at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      const { zoom } = await openDrawing(page, 'plans/Customer onboarding and billing with every error path, second revision after the review.excalidraw')
      await zoom.getByRole('button', { name: 'Zoom in' }).click()
      await expect(zoom.getByRole('button', { name: 'Zoom out' })).toBeEnabled()
      expect(await zoom.evaluate(group => [...group.querySelectorAll('button')].map(button => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(x + 2, y + height / 2)) && button.contains(document.elementFromPoint(x + width - 2, y + height / 2))
      }))).toEqual([true, true, true, true])
    })

  test('a pinch on a trackpad in Safari zooms a drawing', async ({ page }) => {
    const { image, area } = await openDrawing(page)
    const before = await width(image)
    // Only Safari sends these events, so the test makes them.
    await area.evaluate(element => {
      const { x, y } = element.querySelector('img')!.getBoundingClientRect()
      for (const [type, scale] of [['gesturestart', 1], ['gesturechange', 1.5], ['gesturechange', 2]] as const)
        element.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: x + 10, clientY: y + 10 }))
    })
    await expect.poll(async () => Math.abs(await width(image) - before * 2)).toBeLessThan(3)
  })
})

test('a shared drawing is dark in dark mode, as its canvas is', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await setup(page, { path: 'tall.excalidraw', content: TALL, view: {} })
  await page.goto(link())
  const image = page.getByRole('img', { name: 'Shared drawing tall.excalidraw' })
  await expect(image).toBeVisible({ timeout: 20_000 })
  /** The brightness, 0 to 255, of the empty part between its boxes. */
  const paper = () => image.evaluate(async (element: HTMLImageElement) => {
    await element.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: 52, height: 212 })
    const context = canvas.getContext('2d')!
    context.drawImage(element, 0, 0, 52, 212)
    return context.getImageData(26, 50, 1, 1).data[0]
  })
  await expect.poll(paper).toBeGreaterThan(240)
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(paper).toBeLessThan(40)
})
