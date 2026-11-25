import { expect, mock, test } from "bun:test"
import { prepareProjectDownload } from "./DownloadProject"

const snapshot = { files: [{ path: "private.md", saved: "private note", draft: null }], folders: [] }

test("leaving the account while a project opens prevents its export from reading the snapshot", async () => {
  const scope = new AbortController()
  const opened = Promise.withResolvers<boolean>()
  const read = mock(async () => snapshot)
  const download = prepareProjectDownload(scope.signal, () => opened.promise, read)
  scope.abort()
  opened.resolve(true)
  await expect(download).rejects.toMatchObject({ name: "AbortError" })
  expect(read).not.toHaveBeenCalled()
})

test("a cancelled snapshot never reaches ZIP preparation; a fresh export can still finish", async () => {
  const scope = new AbortController()
  const reading = Promise.withResolvers<void>()
  const data = Promise.withResolvers<typeof snapshot>()
  const download = prepareProjectDownload(scope.signal, async () => true, () => { reading.resolve(); return data.promise })
  await reading.promise
  scope.abort()
  data.resolve(snapshot)
  await expect(download).rejects.toMatchObject({ name: "AbortError" })
  expect(await prepareProjectDownload(new AbortController().signal, async () => true, async () => snapshot)).toEqual(snapshot)
})
