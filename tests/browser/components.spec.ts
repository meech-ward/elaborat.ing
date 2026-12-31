import AxeBuilder from "./axe.ts"
import { expect, test, type Page } from "./fixtures.ts"
import { fakeSupabase, person, signedIn, type FakeSupabase } from "./fake-supabase.ts"
import { APP_URL } from "./urls.ts"
import { showView } from "./views.ts"

/** Wait for the explorer (a desktop opens with it shown). */
async function showExplorer(page: Page) {
  await expect(page.getByRole("navigation", { name: "Workspace files" }).first()).toBeVisible()
}

// Components in rendered notes: defined in the note, or imported from other
// project files with `workspace:` specifiers. Modules load from their saved
// copies, run only inside the isolated preview frame, and follow changes made
// in other tabs or brought in by sync.

// Each journey loads the full editor (Monaco and the note frame), which is slow on small CI machines.
test.describe.configure({ timeout: 60_000 })

/** A module whose file name needs care: spaces, and `%`, `#` and `?`, which URLs treat specially. */
const MODULE = "components/Release card 100% #1?.mdx"
const releaseCard = (body = `<section className="release-card"><h3>{title}</h3><p>{count} items, {ready ? "ready" : "waiting"}</p></section>`) => `export const ReleaseCard = ({ title, count, ready }) => ${body}

export const componentMeta = {
  ReleaseCard: {
    description: "Release status",
    props: {
      title: { type: "string", default: "Review" },
      count: { type: "number", default: 3 },
      ready: { type: "boolean", default: true },
    },
  },
}
`
const importCard = `import { ReleaseCard } from "workspace:${MODULE}"\n\n`

const PREVIEW = 'iframe[title="Isolated document preview"]'
const projectUrl = (id: string, path?: string) => new URL(`projects/${id}${path ? `/${path}` : ""}`, APP_URL).href
const frameOf = (page: Page) => page.frameLocator(PREVIEW)
const editorText = (page: Page) => page.locator(".monaco-editor:visible .view-lines").first()
const unsaved = (page: Page, path: string) => page.getByRole("tab", { name: `${path}, unsaved changes` })

async function openProject(page: Page, files: Record<string, string>, path: string, phone = false) {
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Components")
  await remote.saveFiles(id, crypto.randomUUID(), Object.entries(files).map(([file, content]) => ({ op: "put" as const, path: file, content })))
  await signedIn(page)
  await page.goto(projectUrl(id, path))
  // On a phone the open file fills the screen; its Back button leads to the files screen.
  if (phone) await expect(page.getByRole("button", { name: "Back to files and projects" })).toBeVisible({ timeout: 15_000 })
  else await expect(page.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  return { fake, id }
}

async function rendered(page: Page) {
  await showView(page, "Rendered")
  await expect(page.locator(PREVIEW)).toBeVisible()
}

async function save(page: Page) {
  await page.getByRole("button", { name: "File actions" }).click()
  await page.getByRole("menuitem", { name: "Save" }).click()
}

/** Put the caret at the end of the visible source editor. */
async function endOfSource(page: Page) {
  await editorText(page).click()
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End")
}

/** Replace the text on the last line of the visible source editor. */
async function replaceLastLine(page: Page, text: string) {
  await endOfSource(page)
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+ArrowLeft" : "Shift+Home")
  await page.keyboard.press("Delete")
  if (text) await page.keyboard.type(text)
  await page.keyboard.press("Escape")
}

/** A module saved on the server by another device, announced to the open project. */
async function saveElsewhere(fake: FakeSupabase, id: string, path: string, content: string) {
  const version = fake.server.projects.get(id)!.files.get(path)!.version
  const saved = await fake.server.remote(person.id).saveFiles(id, crypto.randomUUID(), [{ op: "put", path, content, base_version: version }])
  fake.signal(id, saved.project.revision)
}

const aliased = `import { ReleaseCard as Release } from "workspace:${MODULE}"

export const Greeting = ({ name }) => <p className="greeting">Hello, {name}!</p>

<Greeting name="team" />

<Release title="Launch" count={2} ready={false} />
`

test("a local component and an aliased import from an awkwardly named module both render", async ({ page }) => {
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(), "notes/aliases.mdx": aliased }, "notes/aliases.mdx")
  await rendered(page)
  const frame = frameOf(page)
  await expect(frame.locator("p.greeting")).toHaveText("Hello, team!")
  await expect(frame.locator("section.release-card h3")).toHaveText("Launch")
  await expect(frame.locator("section.release-card p")).toHaveText("2 items, waiting")
  expect(fake.server.content(id, "notes/aliases.mdx")).toBe(aliased)
})

const chartNote = `# Orders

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

test("charts and code highlighting load into the frame the first time a note shows them", async ({ page }) => {
  const loaded: string[] = []
  page.on("request", (request) => {
    const part = /\/assets\/(charts|highlighter)-[^/]+\.js$/.exec(new URL(request.url()).pathname)?.[1]
    if (part) loaded.push(part)
  })
  // A note with neither loads neither.
  await openProject(page, { "notes/plain.mdx": "# Plain\n\nJust words.\n", "notes/chart.mdx": chartNote }, "notes/plain.mdx")
  await rendered(page)
  await expect(frameOf(page).getByText("Just words.")).toBeVisible()
  // Nor does the note with a chart and a code block while it shows its source.
  await page.getByRole("button", { name: "notes/chart.mdx", exact: true }).click()
  await expect(page.locator(".monaco-editor:visible")).toBeVisible()
  expect(loaded).toEqual([])

  await showView(page, "Rendered")
  const frame = page.frameLocator(`${PREVIEW}:visible`)
  // Each slice in its own colour: Recharts still finds the Cells.
  const slices = frame.getByRole("group", { name: "Fruit orders" }).locator(".recharts-pie-sector path")
  await expect(slices).toHaveCount(2)
  expect(await slices.evaluateAll((paths) => paths.map((path) => path.getAttribute("fill")))).toEqual(["var(--color-apples)", "var(--color-pears)"])
  await expect(frame.locator(".document-code-highlight .shiki")).toContainText("const total = 40 + 35")
  expect(loaded.sort()).toEqual(["charts", "highlighter"])
})

test("a chart shown later comes up in a note that links to a web font, which the frame blocks", async ({ page }) => {
  const chart = chartNote.slice(chartNote.indexOf("<ChartContainer"), chartNote.indexOf("```js"))
  const note = `import { useState } from "react"

export const Report = ({ children }) => {
  const [step, setStep] = useState(0)
  return <div>
    {step < 2 && <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" />}
    <button onClick={() => setStep(step + 1)}>{step === 0 ? "Show the chart" : "Take the font away"}</button>
    {step > 0 && children}
    {step > 1 && <p className="done">No font</p>}
  </div>
}

<Report>
${chart}</Report>
`
  const blocked = page.waitForEvent("console", { predicate: (message) => message.text().includes("fonts.googleapis.com"), timeout: 40_000 })
  await openProject(page, { "report.mdx": note }, "report.mdx")
  await rendered(page)
  await blocked
  const frame = frameOf(page)
  await frame.getByRole("button", { name: "Show the chart" }).click()
  await expect(frame.getByRole("group", { name: "Fruit orders" }).locator(".recharts-pie-sector path")).toHaveCount(2)
  // The note's own link is left as it was, for the note to take away.
  await frame.getByRole("button", { name: "Take the font away" }).click()
  await expect(frame.locator("p.done")).toHaveText("No font")
})

test("in the source view, typing <Rel offers the imported component with its default props", async ({ page, appErrors }) => {
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(), "notes/source.mdx": importCard }, "notes/source.mdx")
  // Provisional prose can appear before imported metadata. Hints must still
  // arrive if Source becomes incomplete while that metadata is preparing.
  await rendered(page)
  await showView(page, "Source")
  await endOfSource(page)
  const suggestions = page.getByRole("listbox", { name: "Suggest" })
  const offered = suggestions.getByRole("option", { name: /^ReleaseCard\b/ }).or(suggestions.getByRole("listitem", { name: /^ReleaseCard\b/ }))
  appErrors.expect(/^(?:Render error: |Source check: Invalid MDX: )Expected a closing tag for `<Rel>` \(3:1-3:6\) Source is unchanged and remains editable\.$/)
  await page.keyboard.type("<Rel")
  if (!(await offered.isVisible())) await page.keyboard.press("Control+Space")
  await expect(offered).toBeVisible()
  await page.keyboard.press("Enter")
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, "notes/source.mdx")).toBe(`${importCard}<ReleaseCard title="Review" count={3} ready={true} />`)
  await expect(page.getByRole("alert").filter({ hasText: /^(?:Render error:|Source check:)/ })).toHaveCount(0)
})

test("the prop controls change the output, and saving changes only those props", async ({ page }) => {
  const note = `${importCard}Fish &amp; chips, as written.\n\n<ReleaseCard title="Review" count={3} ready={true} />\n`
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(), "notes/props.mdx": note }, "notes/props.mdx")
  await rendered(page)
  const frame = frameOf(page)
  const card = frame.locator("section.release-card")
  await expect(card.locator("p")).toHaveText("3 items, ready")
  await expect(frame.getByText("Fish & chips, as written.")).toBeVisible()

  const title = frame.getByLabel("ReleaseCard title")
  await title.fill("Ship & tell")
  await title.press("Tab")
  await expect(card.locator("h3")).toHaveText("Ship & tell")
  const count = frame.getByLabel("ReleaseCard count")
  await count.fill("12")
  await count.press("Tab")
  await expect(card.locator("p")).toHaveText("12 items, ready")
  // The checkbox shows the saved value, so it changes once the edit comes back.
  const ready = frame.getByLabel("ReleaseCard ready")
  await ready.click()
  await expect(card.locator("p")).toHaveText("12 items, waiting")
  await expect(ready).not.toBeChecked()

  await save(page)
  await expect.poll(() => fake.server.content(id, "notes/props.mdx")).toBe(
    `${importCard}Fish &amp; chips, as written.\n\n<ReleaseCard title="Ship &amp; tell" count={12} ready={false} />\n`,
  )
})

test("a box in a component of one's own, clicked right after typing in one of its fields, is ticked", async ({ page }) => {
  // The press sends what was typed, and the component is made anew with it: before the button is up, or after.
  const box = `<section className="release-card"><h3>{title}</h3><p>{ready ? "ready" : "waiting"}</p><label><input type="checkbox" /> <span>Seen</span></label></section>`
  const note = `${importCard}Intro.\n\n<ReleaseCard title="Launch" count={2} ready={false} />\n`
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(box), "notes/box.mdx": note }, "notes/box.mdx")
  await rendered(page)
  const frame = frameOf(page)
  const card = frame.locator("section.release-card"), title = frame.getByLabel("ReleaseCard title")
  await title.fill("Launch 1")
  await card.getByText("Seen").click()
  await expect(card.locator("h3")).toHaveText("Launch 1")
  await expect(card.getByRole("checkbox")).toBeChecked()
  await expect(card.getByRole("checkbox")).toBeFocused()
  await page.keyboard.press("Space")
  await expect(card.getByRole("checkbox")).not.toBeChecked()

  await title.fill("Launch 2")
  const ready = (await frame.getByLabel("ReleaseCard ready").boundingBox())!
  await page.mouse.move(ready.x + ready.width / 2, ready.y + ready.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(100)
  await page.mouse.up()
  await expect(card.locator("p")).toHaveText("ready")
  await expect(card.locator("h3")).toHaveText("Launch 2")
  await save(page)
  await expect.poll(() => fake.server.content(id, "notes/box.mdx")).toBe(note.replace("Launch", "Launch 2").replace("false", "true"))
})

test("Insert block lists the local and imported components, and inserts one", async ({ page }) => {
  const note = `${importCard}export const Greeting = ({ name }) => <p className="greeting">Hello, {name}!</p>\n\nIntro.\n`
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(), "notes/insert.mdx": note }, "notes/insert.mdx")
  await rendered(page)
  const frame = frameOf(page)
  await expect(frame.getByText("Intro.")).toBeVisible()
  await frame.getByRole("button", { name: "+ Insert block" }).click()
  const dialog = frame.getByRole("dialog", { name: "Insert block" })
  const type = dialog.getByLabel("Block type")
  await expect(type.locator("option")).toContainText(["Paragraph", "Greeting", "ReleaseCard"])
  await type.selectOption("ReleaseCard")
  await expect(dialog).toContainText("Release status")
  await dialog.getByRole("button", { name: "Insert", exact: true }).click()
  await expect(frame.locator("section.release-card h3")).toHaveText("Review")
  await expect(frame.locator("section.release-card p")).toHaveText("3 items, ready")

  await save(page)
  await expect.poll(async () => fake.server.content(id, "notes/insert.mdx")?.trimEnd()).toBe(
    `${note.trimEnd()}\n\n<ReleaseCard title="Review" count={3} ready={true} />`,
  )
})

test("right-click offers local and imported components and inserts their defaults at that paragraph", async ({ page }) => {
  const intro = "Intro."
  const note = `${importCard}export const Greeting = ({ name }) => <p className="greeting">Hello, {name}!</p>\n\n${intro}\n\nUntouched tail.\n`
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(), "notes/context-insert.mdx": note }, "notes/context-insert.mdx")
  await rendered(page)
  const frame = frameOf(page)
  await frame.getByText(intro, { exact: true }).click({ button: "right" })
  const menu = frame.getByRole("menu", { name: "Insert block" })
  await expect(menu.getByRole("menuitem", { name: "Greeting", exact: true })).toBeVisible()
  await menu.getByRole("menuitem", { name: "ReleaseCard", exact: true }).click()
  await expect(menu).toBeHidden()
  await expect(frame.locator("section.release-card h3")).toHaveText("Review")
  await expect(frame.locator("section.release-card p")).toHaveText("3 items, ready")

  await save(page)
  await expect.poll(() => fake.server.content(id, "notes/context-insert.mdx")).toBe(
    note.replace(intro, `${intro}\n\n<ReleaseCard title="Review" count={3} ready={true} />\n\n`),
  )
})

test("right-click Drawing chooses an existing file and keeps the clicked insertion position", async ({ page }) => {
  const scene = JSON.stringify({ type: "excalidraw", version: 2, elements: [
    { id: "box", type: "rectangle", x: 0, y: 0, width: 120, height: 60, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent",
      fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, index: "a0",
      roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false },
  ], appState: {}, files: {} })
  const note = "# Drawings\n\nClick here.\n\nUntouched tail.\n"
  const { fake, id } = await openProject(page, { "art/sketch.excalidraw": scene, "notes/drawing-insert.mdx": note }, "notes/drawing-insert.mdx")
  await rendered(page)
  const frame = frameOf(page)
  await frame.getByText("Click here.", { exact: true }).click({ button: "right" })
  await frame.getByRole("menu", { name: "Insert block" }).getByRole("menuitem", { name: "Drawing", exact: true }).click()
  const dialog = frame.getByRole("dialog", { name: "Insert block" })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel("Block type")).toHaveValue("Drawing")
  await expect(dialog.getByLabel("Insert position").locator("option:checked")).toHaveText("After block 2")
  await expect(dialog.getByRole("button", { name: "Insert", exact: true })).toBeDisabled()
  await dialog.getByLabel("Resource file").selectOption("art/sketch.excalidraw")
  await dialog.getByRole("button", { name: "Insert", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(frame.locator('[data-resource-pixels="art/sketch.excalidraw"] svg')).toBeVisible({ timeout: 30_000 })

  await save(page)
  await expect.poll(() => fake.server.content(id, "notes/drawing-insert.mdx")).toBe(
    note.replace("Click here.", 'Click here.\n\n<Drawing src="art/sketch.excalidraw" />\n\n'),
  )
})

const probe = `import { useEffect, useState } from "react"

export const Probe = () => {
  const [network, setNetwork] = useState("pending")
  useEffect(() => {
    fetch("https://probe.example/data").then(() => setNetwork("network reached"), () => setNetwork("network blocked"))
  }, [])
  let parent = "parent page read"
  try { void window.parent.document.title } catch { parent = "parent page blocked" }
  let storage = "storage written"
  try { localStorage.setItem("probe", "written") } catch { storage = "storage blocked" }
  return <ul className="probe"><li>{parent}</li><li>{storage}</li><li>{network}</li></ul>
}
`

test("inside the preview frame, the parent page, storage and the network are out of reach", async ({ page }) => {
  // Were the request allowed, it would succeed: the test can tell the difference.
  const reached: string[] = []
  await page.route("https://probe.example/**", (route) => {
    reached.push(route.request().url())
    return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, body: "open" })
  })
  const note = `import { Probe } from "workspace:components/probe.mdx"\n\n<Probe />\n`
  await openProject(page, { "components/probe.mdx": probe, "notes/probe.mdx": note }, "notes/probe.mdx")
  await rendered(page)
  const items = frameOf(page).locator("ul.probe li")
  await expect(items).toHaveText(["parent page blocked", "storage blocked", "network blocked"])
  expect(reached).toEqual([])
})

test("a failed component keeps independent prose readable with protected placeholders and recovers when fixed", async ({ page, appErrors }) => {
  const notePath = "notes/errors.mdx"
  const note = `${importCard}# Error recovery\n\nIndependent prose stays readable.\n\n<ReleaseCard title="Launch" count={2} ready={false} />\n`
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(), [notePath]: note }, notePath)
  await rendered(page)
  const frame = frameOf(page)
  await expect(frame.locator("section.release-card h3")).toHaveText("Launch")
  await expect(frame.getByLabel("ReleaseCard title")).toBeVisible()
  const alert = page.getByRole("tabpanel", { name: notePath }).getByRole("alert")

  // Open the module in another tab, and save it broken.
  await showExplorer(page)
  await page.getByRole("button", { name: "components", exact: true, expanded: false }).click()
  await page.getByRole("button", { name: MODULE, exact: true }).click()
  await expect(page.getByRole("tab", { name: MODULE })).toHaveAttribute("aria-selected", "true")
  const saveModule = async (lastLine: string) => {
    await page.getByRole("tab", { name: MODULE }).click()
    await replaceLastLine(page, lastLine)
    await save(page)
    await expect(unsaved(page, MODULE)).toHaveCount(0)
    await expect.poll(() => fake.server.content(id, MODULE)).toBe(releaseCard() + lastLine)
    await page.getByRole("tab", { name: notePath }).click()
  }

  appErrors.expect("Could not parse import/exports with acorn")
  await saveModule("export const = 1")
  await expect(alert).toBeVisible()
  await expect(page.locator(PREVIEW)).toBeVisible()
  await expect(frame.getByRole("heading", {name: "Error recovery"})).toBeVisible()
  await expect(frame.getByText("Independent prose stays readable.", {exact: true})).toBeVisible()
  await expect(frame.getByRole("status").filter({hasText: "Component unavailable"})).toBeVisible()
  await expect(frame.locator("section.release-card")).toHaveCount(0)
  await expect(frame.getByLabel("ReleaseCard title")).toHaveCount(0)
  await expect(frame.locator('[contenteditable="true"]')).toHaveCount(0)

  appErrors.expect("notDefined is not defined")
  await saveModule("export const missing = notDefined()")
  await expect(alert).toContainText("notDefined")
  await expect(page.locator(PREVIEW)).toBeVisible()
  await expect(frame.getByRole("heading", {name: "Error recovery"})).toBeVisible()
  await expect(frame.getByText("Independent prose stays readable.", {exact: true})).toBeVisible()
  await expect(frame.getByRole("status").filter({hasText: "Component unavailable"})).toBeVisible()
  await expect(frame.locator("section.release-card")).toHaveCount(0)
  await expect(frame.getByLabel("ReleaseCard title")).toHaveCount(0)
  await expect(frame.locator('[contenteditable="true"]')).toHaveCount(0)

  await saveModule("")
  await expect(alert).toBeHidden()
  await expect(frame.locator("section.release-card h3")).toHaveText("Launch")
  await expect(frame.getByLabel("ReleaseCard title")).toBeVisible()
  await expect.poll(() => fake.server.content(id, MODULE)).toBe(releaseCard())
  expect(fake.server.content(id, notePath)).toBe(note)
  await expect(unsaved(page, notePath)).toHaveCount(0)
})


test("editing failed inline MDX source retries its checked preview without stale runtime errors", async ({page, appErrors}) => {
  appErrors.expect("notDefined is not defined")
  const path = "notes/source-recovery.mdx"
  const safe = "# Source recovery\n\nIndependent prose survives a runtime failure.\n\n"
  const {fake, id} = await openProject(page, {[path]: safe + "export const broken = notDefined()"}, path)
  await rendered(page)
  const alert = page.getByRole("tabpanel", {name: path}).getByRole("alert")
  await expect(alert).toContainText("notDefined")
  await expect(frameOf(page).getByRole("heading", {name: "Source recovery"})).toBeVisible()
  await expect(frameOf(page).getByText("Independent prose survives a runtime failure.", {exact: true})).toBeVisible()
  await expect(frameOf(page).locator('[contenteditable="true"]')).toHaveCount(0)
  await showView(page, "Source")
  await replaceLastLine(page, "")
  await rendered(page)
  await expect(alert).toBeHidden()
  await expect(frameOf(page).getByRole("heading", {name: "Source recovery"})).toBeVisible()
  await expect(frameOf(page).locator('[contenteditable="true"]')).toBeVisible()
  await save(page)
  await expect.poll(() => fake.server.content(id, path)).toBe(safe)
})

test("a module changed on another device reaches the open note through sync", async ({ page }) => {
  const note = `${importCard}<ReleaseCard title="Launch" count={2} ready={false} />\n`
  const { fake, id } = await openProject(page, { [MODULE]: releaseCard(), "notes/sync.mdx": note }, "notes/sync.mdx")
  await rendered(page)
  const card = frameOf(page).locator("section.release-card")
  await expect(card.locator("p")).toHaveText("2 items, waiting")

  await saveElsewhere(fake, id, MODULE, releaseCard(`<section className="release-card"><h3>{title}</h3><p>{count} to go, {ready ? "ready" : "not yet"}</p></section>`))
  await expect(card.locator("p")).toHaveText("2 to go, not yet")
  await expect(card.locator("h3")).toHaveText("Launch")
  expect(fake.server.content(id, "notes/sync.mdx")).toBe(note)
  await expect(unsaved(page, "notes/sync.mdx")).toHaveCount(0)
})

test("a module saved in another browser tab reaches the open note when its change signal arrives", async ({ page, context }) => {
  const stamp = `export const Stamp = () => <p className="stamp">{version}</p>\n\nexport const version = "one"`
  const notePath = "notes/stamp.mdx"
  const note = `import { Stamp } from "workspace:components/stamp.mdx"\n\n<Stamp />\n`
  const { fake, id } = await openProject(page, { "components/stamp.mdx": stamp, [notePath]: note }, notePath)
  await rendered(page)
  const output = frameOf(page).locator("p.stamp")
  await expect(output).toHaveText("one")

  // The same person edits the module in another tab, which saves it on the device and syncs it.
  const other = await context.newPage()
  await fakeSupabase(other, { server: fake.server })
  await signedIn(other)
  await other.goto(projectUrl(id, "components/stamp.mdx"))
  await expect(other.getByRole("status").filter({ hasText: "Synced" })).toBeVisible({ timeout: 15_000 })
  await replaceLastLine(other, 'export const version = "two"')
  await save(other)
  await expect.poll(() => fake.server.content(id, "components/stamp.mdx")).toBe(stamp.replace('"one"', '"two"'))

  // The server announces the change, as Realtime does, and the open note follows.
  fake.signal(id, fake.server.projects.get(id)!.revision)
  await expect(output).toHaveText("two")
  expect(fake.server.content(id, notePath)).toBe(note)
})

const TALLY = "components/tally.mdx"
const tally = `import { useEffect, useState as useCount } from "react"

export const Tally = ({ name }) => {
  const [count, setCount] = useCount(0)
  useEffect(() => () => { (window.cleanups ??= []).push(name) }, [name])
  return <button type="button" className="tally" onClick={() => setCount(count + 1)}>{name}: {count}</button>
}
`
const stateNote = `import { useEffect, useState } from "react"
import { Tally } from "workspace:${TALLY}"


export const Toggle = ({ name }) => {
  const [on, setOn] = useState(false)
  useEffect(() => () => { (window.cleanups ??= []).push(name) }, [name])
  return <button type="button" className="toggle" onClick={() => setOn(!on)}>{name} {on ? "on" : "off"}</button>
}

<Toggle name="local" />

<Tally name="imported" />`

/** Names whose effect cleanups have run in the preview frame. */
const cleanups = (page: Page) => frameOf(page).locator(":root").evaluate(() => (window as unknown as { cleanups?: string[] }).cleanups ?? [])
const forgetCleanups = (page: Page) => frameOf(page).locator(":root").evaluate(() => {
  Object.assign(window, { cleanups: [] })
})

test("components keep their own state, clicks never edit the note, and replaced or removed components clean up", async ({ page }) => {
  const notePath = "notes/state.mdx"
  const { fake, id } = await openProject(page, { [TALLY]: tally, [notePath]: stateNote }, notePath)
  await rendered(page)
  const frame = frameOf(page)
  const toggle = frame.locator("button.toggle")
  const counter = frame.locator("button.tally")
  await expect(toggle).toHaveText("local off")
  await expect(counter).toHaveText("imported: 0")

  await counter.click()
  await counter.click()
  await toggle.click()
  await expect(counter).toHaveText("imported: 2")
  await expect(toggle).toHaveText("local on")
  await counter.click()
  await expect(counter).toHaveText("imported: 3")
  await expect(toggle).toHaveText("local on")
  // Clicks are not edits: give any edit time to arrive, then check none did.
  await page.waitForTimeout(500)
  await expect(unsaved(page, notePath)).toHaveCount(0)
  expect(await cleanups(page)).toEqual([])

  // Replace the imported component with another local one. Typed a key at a
  // time, the half-typed tag does not compile for a moment, but no error shows.
  await page.getByRole("button", { name: "Source" }).click()
  await replaceLastLine(page, '<Toggle name="swap" />')
  await rendered(page)
  await expect(frame.locator("button.toggle").filter({ hasText: "swap" })).toHaveText("swap off")
  await expect(counter).toHaveCount(0)
  await expect.poll(() => cleanups(page)).toContain("imported")
  await forgetCleanups(page)

  // Remove it again.
  await page.getByRole("button", { name: "Source" }).click()
  await replaceLastLine(page, "")
  await rendered(page)
  await expect(frame.locator("button.toggle")).toHaveText([/^local (on|off)$/])
  await expect.poll(() => cleanups(page)).toContain("swap")
  expect(fake.server.content(id, notePath)).toBe(stateNote)
})

test("a component that changes its own size when it is measured leaves the note open for writing", async ({ page }) => {
  const notePath = "notes/grows.mdx"
  const note = `import { useEffect, useRef } from "react"

export const Grows = () => {
  const box = useRef(null)
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (box.current.offsetHeight < 60) box.current.style.height = box.current.offsetHeight + 20 + "px"
    })
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [])
  return <div ref={box} className="grows">Grows</div>
}

First words.

<Grows />
`
  const { fake, id } = await openProject(page, { [notePath]: note }, notePath)
  await rendered(page)
  const frame = frameOf(page)
  await expect.poll(() => frame.locator(".grows").evaluate((box: HTMLElement) => box.offsetHeight)).toBeGreaterThanOrEqual(60)
  // The browser says "ResizeObserver loop completed with undelivered notifications", which is no failure.
  await page.waitForTimeout(500)
  await expect(page.getByText("Preview failed")).toHaveCount(0)
  await frame.locator("p", { hasText: "First words." }).click()
  await page.keyboard.press("End")
  await page.keyboard.type(" More.")
  await page.keyboard.press("ControlOrMeta+s")
  await expect.poll(() => fake.server.content(id, notePath)).toBe(note.replace("First words.", "First words. More."))
})

for (const [width, scheme] of [
  [1280, "light"],
  [390, "dark"],
] as const) {
  test.describe(`at ${width}px in ${scheme} mode`, () => {
    const phone = width < 600
    test.use({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, colorScheme: scheme })

    test("components and their prop controls fit, with no accessibility problems", async ({ page }) => {
      await page.addInitScript((scheme) => {
        if (window === window.top) localStorage.setItem("elaborating.appearance.v1", JSON.stringify({ theme: "supabase-green", scheme }))
      }, scheme)
      await openProject(page, { [MODULE]: releaseCard(), "notes/aliases.mdx": aliased }, "notes/aliases.mdx", phone)
      await rendered(page)
      const frame = frameOf(page)
      await expect(frame.locator("p.greeting")).toHaveText("Hello, team!")
      await expect(frame.locator("section.release-card p")).toHaveText("2 items, waiting")
      await expect(frame.getByLabel("Release title")).toBeVisible()
      expect(await page.locator("html").evaluate((root) => root.classList.contains("dark"))).toBe(scheme === "dark")

      const fits = () => document.documentElement.scrollWidth <= innerWidth + 1
      expect(await page.evaluate(fits)).toBe(true)
      expect(await frame.locator(":root").evaluate(fits)).toBe(true)
      const controls = await new AxeBuilder({ page }).include([PREVIEW, ".custom-component-controls"]).analyze()
      expect(controls.passes.length).toBeGreaterThan(0)
      expect(controls.violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
      const everything = await new AxeBuilder({ page }).analyze()
      const serious = everything.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      expect(serious.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) }))).toEqual([])
    })
  })
}
