import * as z from "zod/mini"
import { accountClient, loadClient } from "@/lib/supabase/client"
import { isValidProjectPath } from "@/features/project-storage/model"
export type ProjectSearchHit = { projectId: string; path: string; text: string }
const namesSchema = z.array(z.object({ project_id: z.uuid(), path: z.string() }))
const passagesSchema = z.object({ results: z.array(z.object({ project_id: z.uuid(), path: z.string(), content: z.string() })) })
export const escapeSearchPattern = (query: string) => query.replace(/[\\%_]/g, "\\$&")
export function uniqueSearchHits(hits: ProjectSearchHit[]): ProjectSearchHit[] {
  const matches = new Map<string, ProjectSearchHit>()
  for (const hit of hits) {
    if (!isValidProjectPath(hit.path)) continue
    const key = JSON.stringify([hit.projectId, hit.path])
    const previous = matches.get(key)
    if (!previous || !previous.text && hit.text) matches.set(key, hit)
  }
  return [...matches.values()]
}
/** Both the existing file view and search function apply the caller's access rules. */
export async function searchAllProjects(userId: string, query: string, signal: AbortSignal, onPartial?: (hits: ProjectSearchHit[]) => void): Promise<{ hits: ProjectSearchHit[]; warning: string | null }> {
  await loadClient()
  const client = accountClient(userId)
  const ready: ProjectSearchHit[] = []
  const publish = (hits: ProjectSearchHit[]) => {
    if (signal.aborted) return
    ready.push(...hits)
    onPartial?.(uniqueSearchHits(ready))
  }
  const [names, passages] = await Promise.allSettled([
    client.from("project_files").select("project_id,path").ilike("path", `%${escapeSearchPattern(query)}%`).order("path").limit(50).abortSignal(signal).then(result => {
      const parsed = namesSchema.safeParse(result.data)
      if (!result.error && parsed.success) publish(parsed.data.map(row => ({ projectId: row.project_id, path: row.path, text: "" })))
      return result
    }),
    client.functions.invoke("search", { body: { query, matchCount: 30 }, signal }).then(result => {
      const parsed = passagesSchema.safeParse(result.data)
      if (!result.error && parsed.success) publish(parsed.data.results.map(row => ({ projectId: row.project_id, path: row.path, text: row.content })))
      return result
    }),
  ])
  signal.throwIfAborted()
  const hits: ProjectSearchHit[] = []
  const warnings: string[] = []
  if (names.status === "fulfilled" && !names.value.error) {
    const parsed = namesSchema.safeParse(names.value.data)
    if (parsed.success) hits.push(...parsed.data.map(row => ({ projectId: row.project_id, path: row.path, text: "" })))
    else warnings.push("File-name search returned an unexpected response.")
  } else warnings.push("File-name search is unavailable. Try again when connected.")
  if (passages.status === "fulfilled" && !passages.value.error) {
    const parsed = passagesSchema.safeParse(passages.value.data)
    if (parsed.success) hits.push(...parsed.data.results.map(row => ({ projectId: row.project_id, path: row.path, text: row.content })))
    else warnings.push("Document search returned an unexpected response.")
  } else warnings.push("Document search is unavailable. Your project and file-name matches are still shown.")
  return { hits: uniqueSearchHits(hits), warning: warnings.join(" ") || null }
}
