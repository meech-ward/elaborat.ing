import * as z from "zod/mini"
import { MAX_FILE_BYTES, byteLength } from "@/features/project-storage/model"
import type { DeleteRequest } from "./deletePlan"
import type { FolderMoveRequest, MoveRequest } from "./movePlan"

const path = z.string().check(z.maxLength(1024))
const target = { key: z.uuid(), path, folder: z.boolean() }
export const actionRequests = [
  z.object({ action: z.literal("rename"), ...target, name: path }),
  z.object({ action: z.literal("duplicate"), ...target }),
  z.object({ action: z.literal("move"), ...target, into: path }),
  z.object({ action: z.literal("review-delete"), ...target }),
  z.object({ action: z.literal("confirm-delete"), ...target, token: z.uuid() }),
  z.object({ action: z.literal("import"), key: z.uuid(), dir: path, name: path, text: z.string().check(z.maxLength(MAX_FILE_BYTES)) }),
] as const

type Review = { files: number; folders: number; references: number; confirm: () => Promise<void> }
export type FileActions = {
  organize: (move: MoveRequest | FolderMoveRequest) => Promise<void>
  review: (request: DeleteRequest) => Promise<Review>
  duplicate: (path: string) => Promise<void>
  renameDraft: (path: string, name: string) => Promise<void>
  isDraft: (path: string) => boolean
  importText: (path: string, text: string) => Promise<void>
}

type Command = z.infer<typeof actionRequests[number]>
type Inventory = { visible: string[]; drafts: string[]; directories?: string[] }

// One pending confirmation per inventory, held only within the editor.
export function fileActionHandler() {
  let pending: { token: string; key: string; path: string; folder: boolean; confirm: Review["confirm"] } | undefined
  return async (command: Command, inventory: Inventory, actions: FileActions) => {
    const previous = pending
    pending = undefined
    const directory = (value: string) => value === "" || inventory.directories?.includes(value)
    const nameAllowed = (name: string) => name.trim() && !/[\\/]/.test(name) && name !== "." && name !== ".."
    try {
      if (command.action === "import") {
        const { name, dir, text } = command
        if (!directory(dir) || !nameAllowed(name) || !/\.(md|mdx|markdown|excalidraw|d2|txt)$/i.test(name)) return null
        if (byteLength(text) > MAX_FILE_BYTES) throw new Error("Choose a file smaller than 2 MiB.")
        const path = dir ? dir + "/" + name : name
        if (inventory.visible.includes(path) || inventory.drafts.includes(path) || directory(path)) {
          throw new Error("That name is already taken. Rename the file and try again.")
        }
        await actions.importText(path, text)
        return { error: null }
      }
      const { key, path, folder } = command
      if (!path || !(folder ? directory(path) : inventory.visible.includes(path) || inventory.drafts.includes(path))) return null
      switch (command.action) {
        case "rename":
          if (!nameAllowed(command.name)) throw new Error("Enter a name without a slash.")
          if (!folder && actions.isDraft(path)) await actions.renameDraft(path, command.name)
          else await actions.organize(folder ? { folder: path, name: command.name } : { path, name: command.name })
          break
        case "move":
          if (!directory(command.into)) return null
          await actions.organize(folder ? { folder: path, into: command.into } : { path, folder: command.into })
          break
        case "duplicate":
          if (folder) return null
          await actions.duplicate(path)
          break
        case "review-delete": {
          const { files, folders, references, confirm } = await actions.review(folder ? { folder: path } : { path })
          const token = crypto.randomUUID()
          pending = { token, key, path, folder, confirm }
          return { token, files, folders, references }
        }
        case "confirm-delete":
          if (!previous || previous.token !== command.token || previous.path !== path ||
            previous.folder !== folder || previous.key !== key) return null
          await previous.confirm()
          break
      }
      return { error: null }
    } catch (error) {
      return { error: error instanceof Error ? error.message.slice(0, 2000) : "The file operation could not be completed." }
    }
  }
}
