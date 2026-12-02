import { expect } from "./fixtures.ts"
import { persistentImageTest as test } from "./persistent-image-context.ts"
import { APP_URL } from "./urls.ts"
import { fakeSupabase, person, signedIn } from "./fake-supabase.ts"
import { showView } from "./views.ts"
import { imageDigest, imageObjectKeys } from "../../src/features/images/types.ts"

declare global {
  interface Window {
    originalInspection: { arm: boolean; held: boolean; release(): void; replies: string[] }
  }
}

test("a private note replaces an image at the same path while an original inspection is delayed @mobile-parity", async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (window !== window.top) return
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const probe: Window["originalInspection"] = (window.originalInspection = {
      arm: false,
      held: false,
      release,
      replies: [] as string[],
    })
    const arrayBuffer = Blob.prototype.arrayBuffer
    Blob.prototype.arrayBuffer = async function () {
      if (probe.arm && this.type === "image/svg+xml") {
        probe.arm = false
        probe.held = true
        await gate
      }
      return arrayBuffer.call(this)
    }
    const post = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (message, ...options) {
      if (message?.kind === "image-original" && message.image) probe.replies.push(message.image.dataURL)
      return Reflect.apply(post, this, [message, ...options])
    }
  })
  const fake = await fakeSupabase(page)
  const remote = fake.server.remote(person.id)
  const id = crypto.randomUUID()
  await remote.createProject(id, "Inspect a picture")
  const preview = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    "base64",
  )
  const upload = async (width: number, color: string) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10"><rect width="100%" height="100%" fill="${color}"/></svg>`
    const bytes = new TextEncoder().encode(svg),
      assetId = crypto.randomUUID()
    await remote.uploadImage!(
      id,
      {
        id: assetId,
        ...imageObjectKeys(id, assetId),
        media_type: "image/svg+xml",
        byte_length: bytes.length,
        width,
        height: 10,
        sha256: await imageDigest(bytes),
        preview_type: "image/png",
        preview_byte_length: preview.length,
        preview_width: 1,
        preview_height: 1,
      },
      new Blob([bytes], { type: "image/svg+xml" }),
    )
    fake.server.assets.get(`${id}/${assetId}`)!.preview = new Blob([preview], { type: "image/png" })
    return { assetId, dataURL: "data:image/svg+xml;base64," + Buffer.from(bytes).toString("base64") }
  }
  const old = await upload(20, "red"),
    next = await upload(30, "blue")
  await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "asset", path: "art.svg", asset_id: old.assetId },
    { op: "put", path: "note.md", content: "![Picture](art.svg)\n" },
  ])
  await signedIn(page)
  await page.goto(new URL(`projects/${id}/note.md`, APP_URL).href)
  await showView(page, "Rendered")
  const frame = page.frameLocator('iframe[title="Isolated document preview"]:visible')
  const trigger = frame.getByRole("button", { name: "View image: Picture", exact: true })
  const image = trigger.locator("img")
  await expect(image).toHaveAttribute("width", "20")
  await expect(image).toHaveAttribute("src", /^data:image\/png/)
  const firstPixels = await image.getAttribute("src")
  await page.evaluate(() => {
    window.originalInspection.arm = true
  })
  await trigger.click()
  await expect.poll(() => page.evaluate(() => window.originalInspection.held)).toBe(true)
  const saved = await remote.saveFiles(id, crypto.randomUUID(), [
    { op: "asset", path: "art.svg", asset_id: next.assetId, base_version: 1 },
  ])
  if (saved.status !== "saved") throw new Error("Replacement was not saved")
  fake.signal(id, saved.project.revision)
  // The viewer may be open while the inline image changes underneath it.
  await expect(image).toHaveAttribute("width", "30")
  await expect(image).not.toHaveAttribute("src", firstPixels!)
  await expect(image).toHaveAttribute("src", /^data:image\/png/)
  const dialog = frame.getByRole("dialog", { name: "Picture", exact: true })
  if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Close image" }).click()
  await trigger.click()
  await expect(dialog.locator("img")).toHaveAttribute("src", next.dataURL)
  await expect(dialog.locator("img")).toHaveAttribute("width", "30")
  await page.evaluate(() => window.originalInspection.release())
  // Complete another real read as a barrier after the interrupted read.
  await dialog.getByRole("button", { name: "Close image" }).click()
  await trigger.click()
  await expect.poll(() => page.evaluate(() => window.originalInspection.replies.length)).toBe(2)
  expect(await page.evaluate(() => window.originalInspection.replies)).toEqual([next.dataURL, next.dataURL])
})
