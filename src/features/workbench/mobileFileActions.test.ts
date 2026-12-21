import { expect, mock, test } from "bun:test"
import { fileActionHandler, type FileActions } from "./mobileFileActions"
import { answerMobileFiles } from "./mobileFiles"

function fixture() {
  const confirm = mock(async () => {})
  const manage = {
    organize: mock(async () => {}),
    duplicate: mock(async () => {}),
    review: mock(async () => ({ files: 3, folders: 0, references: 1, confirm })),
    renameDraft: mock(async () => {}),
    isDraft: (path: string) => path === "draft.md",
    importText: mock(async () => {}),
  } satisfies FileActions
  const inventory = {
    visible: ["example.d2", "one.md"], drafts: ["draft.md"], directories: ["Notes"], open() {}, manage,
  }
  const key = crypto.randomUUID()
  const scope = { key, projectId: crypto.randomUUID(), route: "/projects/test", canManage: true }
  const file = { key, path: "example.d2", folder: false }
  const handler = fileActionHandler()
  const send = (data: unknown) => answerMobileFiles(data, scope, inventory, handler)
  return { send, manage, inventory, file, key, scope, confirm }
}

test("a file menu requires the current writable inventory, row and kind", async () => {
  const { send, manage, file, scope, inventory } = fixture()
  const input = { ...file, action: "rename", name: "new.d2" }
  expect(answerMobileFiles(input, { ...scope, canManage: false }, inventory)).toBeNull()
  expect(send({ ...input, key: crypto.randomUUID() })).toBeNull()
  expect(await send({ ...input, path: "missing.d2" })).toBeNull()
  expect(await send({ ...input, folder: true })).toBeNull()
  expect(await send({ ...input, name: "../bad" })).toHaveProperty("error")
  expect(manage.organize).not.toHaveBeenCalled()
  expect(await send(input)).toEqual({ error: null })
  expect(manage.organize).toHaveBeenCalledWith({ path: file.path, name: input.name })
  await send({ ...input, path: "draft.md", name: "two.md" })
  expect(manage.renameDraft).toHaveBeenCalledWith("draft.md", "two.md")
  await send({ ...file, action: "duplicate" })
  expect(manage.duplicate).toHaveBeenCalledWith("example.d2")
  await send({ ...file, action: "move", into: "Notes" })
  expect(manage.organize).toHaveBeenLastCalledWith({ path: file.path, folder: "Notes" })
  expect(await send({ ...file, action: "move", into: "missing" })).toBeNull()
  await send({ ...file, path: "Notes", folder: true, action: "rename", name: "Library" })
  expect(manage.organize).toHaveBeenLastCalledWith({ folder: "Notes", name: "Library" })
})

test("import never overwrites an existing file or draft and checks the UTF-8 byte limit", async () => {
  const { key, send, manage } = fixture()
  const request = { key, action: "import", dir: "", text: "hello", name: "one.md" }
  for (const name of ["one.md", "draft.md", "../bad.md", "unsupported.exe"]) await send({ ...request, name })
  await send({ ...request, name: "two.md", text: "🌊".repeat(525000) })
  expect(manage.importText).not.toHaveBeenCalled()
  expect(await send({ ...request, dir: "Notes" })).toEqual({ error: null })
  expect(manage.importText).toHaveBeenCalledWith("Notes/one.md", "hello")
})

test("delete requires a fresh review for this item, with one confirmation only", async () => {
  const { file, send, confirm } = fixture()
  const review = async () => {
    const result = await send({ ...file, action: "review-delete" })
    expect(result).toMatchObject({ files: 3, references: 1 })
    if (!result || typeof result !== "object" || !("token" in result)) throw new Error("Missing review")
    return { ...file, token: result.token, action: "confirm-delete" }
  }
  const first = await review()
  expect(await send({ ...first, path: "one.md" })).toBeNull()
  expect(await send(first)).toBeNull()
  expect(confirm).not.toHaveBeenCalled()
  const second = await review()
  expect(await send(second)).toEqual({ error: null })
  expect(await send(second)).toBeNull()
  expect(confirm).toHaveBeenCalledTimes(1)
})
