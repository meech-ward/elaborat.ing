import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod/mini'
import type { LiveState } from '../../../shared/live-note'

const Sequence = z.int().check(z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER))
export const LiveStateSchema = z.object({
  file_id: z.uuid(), project_id: z.uuid(), path: z.string(), session_id: z.uuid(),
  sequence: Sequence, snapshot_sequence: Sequence, snapshot: z.nullable(z.string()),
  saved_version: Sequence, active: z.boolean(),
  operations: z.array(z.object({ sequence: Sequence, mutation_id: z.uuid(), update: z.nullable(z.string()),
    actor_id: z.nullable(z.uuid()), actor_name: z.optional(z.string()), via_agent: z.boolean(), label: z.string(), created_at: z.string() })),
})
const Applied = z.object({ status: z.literal('applied'), sequence: Sequence, mutation_id: z.uuid() })
const Checkpoint = z.object({ status: z.literal('saved'), version: Sequence, active: z.boolean() })

const Presence = z.array(z.object({ peer_id: z.uuid(), actor_id: z.uuid(), name: z.string(), via_agent: z.boolean(), editing: z.boolean(), editing_until: z.string(), expires_at: z.string() }))
export type LivePeer = z.infer<typeof Presence>[number]

export interface LiveRemote {
  read(since?: number): Promise<LiveState | null>
  start(version: number): Promise<LiveState>
  push(session: string, mutation: string, update: string): Promise<number>
  checkpoint(session: string, finish?: boolean): Promise<{ version: number; active: boolean }>
  subscribe(changed: () => void): () => void
  presence?(session: string, peer: string, activity?: 'viewing' | 'editing' | 'left'): Promise<LivePeer[]>
  subscribePresence?(changed: () => void): () => void
}
export class LiveRemoteError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export class SupabaseLiveRemote implements LiveRemote {
  private changes = new Set<() => void>()
  private peers = new Set<() => void>()
  private channel: ReturnType<SupabaseClient['channel']> | null = null
  constructor(private client: SupabaseClient, readonly projectId: string, readonly fileId: string) {}
  async read(since?: number) {
    const { data, error, status } = await this.client.rpc('read_live_note', {
      project_id: this.projectId, file_id: this.fileId, since_sequence: since ?? null,
    })
    if (error) throw new LiveRemoteError(error.message, error.code === '42501' ? 403 : error.code === '22023' ? 400 : status)
    return data == null ? null : LiveStateSchema.parse(data)
  }
  private async request(body: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await this.client.functions.invoke('live-notes', { body: { project_id: this.projectId, file_id: this.fileId, ...body } })
    if (error) {
      const response = 'context' in error && error.context instanceof Response ? error.context : null
      const parsed = z.object({ error: z.string() }).safeParse(await response?.json().catch(() => null))
      throw new LiveRemoteError(parsed.success ? parsed.data.error : error.message, response?.status ?? 0)
    }
    return data
  }
  async start(version: number) { return LiveStateSchema.parse(await this.request({ action: 'start', base_version: version })) }
  async push(session: string, mutation: string, update: string) {
    return Applied.parse(await this.request({ action: 'update', session_id: session, mutation_id: mutation, update })).sequence
  }
  async checkpoint(session: string, finish = false) {
    return Checkpoint.parse(await this.request({ action: finish ? 'finish' : 'checkpoint', session_id: session }))
  }
  async presence(session: string, peer: string, activity?: 'viewing' | 'editing' | 'left') {
    const keys = { project_id: this.projectId, file_id: this.fileId }
    const { data, error, status } = activity
      ? await this.client.rpc('touch_live_note_presence', { ...keys, session_id: session, peer_id: peer, activity })
      : await this.client.rpc('read_live_note_presence', keys)
    if (error) throw new LiveRemoteError(error.message, status)
    return Presence.parse(data)
  }
  subscribe(changed: () => void) { return this.listen(this.changes, changed) }
  subscribePresence(changed: () => void) { return this.listen(this.peers, changed) }
  private listen(listeners: Set<() => void>, changed: () => void) {
    listeners.add(changed)
    this.channel ??= this.client.channel(`live:${this.fileId}`, { config: { private: true } })
      .on('broadcast', { event: 'changed' }, () => { for (const listener of this.changes) listener() })
      .on('broadcast', { event: 'presence' }, () => { for (const listener of this.peers) listener() })
      .subscribe(status => { if (status === 'SUBSCRIBED') { for (const listener of [...this.changes, ...this.peers]) listener() } })
    return () => {
      listeners.delete(changed)
      if (!this.changes.size && !this.peers.size && this.channel) { void this.client.removeChannel(this.channel); this.channel = null }
    }
  }
}
