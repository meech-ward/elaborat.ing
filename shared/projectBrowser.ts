/** Names only; file content and all writes stay in the existing workspace. */
export type ProjectRow = { path: string; kind: "folder" | "note" | "diagram" | "drawing" | "image" | "text" }
export type ProjectPage = { rows: ProjectRow[]; total: number }
export type ProjectScope = { key: string; projectId: string; route: string; title?: string; version?: string }
export const PROJECT_PAGE_SIZE = 64
