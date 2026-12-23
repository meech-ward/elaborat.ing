import * as Y from 'yjs'
import { applyLiveEdits, changesFromDelta, createLiveDocument, decodeBytes, encodeBytes, LIVE_LOCAL, LIVE_REMOTE,
  replacementEdit, LIVE_UPDATE_LIMIT, type LiveState, type TextChange, type TextEdit, validateLiveDocument } from '../../../shared/live-note'
import { LiveJournal, LiveStorageError } from './journal'
import { LiveRemoteError, type LiveRemote } from './remote'
import { receivesLive, type SyncMode } from './mode'

export type LiveStatus = {
  state: 'connecting' | 'synced' | 'syncing' | 'offline' | 'error' | 'ended'
  pending: boolean; durable: boolean; queued: boolean; mode: SyncMode
  incoming: boolean; unseen: number; error: string | null; activity: string | null
}
export type LiveTextEvent = { before: string; text: string; changes: TextChange[]; remote: boolean }
const RECOVERY = Symbol('recovery')

/** Each tab owns its private journal. Only explicitly authorized records can leave it. */
export class LiveSession {
  readonly doc = createLiveDocument()
  private readonly server = createLiveDocument()
  readonly undo = new Y.UndoManager(this.doc.getText('source'), { trackedOrigins: new Set([LIVE_LOCAL]), captureTimeout: 500 })
  readonly sessionId: string
  readonly journal: LiveJournal
  private status: LiveStatus = { state: 'connecting', pending: false, durable: true, queued: false, mode: 'live', incoming: false, unseen: 0, error: null, activity: null }
  private listeners = new Set<() => void>()
  private textListeners = new Set<(event: LiveTextEvent) => void>()
  private sequence = 0
  private generation = 0
  private applied = 0
  private reviewed = ''
  private metadata: LiveState
  private own = new Set<string>()
  private lastText = ''
  private writes: { update: Uint8Array; pending: boolean; publish: boolean; generation: number }[] = []
  private writing: Promise<void> | null = null
  private remembering: Promise<void> = Promise.resolve()
  private sending: Promise<void> | null = null
  private pulling: Promise<void> | null = null
  private pullAgain = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private checkpointTimer: ReturnType<typeof setTimeout> | undefined
  private checkpointMax: ReturnType<typeof setTimeout> | undefined
  private disconnect: (() => void) | undefined
  private disposed = false
  private failureDelay = 1000
  private checkpointing: Promise<void> | null = null
  private group: string | undefined
  private needsCheckpoint = false
  private inputPending = false
  private inputWaiters = new Set<() => void>()
  private readonly resume = () => { void this.pull().then(() => this.flush()).catch(error => this.failed(error)) }

  constructor(readonly remote: LiveRemote, scope: string, state: LiveState, readonly writer: string = crypto.randomUUID()) {
    this.sessionId = state.session_id
    this.metadata = state
    this.journal = new LiveJournal(JSON.stringify([scope, state.file_id, state.session_id, writer]))
    this.doc.getText('source').observe((event, transaction) => {
      const text = this.text(), before = this.lastText
      this.lastText = text
      if (transaction.origin === RECOVERY) return
      const remote = transaction.origin === LIVE_REMOTE
      for (const listener of this.textListeners) listener({ before, text, changes: changesFromDelta(event.delta), remote })
    })
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === RECOVERY || this.disposed) return
      const pending = origin !== LIVE_REMOTE, publish = pending && this.status.mode === 'live'
      this.writes.push({ update, pending, publish, generation: ++this.generation })
      if (pending) this.setStatus({ state: publish ? 'syncing' : this.status.state, pending: true, durable: this.status.pending ? this.status.durable : false, queued: this.status.queued || publish })
      void this.persist().then(() => {
        if (!this.writes.length) this.setStatus({ durable: true })
        if (publish) this.schedule()
      }).catch(error => this.failed(error))
    })
  }
  setInputPending(pending: boolean) {
    this.inputPending = pending
    if (!pending) { for (const resolve of this.inputWaiters) resolve(); this.inputWaiters.clear() }
  }
  whenInputSettled() { return this.inputPending ? new Promise<void>(resolve => this.inputWaiters.add(resolve)) : Promise.resolve() }
  snapshot = () => this.status
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  onText(listener: (event: LiveTextEvent) => void) { this.textListeners.add(listener); return () => this.textListeners.delete(listener) }
  text() { return this.doc.getText('source').toString() }
  serverText() { return this.server.getText('source').toString() }
  review() { return { before: this.reviewed, after: this.serverText(), activity: this.status.activity } }
  async keep() { await this.persist(); await this.remember() }
  private setStatus(next: Partial<LiveStatus>) {
    const status = { ...this.status, ...next }
    if (JSON.stringify(status) === JSON.stringify(this.status)) return
    this.status = status
    for (const listener of this.listeners) listener()
  }
  private remember() {
    const state = { ...this.metadata, sequence: this.sequence, snapshot_sequence: this.sequence, snapshot: encodeBytes(Y.encodeStateAsUpdate(this.server)), operations: [] }
    const settings = { mode: this.status.mode, applied: this.applied, reviewed: this.reviewed, unseen: this.status.unseen, activity: this.status.activity }
    this.remembering = this.remembering.catch(() => {}).then(() => this.journal.remember(state, settings))
    return this.remembering
  }
  async open(state: LiveState) {
    const [recovered, remembered] = await Promise.all([this.journal.read(), this.journal.remembered()])
    if (this.disposed) return
    if (remembered?.settings) {
      const settings = remembered.settings
      this.applied = settings.applied; this.reviewed = settings.reviewed
      this.setStatus({ mode: settings.mode, unseen: settings.unseen, activity: settings.activity })
    }
    this.generation = recovered.records.reduce((highest, record) => Math.max(highest, record.generation ?? 0), 0)
    for (const record of recovered.records) Y.applyUpdate(this.doc, record.update, RECOVERY)
    if (recovered.batch) this.own.add(recovered.batch.id)
    if (remembered) {
      this.applyServer(remembered.state)
      this.sequence = remembered.state.sequence
    }
    const fresh = !recovered.records.length
    if (fresh) this.reviewed = this.textFrom(state)
    this.applyState(state, RECOVERY, fresh)
    validateLiveDocument(this.doc)
    await this.journal.append(Y.encodeStateAsUpdate(this.doc), false)
    await this.remember()
    if (this.disposed) return
    this.lastText = this.text()
    await this.refreshPending()
    if (!state.active) this.setStatus({ state: 'ended' })
    this.disconnect = this.remote.subscribe(this.resume)
    window.addEventListener('online', this.resume)
    window.addEventListener('focus', this.resume)
    document.addEventListener('visibilitychange', this.foreground)
    if (state.active) this.schedule()
  }
  private textFrom(state: LiveState) {
    const doc = createLiveDocument()
    try {
      if (state.snapshot) Y.applyUpdate(doc, decodeBytes(state.snapshot))
      for (const operation of state.operations) if (operation.update) Y.applyUpdate(doc, decodeBytes(operation.update))
      return doc.getText('source').toString()
    } finally { doc.destroy() }
  }
  private foreground = () => { if (document.visibilityState === 'visible') this.resume() }
  private applyServer(state: LiveState) {
    this.server.transact(() => {
      if (state.snapshot) Y.applyUpdate(this.server, decodeBytes(state.snapshot), LIVE_REMOTE)
      for (const operation of state.operations) if (operation.update) Y.applyUpdate(this.server, decodeBytes(operation.update), LIVE_REMOTE)
    }, LIVE_REMOTE)
  }
  private applyState(state: LiveState, origin: unknown = LIVE_REMOTE, initial = false) {
    if (state.session_id !== this.sessionId || !state.active) {
      this.setStatus({ state: 'ended', error: 'Live editing ended. Your recovery copy is kept on this device.' })
      if (state.session_id !== this.sessionId) return
    }
    if (state.sequence < this.sequence) return
    const previous = this.sequence
    const newer = state.operations.filter(operation => operation.sequence > previous && !this.own.has(operation.mutation_id))
    const ownCount = state.operations.filter(operation => operation.sequence > previous && this.own.has(operation.mutation_id)).length
    const unseen = Math.max(0, state.sequence - previous - ownCount)
    this.applyServer(state)
    this.sequence = state.sequence; this.metadata = state
    if (receivesLive(this.status.mode) || initial) {
      Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(this.server, Y.encodeStateVector(this.doc)), origin)
      this.applied = state.sequence
    } else if (!unseen && this.applied === previous) this.applied = state.sequence
    const last = newer.at(-1)
    this.setStatus({ incoming: this.applied < this.sequence,
      unseen: initial ? 0 : this.status.unseen + unseen,
      ...(last ? { activity: last.via_agent ? `Agent: ${last.label}` : `${last.actor_name ?? 'Someone'}: ${last.label || 'updated this note'}` } : {}),
    })
  }
  async setMode(mode: SyncMode, publishDraft = false) {
    await this.whenInputSettled()
    if (mode === 'live' && this.status.pending && !publishDraft) throw new Error('Choose Publish draft and switch to Live to send your private changes.')
    if (mode === 'live' && this.status.pending) await this.publishDraft()
    else await this.persist()
    this.setStatus({ mode })
    if (receivesLive(mode)) await this.pullIncoming()
    await this.remember()
    if (mode === 'live') this.schedule()
  }
  async markReviewed(expected = this.serverText()) {
    if (expected !== this.serverText()) throw new Error('More changes arrived. Refresh the comparison before marking it reviewed.')
    this.reviewed = this.serverText()
    this.setStatus({ unseen: 0 })
    await this.remember()
  }
  async pullIncoming() {
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(this.server, Y.encodeStateVector(this.doc)), LIVE_REMOTE)
    this.applied = this.sequence
    this.setStatus({ incoming: false })
    await this.keep()
  }
  change(text: string, patches?: TextEdit[], group?: string) {
    if (this.status.state === 'ended' || this.status.state === 'error') throw new Error(this.status.error ?? 'Live editing is unavailable.')
    if (group !== undefined && group !== this.group) this.undo.stopCapturing()
    this.group = group
    applyLiveEdits(this.doc, patches ?? replacementEdit(this.text(), text), LIVE_LOCAL)
  }
  history(direction: 'undo' | 'redo') {
    this.undo.stopCapturing()
    if (direction === 'undo') this.undo.undo(); else this.undo.redo()
    return this.text()
  }
  private persist(): Promise<void> {
    if (this.writing) return this.writing
    this.writing = (async () => {
      while (this.writes.length) {
        // Never mix private writes with remote or previously authorized writes.
        const first = this.writes[0]
        let count = 1
        while (count < this.writes.length && this.writes[count].pending === first.pending && this.writes[count].publish === first.publish) count++
        const writes = this.writes.splice(0, count)
        try { await this.journal.append(Y.mergeUpdates(writes.map(write => write.update)), first.pending, first.publish) }
        catch (error) { this.writes.unshift(...writes); throw new LiveStorageError(error) }
      }
    })().finally(() => { this.writing = null })
    return this.writing
  }
  private schedule(delay = 100) {
    if (this.disposed || this.timer || this.status.state === 'ended' || this.status.state === 'error') return
    this.timer = setTimeout(() => { this.timer = undefined; void this.pull().then(() => this.flush()).catch(error => this.failed(error)) }, delay)
  }
  private async refreshPending() {
    const { records, batch } = await this.journal.read()
    const pending = records.some(record => record.pending) || this.writes.some(write => write.pending)
    const queued = Boolean(batch) || records.some(record => record.pending && record.publish !== false) || this.writes.some(write => write.publish)
    if (this.status.state !== 'ended') this.setStatus({ state: queued ? 'syncing' : 'synced', pending, queued, durable: !this.writes.length, error: null })
    return queued
  }
  async flush(): Promise<void> {
    if (this.sending) return this.sending
    if (this.status.state === 'ended' || this.status.state === 'error' || this.disposed) return
    this.sending = (async () => {
      await this.persist()
      let { records, batch } = await this.journal.read()
      if (!batch) {
        const pending = [] as typeof records
        let bytes = 0
        for (const record of records) {
          if (!record.pending) continue
          if (record.publish === false) continue
          if (pending.length && bytes + record.update.length > LIVE_UPDATE_LIMIT - 1024) break
          pending.push(record); bytes += record.update.length
        }
        if (!pending.length) { await this.refreshPending(); return }
        batch = { id: crypto.randomUUID(), update: encodeBytes(Y.mergeUpdates(pending.map(record => record.update))), records: pending.map(record => record.id) }
        await this.journal.setBatch(batch)
      }
      this.own.add(batch.id)
      await this.remote.push(this.sessionId, batch.id, batch.update)
      await this.journal.acknowledge(batch)
      this.needsCheckpoint = true
      this.failureDelay = 1000
      await this.pull()
      await this.persist()
      records = (await this.journal.read()).records
      await this.journal.compact(records, Y.encodeStateAsUpdate(this.doc))
      if (await this.refreshPending()) this.schedule()
    })().finally(() => { this.sending = null; if (this.needsCheckpoint && !this.checkpointTimer && !this.checkpointing) this.scheduleCheckpoint() })
    return this.sending
  }
  async pull(): Promise<void> {
    if (this.disposed) return
    if (this.pulling) { this.pullAgain = true; return this.pulling }
    this.pulling = (async () => {
      do {
        this.pullAgain = false
        let state: LiveState | null
        try { state = await this.remote.read(this.sequence) }
        catch (error) { if (!(error instanceof LiveRemoteError) || error.status !== 400) throw error; state = await this.remote.read() }
        if (!state) throw new LiveRemoteError('This live note is unavailable. Your recovery copy is kept.', 403)
        this.applyState(state)
        await this.keep()
      } while (this.pullAgain && !this.disposed)
    })().finally(() => { this.pulling = null })
    return this.pulling
  }
  private scheduleCheckpoint() {
    clearTimeout(this.checkpointTimer)
    this.checkpointTimer = setTimeout(() => { void this.checkpoint(false, false).catch(error => this.failed(error)) }, 2000)
    this.checkpointMax ??= setTimeout(() => { void this.checkpoint(false, false).catch(error => this.failed(error)) }, 10_000)
  }
  private async publishDraft() {
    // Capture before awaiting storage or network. Deleted private typing is
    // garbage-collected in a clone, so Save sends the chosen draft, not its
    // private edit history retained for Undo on this device.
    const generation = this.generation
    const copy = createLiveDocument()
    let update: Uint8Array
    try {
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(this.doc))
      update = Y.encodeStateAsUpdate(copy, Y.encodeStateVector(this.server))
    } finally { copy.destroy() }
    if (update.length > LIVE_UPDATE_LIMIT) throw new Error('This draft is too large to publish in one save. Export a recovery copy before continuing.')
    await this.persist()
    await this.journal.publishSnapshot(update, generation)
    await this.refreshPending()
  }
  /** Auto checkpoints only already-published server state; Save authorizes this draft. */
  async checkpoint(finish = false, publish = true): Promise<void> {
    if (publish) { await this.whenInputSettled(); if (this.status.pending) await this.publishDraft() }
    if (this.checkpointing) { await this.checkpointing; if (!finish && !publish) return }
    clearTimeout(this.checkpointTimer); clearTimeout(this.checkpointMax)
    this.checkpointTimer = undefined; this.checkpointMax = undefined
    this.checkpointing = (async () => {
      do {
        if (this.status.state === 'ended' || this.status.state === 'error') throw new Error(this.status.error ?? 'Saving is unavailable.')
        await this.flush()
      } while (!this.disposed && await this.refreshPending())
      if (finish && this.status.pending) throw new Error('Save the remaining draft before finishing.')
      const result = await this.remote.checkpoint(this.sessionId, finish)
      this.needsCheckpoint = false
      if (!result.active) this.setStatus({ state: 'ended', error: null })
    })().catch(error => { this.failed(error); throw error }).finally(() => {
      this.checkpointing = null
      if (this.needsCheckpoint && !this.disposed && this.status.state !== 'error') this.scheduleCheckpoint()
    })
    return this.checkpointing
  }
  private failed(error: unknown) {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof LiveStorageError || error instanceof LiveRemoteError && [400, 403, 413].includes(error.status)) this.setStatus({ state: 'error', error: message })
    else if (error instanceof LiveRemoteError && error.status === 409 && message.includes('ended')) this.setStatus({ state: 'ended', error: message })
    else {
      this.setStatus({ state: 'offline', error: message })
      this.schedule(this.failureDelay)
      this.failureDelay = Math.min(this.failureDelay * 2, 30_000)
    }
  }
  async dispose() {
    this.disposed = true
    this.setInputPending(false)
    clearTimeout(this.timer); clearTimeout(this.checkpointTimer); clearTimeout(this.checkpointMax)
    this.disconnect?.()
    window.removeEventListener('online', this.resume)
    window.removeEventListener('focus', this.resume)
    document.removeEventListener('visibilitychange', this.foreground)
    await this.persist()
    await Promise.allSettled([this.sending, this.pulling, this.checkpointing].filter(Boolean))
    await this.remember()
    this.undo.destroy(); this.doc.destroy(); this.server.destroy()
    this.textListeners.clear(); this.listeners.clear()
  }
}
