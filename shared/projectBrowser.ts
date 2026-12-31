/** Names only; file content and all writes stay in the existing workspace. */
export type ProjectRow = { path: string; kind: "folder" | "note" | "diagram" | "drawing" | "image" | "text" }
export type ProjectPage = { rows: ProjectRow[]; total: number }
export type ProjectEntryKind = "mdx" | "drawing" | "diagram" | "folder"
export type ProjectAccess = { owner: boolean; online: boolean; prepared: boolean; count?: number }
export type ProjectScope = { profile?: string; failedPath?: string; openError?: string; lifetime?: string; access?: ProjectAccess; key: string; projectId: string; route: string; title?: string; version?: string; canCreate?: boolean; canManage?: boolean; canKeepDraft?: boolean }
export const PROJECT_PAGE_SIZE = 64
