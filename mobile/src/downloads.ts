import { Directory, File, Paths } from "expo-file-system"
import * as Sharing from "expo-sharing"
import { Platform } from "react-native"
import * as z from "zod/mini"
import { classifyLink } from "./links"

import { chunkBytes, downloadInstallScript, exportChunkEvent } from "./downloadBridge"

const fields = { capability: z.string(), id: z.uuid() }
const message = z.discriminatedUnion("type", [
  z.object({ ...fields, type: z.literal("begin"), name: z.string(), mime: z.string(), size: z.int().check(z.nonnegative()) }),
  z.object({ ...fields, type: z.literal("chunk"), offset: z.int().check(z.nonnegative()), data: z.string() }),
  z.object({ ...fields, type: z.literal("failed") }),
  z.object({ ...fields, type: z.literal("busy") }),
  z.object({ ...fields, type: z.literal("cancel") }),
  z.object({ ...fields, type: z.literal("share") }),
])

function safeName(suggested: string) {
  // Preserve ordinary names and extensions. The path is always one leaf in
  // the private export directory, including when the suggestion contains a URI.
  const leaf = suggested.split(/[\\/]/).pop() ?? ""
  const name = leaf.replace(/[%:?#\u0000-\u001f\u007f]/gu, "_").trim().replace(/^[.\s]+/u, "") || "export"
  // A project title can contain 160 emoji. Keep the file type and as much of
  // the title as fits in a portable 255-byte filename. encodeInto stops at a
  // whole Unicode code point and reports how many JS string units it consumed.
  const suffix = name.match(/(?:\.excalidraw\.md|\.d2\.json|\.[^.]{1,32})$/iu)?.[0] ?? ""
  const stem = name.slice(0, name.length - suffix.length)
  const utf8 = new TextEncoder()
  const { read } = utf8.encodeInto(stem, new Uint8Array(255 - utf8.encode(suffix).length))
  return stem.slice(0, read) + suffix
}

type Transfer = { id: string; file: File; directory: Directory; mime: string; size: number; offset: number }

function removeTemporaryDirectory(directory: Directory) {
  try { if (directory.exists) directory.delete() } catch {
    // Another cleanup or the OS may already be reclaiming this cache entry.
  }
}

function makeExportFile(id: string, name: string) {
  const root = new Directory(Paths.cache, "elaborating-exports")
  root.create({ idempotent: true })
  // Android receivers can still be reading after the share sheet closes.
  // Retain completed handoffs briefly and let the OS reclaim this cache too.
  for (const entry of root.list()) {
    const stamp = /^(\d{13})-[\da-f-]{36}$/iu.exec(entry.name)
    if (entry instanceof Directory && stamp && Number(stamp[1]) < Date.now() - 86_400_000) removeTemporaryDirectory(entry)
  }
  const directory = new Directory(root, `${Date.now()}-${id}`)
  directory.create()
  try {
    const file = new File(directory, safeName(name))
    file.create()
    return { directory, file }
  } catch (error) {
    removeTemporaryDirectory(directory)
    throw error
  }
}

export function createDownloads(origin: string, capability: string, inject: (script: string) => void, onError: (message: string) => void) {
  let active: Transfer | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let sharing = false
  const notify = (id: string, offset: number | null) => {
    const detail = JSON.stringify({ id, offset })
    inject(`window.dispatchEvent(new CustomEvent(${JSON.stringify(exportChunkEvent)}, { detail: ${detail} })); true;`)
  }
  function reset() {
    clearTimeout(timer)
    if (active) {
      const { id, directory } = active
      active = null
      notify(id, null)
      removeTemporaryDirectory(directory)
    }
  }
  function advance(item: Transfer) {
    clearTimeout(timer)
    // Requesting the final offset asks the still-active page to authorize
    // handoff. A last chunk queued before an account change cannot share.
    timer = setTimeout(() => {
      reset()
      onError("The export was interrupted. Download the file again to retry.")
    }, 45_000)
    notify(item.id, item.offset)
  }
  function share(item: Transfer) {
    clearTimeout(timer)
    if (item.file.size !== item.size) throw new Error("Incomplete export")
    notify(item.id, null)
    active = null
    sharing = true
    // On iOS the filename determines the type. Passing text/markdown there
    // can append an unwanted .md to a project's .mdx source.
    void Sharing.shareAsync(item.file.uri, Platform.OS === "android" ? { mimeType: item.mime } : {})
      .catch(() => onError("The share sheet could not open this file. Try downloading it again."))
      .finally(() => { sharing = false })
  }
  function receive(url: string, raw: string) {
    // Some WebViews report the main URL even for subframe messages. The
    // random secret lives only in the trusted top document's closure.
    if (raw.length > 4 * chunkBytes / 3 + 4096 || classifyLink(url, origin) !== "workbench") return
    let payload: unknown
    try {
      payload = JSON.parse(raw)
    } catch { return }
    const result = message.safeParse(payload)
    if (!result.success || result.data.capability !== capability) return
    const data = result.data
    try {
      if (data.type === "cancel") {
        if (active?.id === data.id) reset()
        return
      }
      if (data.type === "busy" || (data.type === "begin" && (active || sharing))) {
        if (data.type === "begin") notify(data.id, null)
        onError("Finish the current export before downloading another file.")
        return
      }
      if (data.type === "failed") {
        if (active?.id === data.id) reset()
        onError("The workbench could not read the download. Please try again.")
        return
      }
      if (data.type === "begin") {
        const mime = data.mime.split(";")[0]
        const item = { ...makeExportFile(data.id, data.name), id: data.id, size: data.size, offset: 0,
          mime: /^[\w.+-]+\/[\w.+-]+$/u.test(mime) ? mime : "application/octet-stream" }
        active = item
        advance(item)
        return
      }
      const item = active
      if (!item || item.id !== data.id) return
      if (data.type === "share") {
        if (item.offset === item.size) share(item)
        return
      }
      if (item.offset === item.size) return
      const expected = Math.min(chunkBytes, item.size - item.offset)
      const padding = data.data.endsWith("==") ? 2 : data.data.endsWith("=") ? 1 : 0
      if (data.offset !== item.offset || data.data.length !== 4 * Math.ceil(expected / 3)
        || 3 * data.data.length / 4 - padding !== expected || !/^[A-Za-z0-9+/]*={0,2}$/u.test(data.data)) {
        throw new Error("Incomplete export")
      }
      item.file.writeSync(data.data, { encoding: "base64", append: true })
      item.offset += expected
      advance(item)
    } catch {
      // A failure before the receiving file exists must release the browser
      // blob too; otherwise retrying in the same document stays blocked.
      if (active) reset()
      else notify(data.id, null)
      onError("The export could not be written on this device. Check available storage and try again.")
    }
  }
  return { script: downloadInstallScript(origin, capability), receive, reset }
}
