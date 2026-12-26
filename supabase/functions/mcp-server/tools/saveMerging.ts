import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.108.2'

import { mergeText } from '../../../../shared/text-merge.ts'

export type Change = { op: string; path: string; to?: string; content?: string; base_version?: number }
type Current = { id: string; version: number; content: string; kind?: string; live?: boolean }
type Saved = { op: string; path: string; to?: string; id?: string; version?: number }
export type SaveAnswer =
  | { status: 'saved'; project: unknown; changes: Saved[]; merged?: string[]; note?: string }
  | { status: 'conflict'; project: unknown; conflicts: { path: string; base_version: number | null; current: Current | null }[] }
export type SaveClient = {
  save(mutation: string, changes: Change[]): Promise<SaveAnswer>
  /** A version's text, or null when there is none to compare with. */
  textAt(fileId: string, version: number): Promise<string | null>
  /** What a mutation id saved earlier. */
  savedBy(mutation: string): Promise<{ file_id: string; path: string; version: number }[]>
}
const ATTEMPTS = 5
/** Notes, which people can edit live. Obsidian's drawings end in .md too. The database has the same rule (is_live_note). */
export const isNote = (path: string) => /\.mdx?$/i.test(path) && !/\.excalidraw\.md$/i.test(path)

/**
 * A file as an agent reads it. What people typed in a note a moment ago is
 * saved as a version first, and the answer has that version's text: its number
 * then always finds this text, also when they type on while it is read.
 * Reading works without it: the text is then at most two minutes old.
 * `columns` are those of a version that `read` gives too.
 */
export async function readSaved<File extends { id: string; version: number }>(
  supabase: SupabaseClient,
  project_id: string,
  path: string,
  columns: string,
  read: () => Promise<File | null>,
): Promise<File | null> {
  const file = await read()
  if (!file || !isNote(path)) return file
  const { data: saved } = await supabase.rpc('save_live_note', { project_id, file_id: file.id })
  if (!saved || saved.version === file.version) return file
  const now = await read()
  if (!now || now.id !== file.id || now.version <= saved.version) return now
  const { data, error } = await supabase
    .from('file_versions')
    .select(columns)
    .eq('project_id', project_id)
    .eq('file_id', file.id)
    .eq('version', saved.version)
    .maybeSingle()
  if (error) throw error
  return data ? { ...now, ...(data as object) } : now
}

/** The database as the signed-in person: every read and save has their access, never more. */
export function saveClient(supabase: SupabaseClient, project_id: string): SaveClient {
  const answer = <T>({ data, error }: { data: T; error: unknown }): T => {
    if (error) throw error
    return data
  }
  const versions = (columns: string) => supabase.from('file_versions').select(columns).eq('project_id', project_id)
  return {
    save: async (mutation_id, changes) => answer(await supabase.rpc('save_files', { project_id, mutation_id, changes })) as SaveAnswer,
    textAt: async (file_id, version) => {
      const found = answer(await versions('content').eq('file_id', file_id).eq('version', version).maybeSingle()) as { content: string | null } | null
      return found?.content ?? null
    },
    savedBy: async (mutation_id) =>
      (answer(await versions('file_id, path, version').eq('mutation_id', mutation_id)) ?? []) as unknown as {
        file_id: string
        path: string
        version: number
      }[]
  }
}

/** The notes an agent wrote, as they are now: a merged one holds what others changed too. One that cannot be read is left out. */
export async function textsNow(supabase: SupabaseClient, project_id: string, merged: string[], written: { path: string; content: string }[]) {
  const shared = written.filter(({ path }) => merged.includes(path)).map(({ path }) => path)
  if (!shared.length) return written
  const { data } = await supabase.from('project_files').select('path, content').eq('project_id', project_id).in('path', shared)
  const now = (data ?? []) as { path: string; content: string }[]
  return [...written.filter(({ path }) => !shared.includes(path)), ...now]
}

/** One id for one request with one content, so its retry is recognised and the same id with other content is not. */
export async function idFor(id: string, content: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id + JSON.stringify(content)))).slice(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

/**
 * save_files for an agent. People may be typing in a note the agent read a
 * moment ago, so its version is often no longer the newest. When the database
 * says such a note is live, the agent's change is put together with theirs and
 * saved on top. Changes to one passage, deletes, new files and every other file
 * stay the conflict they are, and nothing in the request is saved then.
 */
export async function saveMerging(client: SaveClient, changes: Change[], mutation?: string): Promise<SaveAnswer> {
  let answer = await client.save(mutation ?? crypto.randomUUID(), changes)
  if (answer?.status !== 'conflict' || !answer.conflicts.some((conflict) => conflict.current?.live)) return answer
  const id = mutation ? await idFor(mutation, changes) : crypto.randomUUID(),
    merged = new Set<string>()
  const done = (saved: Saved[], project: unknown): SaveAnswer => ({
    status: 'saved',
    project,
    merged: [...merged],
    // Without the version: the agent has not read this text, so it must before it changes it again.
    changes: saved.map(({ version, ...change }) => (merged.has(change.path) ? change : { ...change, version })),
    note: `Others changed ${[...merged].join(', ')} at the same time. Their changes were kept beside yours. Read it again before changing it.`
  })
  if (mutation) {
    const earlier = new Map((await client.savedBy(id)).map((save) => [save.path, save.file_id]))
    if (earlier.size) {
      for (const change of changes) if (change.base_version !== undefined) merged.add(change.path)
      return done(
        changes.map(({ op, path, to }) => ({ op, path, ...(to ? { to } : {}), id: earlier.get(to ?? path) })),
        null
      )
    }
  }
  const known = new Map<string, string>()
  let sent = changes
  for (let attempt = 1; attempt < ATTEMPTS; attempt++) {
    const next: Change[] = []
    for (const change of sent) {
      const conflict = answer.conflicts.find((candidate) => candidate.path === change.path)
      if (!conflict) {
        next.push(change)
        continue
      }
      const { current } = conflict
      const mergeable = current?.live && change.base_version !== undefined && (change.op === 'put' || change.op === 'move')
      const base = mergeable ? (known.get(change.path) ?? (await client.textAt(current.id, change.base_version!))) : null
      if (!current || base === null || base === undefined) return answer
      const { text, clashes } = mergeText(base, change.content ?? base, current.content)
      if (clashes.length) return answer
      known.set(change.path, current.content)
      merged.add(change.path)
      next.push({ ...change, base_version: current.version, ...(change.content === undefined ? {} : { content: text }) })
    }
    // A conflict that names no change here, such as a taken target path.
    if (answer.conflicts.some((conflict) => !changes.some((change) => change.path === conflict.path))) return answer
    sent = next
    answer = await client.save(id, sent)
    if (answer.status === 'saved') return done(answer.changes, answer.project)
  }
  return answer
}
