import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react'
import { EditorState, Compartment, StateField, type Transaction, type StateEffect } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view'
import { defaultKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { yCollab, yUndoManagerKeymap, ySyncAnnotation } from 'y-codemirror.next'
import { LiveProjectionHistory } from './projection'
import { LiveSession } from './session'
import { acquireWriter } from './mode'
import { useComponentEnvironment } from '../document/useComponentEnvironment'
import { savedComponentSource } from '../document/componentSource'
import { CustomCodeNotice, useCustomCodeGate, useCustomCodePolicy } from '../custom-code'
import { readProjectView, writeProjectView } from '../workbench/projectViews'
import { useCompactWorkbench } from '../workbench/compactWorkbench'
import { LiveControls } from './LiveControls'
import { LivePresence } from './LivePresence'
import { applySourcePatches } from '../document'
import type { RenderedEditorProps } from '../rendered/RenderedEditor'
import type { LiveRemote } from './remote'
import type { LiveState } from '../../../shared/live-note'
import { LIVE_SOURCE_LIMIT } from '../../../shared/live-note'
import { createLiveDocument, hydrateLiveDocument } from '../../../shared/live-note'
import * as Y from 'yjs'
import { LiveJournal } from './journal'
import { Banner, BannerAction, SplitPanes, type EditorView as ViewMode } from '../design-system'
import { FileHeader } from '../workbench/FileHeader'
import type { OrdinaryWorkspaceSession } from '../workbench/WorkspaceSession'
import { downloadText } from '../workbench/download'
import { LazyRenderedEditor } from '../workbench/LazyRenderedEditor'
import { formatForFilename } from '@/lib/fileAdapter'

type Props = ComponentProps<typeof OrdinaryWorkspaceSession> & {
  remote: LiveRemote; state: LiveState; onLeave: () => Promise<void>
}
const bytes = (text: string) => new TextEncoder().encode(text).length
function byteChange(transaction: Transaction) {
  let change = 0
  transaction.changes.iterChanges((from, to, _newFrom, _newTo, insert) => {
    change += bytes(insert.toString()) - bytes(transaction.startState.doc.sliceString(from, to))
  })
  return change
}
const byteSize = StateField.define({ create: state => bytes(state.doc.toString()), update: (size, transaction) => size + byteChange(transaction) })

/** A source editor bound directly to Y.Text: React never relays keystrokes. */
function LiveSource({ session, readOnly, onSave, onLimit }: { session: LiveSession; readOnly: boolean; onSave: () => void; onLimit: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const [editable] = useState(() => new Compartment())
  useEffect(() => {
    if (!host.current) return
    const editor = new EditorView({ parent: host.current,
      dispatchTransactions(transactions, view) {
        if (transactions.some(transaction => transaction.docChanged && transaction.annotation(ySyncAnnotation))) {
          // Remote input must not pull a reader back to an old offscreen caret.
          // Map CodeMirror's own scroll anchor through the exact shared delta.
          let anchor: StateEffect<unknown> | undefined = view.scrollSnapshot()
          for (const transaction of transactions) anchor = anchor?.map(transaction.changes)
          if (anchor) { view.update([...transactions, transactions.at(-1)!.state.update({ effects: anchor })]); return }
        }
        view.update(transactions)
      },
      state: EditorState.create({ doc: session.text(), extensions: [
      editable.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      // Y.Text offsets are exact source offsets, including CR in CRLF files.
      EditorState.lineSeparator.of('\n'),
      EditorView.contentAttributes.of({ 'aria-label': 'Live note source', spellcheck: 'true' }),
      EditorView.lineWrapping, lineNumbers(), drawSelection(), highlightActiveLine(), markdown(),
      keymap.of([{ key: 'Mod-s', run: () => { onSave(); return true } },
        ...yUndoManagerKeymap.map(binding => ({ ...binding, run: (view: EditorView) => view.state.readOnly || binding.run!(view) })), ...defaultKeymap]),
      byteSize,
      // Reject oversized local transactions before they enter shared state.
      EditorState.transactionFilter.of(transaction => {
        if (!transaction.docChanged) return transaction
        let invalid = transaction.startState.field(byteSize) + byteChange(transaction) > LIVE_SOURCE_LIMIT
        transaction.changes.iterChanges((_from, _to, _newFrom, _newTo, insert) => { invalid ||= insert.toString().includes('\0') })
        if (invalid) onLimit()
        return invalid ? [] : transaction
      }),
      EditorView.domEventHandlers({ beforeinput: (event, view) => {
        if (view.state.readOnly && ['historyUndo', 'historyRedo'].includes(event.inputType)) { event.preventDefault(); return true }
        return false
      } }),
      yCollab(session.doc.getText('source'), null, { undoManager: session.undo }),
      EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono, monospace)' },
        '.cm-content': { padding: '16px 12px 40vh', fontSize: '16px' }, '&.cm-focused': { outline: 'none' } }),
    ] }) })
    view.current = editor
    return () => { view.current = null; editor.destroy() }
    // The lifetime is the live session. Read-only changes reconfigure below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, editable, onSave, onLimit])
  useEffect(() => { view.current?.dispatch({ effects: editable.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) }) }, [editable, readOnly])
  return <div ref={host} className="h-full min-h-0" />
}

function JoinedWorkspace({ session, ...props }: Props & { session: LiveSession }) {
  const status = useSyncExternalStore(session.subscribe, session.snapshot)
  const compact = useCompactWorkbench()
  const [mode, setMode] = useState<ViewMode>(() => {
    const stored = readProjectView(props.client.persistenceKey, props.initial.path)
    return stored === 'source' || stored === 'rendered' || stored === 'split' ? stored : compact ? 'rendered' : 'source'
  })
  const [previewEver, setPreviewEver] = useState(mode !== 'source')
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [frozen, setFrozen] = useState(false)
  const [preview, setPreview] = useState(() => ({ text: session.text(), revision: 1, format: formatForFilename(props.initial.path) }))
  const currentPreview = useRef(preview)
  const [projection] = useState(() => { const history = new LiveProjectionHistory(); history.remember(preview); return history })
  const ended = status.state === 'ended'
  const readOnly = Boolean(props.readOnly || props.blocked || busy || frozen || ended || status.state === 'error')
  const dirty = status.pending
  const { onState, onOperationSession, initial, client, documentEmbeds } = props
  const path = initial.path
  const loadComponentSource = useCallback(async (path: string) => {
    const file = await client.read(path)
    return savedComponentSource({ ...file, revision: file.revision ?? '' })
  }, [client])
  const subscribeToStore = useCallback((listener: () => void) => client.subscribe(change => { if (change === 'files') listener() }), [client])
  const components = useComponentEnvironment(preview.text, preview.format === 'mdx' && previewEver && props.active, loadComponentSource, 0, subscribeToStore, 1)
  const policy = useCustomCodePolicy()
  // Collaborative code can arrive while a private draft exists. Never treat
  // that dirty flag as permission to execute somebody else's new code.
  const gate = useCustomCodeGate(policy, path, components, false, 1)
  const shownComponents = gate.kind === 'open' ? gate.components : undefined
  useEffect(() => { writeProjectView(client.persistenceKey, path, mode) }, [client.persistenceKey, path, mode])
  const save = useCallback(() => {
    void session.checkpoint().then(() => setNotice(null)).catch(error => setNotice(String(error.message ?? error)))
  }, [session])
  const exportSource = useCallback(() => downloadText(session.text(), path, 'text/markdown'), [path, session])
  const holdInput = useCallback((event: BeforeUnloadEvent) => event.preventDefault(), [])
  const onPendingChange = useCallback((pending: boolean) => {
    session.setInputPending(pending)
    if (pending) window.addEventListener('beforeunload', holdInput)
    else window.removeEventListener('beforeunload', holdInput)
  }, [session, holdInput])
  useEffect(() => () => window.removeEventListener('beforeunload', holdInput), [holdInput])
  const onLimit = useCallback(() => setNotice('This edit exceeds the 2 MiB live-note limit or contains a null character. The edit was not applied.'), [])
  useEffect(() => { onState(path, dirty, status.error) }, [onState, path, dirty, status.error])
  useEffect(() => {
    onOperationSession?.(path, {
      state: () => ({ dirty: session.snapshot().pending, pending: false, saving: false, reconciled: true,
        fileChangeBlocked: 'Finish live editing before moving, deleting or replacing this note.' }),
      freeze: () => setFrozen(true), release: () => setFrozen(false), persistDraft: () => session.keep(),
      whenEditFinished: () => session.whenInputSettled(),
    })
    return () => onOperationSession?.(path, null)
  }, [onOperationSession, path, session])
  useEffect(() => documentEmbeds?.register(path, {
    save: async () => { await session.checkpoint(); return true }, run: () => {},
    sourceSnapshot: () => ({ text: session.text(), pending: false }), exportSnapshot: () => null,
  }), [documentEmbeds, path, session])
  useEffect(() => {
    if (!dirty) return
    const guard = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
  // At most one display update per 250 ms. Source editing stays synchronous;
  // previews and diffs are derived views, never the authoritative document.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = session.onText(event => {
      projection.changed(event.changes)
      timer ??= setTimeout(() => {
        timer = undefined
        if (mode !== 'source' && currentPreview.current.text !== session.text()) {
          const next = { ...currentPreview.current, text: session.text(), revision: currentPreview.current.revision + 1 }
          currentPreview.current = next; projection.remember(next); setPreview(next)
        }
      }, 250)
    })
    return () => { unsubscribe(); clearTimeout(timer) }
  }, [session, mode, projection])
  const showMode = (next: ViewMode) => {
    if (next !== 'source') {
      setPreviewEver(true)
      const next = { ...currentPreview.current, text: session.text(), revision: currentPreview.current.revision + 1 }
      currentPreview.current = next; projection.remember(next); setPreview(next)
    }
    setMode(next)
  }
  const onPatch: RenderedEditorProps['onPatch'] = (revision, patches, options) => {
    if (readOnly) return false
    const before = currentPreview.current
    try {
      const mapped = projection.patches(revision, patches)
      const next = applySourcePatches({ ...before, text: session.text() }, before.revision, mapped)
      session.change(next.text, mapped, options?.group)
      currentPreview.current = next; projection.remember(next); setPreview(next)
      return true
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); return false }
  }
  const onHistory: RenderedEditorProps['onHistory'] = direction => {
    if (readOnly) return { text: session.text(), selection: { anchor: 0, head: 0 } }
    const text = session.history(direction)
    const next = { ...currentPreview.current, text, revision: currentPreview.current.revision + 1 }
    currentPreview.current = next; projection.remember(next); setPreview(next)
    return { text, selection: { anchor: 0, head: 0 } }
  }
  const finish = async () => {
    setBusy(true); setNotice(null)
    try { await session.checkpoint(true); await client.sharedReviews?.refresh(); await props.onLeave() }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <div className="wb-session">
    <FileHeader path={path} active={props.active} navigation={props.navigation}
      view={{ value: mode, views: compact ? ['source', 'rendered'] : ['source', 'split', 'rendered'], names: 'note', label: 'Live note view', onChange: showMode }}
      save={readOnly || !dirty ? null : { disabled: busy, onSave: save }} actions={[
        ...(!readOnly ? [{ label: 'Undo', onSelect: () => session.history('undo') }, { label: 'Redo', onSelect: () => session.history('redo') }] : []),
        { label: 'Export live source', onSelect: exportSource },
        ...(!props.readOnly ? [{ label: 'Finish live editing', disabled: busy, onSelect: () => void finish() }] : []),
      ]} />
    <LiveControls session={session} readOnly={readOnly} onError={setNotice}
      presence={<LivePresence session={session} active={props.active && !ended} />} />
    {(status.error || notice) && <Banner action={<BannerAction onClick={exportSource}>Export recovery copy</BannerAction>}>{status.error ?? notice}</Banner>}
    {ended && <Banner action={<BannerAction onClick={() => void props.onLeave()}>Open saved note</BannerAction>}>Live editing has ended. Export any unshared edits before leaving.</Banner>}
    <SplitPanes className="min-h-0 flex-1" show={mode === 'source' ? 'start' : mode === 'rendered' ? 'end' : 'both'} startSize="50%" aria-label="Resize live source and preview"
      start={<div hidden={mode === 'rendered'} className="h-full min-h-0"><LiveSource session={session} readOnly={readOnly} onSave={save} onLimit={onLimit} /></div>}
      end={<div hidden={mode === 'source'} className="h-full min-h-0">
        {gate.kind === 'ask' && <CustomCodeNotice files={gate.files} onRun={gate.run} onShowSource={() => showMode('source')} />}
        {previewEver && <LazyRenderedEditor document={preview} documentId={1} documentPath={path}
          readOnly={readOnly} onPatch={onPatch} onHistory={onHistory} onSave={save} onPendingChange={onPendingChange} active={props.active && mode !== 'source'} componentFileId={props.server?.id}
          componentEnvironment={shownComponents?.environment} componentError={shownComponents?.error} componentPending={gate.kind === 'ask' || shownComponents?.pending}
          documentEmbedHost={documentEmbeds?.host(path)} onEditResource={props.onOpen} onActivity={props.onActivity} />}
      </div>} />
  </div>
}

export function LiveWorkspace(props: Props) {
  const [session, setSession] = useState<LiveSession | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [recoveries, setRecoveries] = useState<{ key: string; state: LiveState }[]>([])
  const { remote, state, client } = props
  useEffect(() => {
    let active = true
    let current: LiveSession | undefined
    let lease: Awaited<ReturnType<typeof acquireWriter>> | undefined
    const opening = (async () => {
      lease = await acquireWriter(client.persistenceKey, state.file_id, state.session_id)
      if (!active) { lease.release(); return }
      current = new LiveSession(remote, client.persistenceKey, state, lease.id)
      await current.open(state)
      if (!active) return
      setSession(current)
      const pending: { key: string; state: LiveState }[] = []
      for (const room of await LiveJournal.entries(client.persistenceKey, state.file_id)) {
        if (room.key === current.journal.room) continue
        const saved = await new LiveJournal(room.key).read()
        if (saved.batch || saved.records.some(record => record.pending)) pending.push(room)
      }
      if (active) setRecoveries(pending)
    })().catch(error => { if (active) setError(String(error.message ?? error)) })
    return () => {
      active = false
      void opening.then(() => current?.dispose()).catch(() => {}).finally(() => lease?.release())
    }
    // Room metadata advances while this session owns its live state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote, client.persistenceKey, state.session_id])
  if (error) return <Banner tone="danger" action={<BannerAction onClick={() => void props.onLeave()}>Return to saved note</BannerAction>}>{error}</Banner>
  if (!session) return <div role="status">Opening live editing…</div>
  const exportRecovery = async ({ key, state: room }: { key: string; state: LiveState }) => {
    try {
      const saved = await new LiveJournal(key).read()
      // The cached server head can include updates this manual editor has
      // never pulled. Export its working journal, not an implicit merge.
      const doc = saved.records.length ? createLiveDocument() : hydrateLiveDocument(room)
      try {
        for (const record of saved.records) Y.applyUpdate(doc, record.update)
        downloadText(doc.getText('source').toString(), `recovered-${room.path.split('/').at(-1)}`, 'text/markdown')
      } finally { doc.destroy() }
    } catch (error) { setError(error instanceof Error ? error.message : String(error)) }
  }
  return <>
    {recoveries.map(room => <Banner key={room.key} action={<BannerAction onClick={() => void exportRecovery(room)}>Export earlier recovery copy</BannerAction>}>
      Another tab or earlier session has a private recovery copy on this device. It has not been published by this tab.
    </Banner>)}
    <JoinedWorkspace {...props} session={session} />
  </>
}
