import { applySourcePatches, type DocumentSnapshot, type SourcePatch } from '../document'
import type { TextChange } from '../../../shared/live-note'

/** Keep a few displayed revisions so a rendered edit can cross unrelated live edits. */
export class LiveProjectionHistory {
  private revisions = new Map<number, { snapshot: DocumentSnapshot; changes: TextChange[][] }>()
  remember(snapshot: DocumentSnapshot) {
    this.revisions.set(snapshot.revision, { snapshot, changes: [] })
    while (this.revisions.size > 4) this.revisions.delete(this.revisions.keys().next().value!)
  }
  changed(changes: TextChange[]) {
    for (const [revision, entry] of this.revisions) {
      entry.changes.push(changes)
      if (entry.changes.length > 256) this.revisions.delete(revision)
    }
  }
  patches(revision: number, patches: SourcePatch[]): SourcePatch[] {
    const entry = this.revisions.get(revision)
    if (!entry) throw new Error('The rendered view changed. Try the edit again.')
    applySourcePatches(entry.snapshot, revision, patches)
    let mapped = patches
    for (const changes of entry.changes) mapped = mapped.map(patch => {
      let shift = 0
      for (const change of changes) {
        if (change.to <= patch.from) shift += change.insert.length - (change.to - change.from)
        else if (change.from < patch.to) throw new Error('Someone changed the same passage. Review it before editing again.')
      }
      return { ...patch, from: patch.from + shift, to: patch.to + shift }
    })
    return mapped
  }
}
