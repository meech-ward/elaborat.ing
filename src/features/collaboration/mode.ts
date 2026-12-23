import { LiveJournal } from './journal'
export type SyncMode = 'live' | 'manual-live' | 'manual'
export const receivesLive = (mode: SyncMode) => mode !== 'manual'
export const syncModes: { value: SyncMode; label: string; description: string }[] = [
  { value: 'live', label: 'Live', description: 'Your edits save to the server automatically. Other edits appear live.' },
  { value: 'manual-live', label: 'Manual save · live updates', description: 'Your draft stays in this tab until Save. Other edits appear live.' },
  { value: 'manual', label: 'Manual save · manual updates', description: 'Your draft stays in this tab until Save. Review and pull other edits when ready.' },
]

/** sessionStorage survives reload, but duplicated tabs must get distinct writers. */
export async function acquireWriter(scope: string, fileId: string, epoch: string): Promise<{ id: string; release: () => void }> {
  const key = `live-writer:${JSON.stringify([scope, fileId])}`
  const remembered = sessionStorage.getItem(key)
  const candidates = remembered ? [remembered] : (await LiveJournal.entries(scope, fileId)).flatMap(entry => {
    const identity = JSON.parse(entry.key) as unknown[]
    return entry.state.session_id === epoch && typeof identity[3] === 'string' ? [identity[3]] : []
  })
  for (;;) {
    const id = candidates.shift() ?? crypto.randomUUID()
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let failure: unknown
    let acquired!: (value: boolean) => void
    const ready = new Promise<boolean>(resolve => { acquired = resolve })
    void navigator.locks.request(`${key}:${id}`, { ifAvailable: true }, async lock => {
      acquired(Boolean(lock))
      if (lock) await held
    }).catch(error => { failure = error; acquired(false) })
    if (await ready) {
      try { sessionStorage.setItem(key, id); return { id, release } }
      catch (error) { release(); throw error }
    }
    if (failure) throw new Error('Private draft ownership could not be established. Try reopening this document.', { cause: failure })
  }
}
