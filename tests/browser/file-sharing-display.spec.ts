import AxeBuilder from './axe.ts'
import { expect, test, type Page, type Route } from './fixtures.ts'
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

async function setup(page: Page, options: { view?: View; views?: Record<string, View>; path?: string; content?: string; others?: Record<string, string>; own?: View; signedIn?: boolean; stream?: boolean } = {}) {
  await fakeSupabase(page)
  if (options.signedIn) await signedIn(page)
  if (options.own) await page.addInitScript(([key, value]) => { if (window === window.top && !localStorage.getItem(key)) localStorage.setItem(key, value) }, [OWN_READING, JSON.stringify(options.own)] as const)
  const path = options.path ?? 'guide.mdx'
  const state = { view: options.view, calls: [] as { name: string; args: Record<string, unknown> }[] }
  const share = { id: SHARE, file_id: FILE, path, version: 7, revision: 7, archived: false }
  const files = [{ id: FILE, path, content: options.content ?? NOTE, version: 7 },
    ...Object.entries({ ...(path === 'guide.mdx' ? { 'tall.excalidraw': TALL } : {}), ...options.others })
      .map(([other, content], index) => ({ id: `f0000000-0000-4000-8000-00000000000${index + 2}`, path: other, content, version: 7 }))]
  const json = (route: Route, value: unknown) => route.fulfill({ headers: CORS, contentType: 'application/json', body: JSON.stringify(value) })
  await page.route(`${SUPABASE}/functions/v1/file-share`, route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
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
    return json(route, { share_id: SHARE, file_id: FILE, file_version: 7, archived: false, can_moderate: false, threads: [] })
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
    await expect.poll(async () => Math.round((await image.boundingBox())!.width)).toBe(Math.min(520, size.width - 32))
    await page.keyboard.press('Escape')
    await area.focus()
    await page.keyboard.press('End')
    await expect.poll(() => area.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 1)).toBe(true)
    expect(await area.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
}
