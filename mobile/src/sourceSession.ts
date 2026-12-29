import {
  SOURCE_TEXT_LIMIT, type SourceCommand, type SourceCompletion, type SourceMeta, type SourceSelection,
} from "../../shared/sourceContract"
import { readSourceReport, sourceCommandScript } from "./sourceBridge"
import { boundedSelection, insertedCompletion, sourceReplacement } from "./sourceInput"

export type RecoveryDraft = { base: string; submitted: string | null; text: string }
export interface SourceRecovery {
  read(key: string): RecoveryDraft | null
  write(key: string, draft: RecoveryDraft): void
  remove(key: string): void
  release?(key: string): void
}
type Operation = "save" | "close" | "advanced" | "undo" | "redo" | "complete"
type Editor = {
  scope: string
  revision: number
  text: string
  generation: number
  selection: SourceSelection
  dirty: boolean
  remoteText: string | null
}
export type SourceView = {
  available: SourceMeta | null
  editor: Editor | null
  opening: boolean
  busy: SourceCommand["action"] | null
  queued: Operation | null
  error: string | null
  retryable: boolean
  journalError: boolean
  completions: SourceCompletion[] | null
}
const empty: SourceView = { available: null, editor: null, opening: false, busy: null, queued: null,
  error: null, retryable: false, journalError: false, completions: null }
const start = { start: 0, end: 0 }

/** The workbench owns document history and saves. Only unacknowledged native typing is journaled here. */
export function createSourceSession(origin: string, capability: string, inject: (script: string) => void,
  uuid: () => string, recovery: SourceRecovery) {
  let view = empty
  let base = ""
  let cursor = start
  let acknowledgedCursor = start
  let pending: { command: SourceCommand; submitted?: string } | null = null
  let timeout: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  const recoveryKey = (meta: SourceMeta) => JSON.stringify([origin, meta.recoveryKey])
  const publish = (changes: Partial<SourceView>) => {
    view = { ...view, ...changes }
    for (const fn of listeners) fn()
  }

  function journal(submitted: string | null = pending?.submitted ?? null) {
    const { editor, available } = view
    if (!editor || !available) return
    try {
      if (editor.text === base && submitted === null && editor.remoteText === null) recovery.remove(recoveryKey(available))
      else recovery.write(recoveryKey(available), { base, text: editor.text, submitted })
      if (view.journalError) publish({ journalError: false })
    } catch {
      if (!view.journalError) publish({ journalError: true })
    }
  }
  function hide(available = view.available) {
    clearTimeout(timeout)
    // Source writes already have receipts. Trimming an acknowledged checkpoint
    // can safely wait until the next time a journal is opened.
    if (view.available) {
      try { recovery.release?.(recoveryKey(view.available)) } catch { /* next launch retries cleanup */ }
    }
    pending = null
    base = ""
    cursor = acknowledgedCursor = start
    publish({ ...empty, available })
  }
  function transmit() {
    if (!pending) return
    clearTimeout(timeout)
    const command = pending.command
    publish({ busy: command.action, error: null, retryable: false })
    timeout = setTimeout(() => {
      if (pending?.command !== command) return
      publish({ error: "The workspace hasn’t confirmed this action. Retry to check it.", retryable: true })
    }, 12_000)
    inject(sourceCommandScript(origin, capability, command))
  }
  function dispatch(command: SourceCommand, submitted?: string) {
    pending = { command, submitted }
    if (submitted !== undefined) journal(submitted)
    transmit()
  }
  function readDocument() {
    const meta = view.available
    if (!meta) return
    dispatch({ id: uuid(), scope: meta.scope, revision: meta.revision, action: "open" })
  }
  function flush() {
    const { editor, available, queued } = view
    if (!editor || !available || pending || editor.remoteText !== null) return
    if (available.revision > editor.revision) { readDocument(); return }
    const header = { id: uuid(), scope: editor.scope, revision: editor.revision }
    if (editor.text !== base) {
      if (!available.editable) { publish({ error: "Editing access has changed. Your unconfirmed text is available to copy.", queued: null }); return }
      const change = sourceReplacement(base, editor.text)
      dispatch({ ...header, action: "patch", ...change, before: acknowledgedCursor, after: cursor }, editor.text)
    } else if (queued) {
      publish({ queued: null })
      dispatch(queued === "complete" ? { ...header, action: "complete", at: cursor.end } : { ...header, action: queued })
    }
  }
  function edit(scope: string, generation: number, text: string, selected?: SourceSelection) {
    const editor = view.editor
    if (!editor || editor.scope !== scope || editor.generation !== generation || !view.available?.editable
      || view.queued || editor.remoteText !== null || (pending && pending.command.action !== "patch")) return
    if (text.length > SOURCE_TEXT_LIMIT) {
      publish({ editor: { ...editor, generation: generation + 1, selection: cursor }, error: "This change exceeds the phone editor’s limit. Use the full source editor for larger files." })
      return
    }
    if (text === editor.text && !selected) return
    const change = sourceReplacement(editor.text, text)
    const at = change.from + change.insert.length
    cursor = boundedSelection(text, selected ?? { start: at, end: at })
    publish({ editor: { ...editor, text, ...(selected ? { generation: generation + 1, selection: cursor } : {}) },
      completions: null, error: view.retryable ? view.error : null })
    // flush() journals before sending; later keystrokes form the recoverable
    // tail of its in-flight patch.
    if (pending || view.available.revision > editor.revision || text === base) journal()
    flush()
  }

  function acceptDocument(text: string, revision: number, dirty: boolean, selected?: SourceSelection) {
    const meta = view.available
    if (!meta) return
    const previous = view.editor
    let draft: RecoveryDraft | null = null
    try {
      draft = recovery.read(recoveryKey(meta))
    } catch {
      publish({ opening: !previous, busy: null, error: "The recovery draft could not be read. Retry before editing.", retryable: true })
      return
    }
    // On a live refresh, even a failed disk write must not replace the text on screen.
    if (previous && previous.text !== base) draft = { base, submitted: draft?.submitted ?? null, text: previous.text }
    const desired = draft?.text ?? text
    const conflict = !!draft && desired !== text && text !== draft.base && text !== draft.submitted
    // Keep the original base on disk until the user resolves a divergent
    // snapshot. Reopening a conflict must never implicitly accept an overwrite.
    base = conflict && draft ? draft.base : text
    cursor = boundedSelection(desired, selected ?? (previous ? cursor : start))
    acknowledgedCursor = boundedSelection(base, cursor)
    const changedInput = !previous || previous.text !== desired
    publish({ opening: false, busy: null, retryable: false, error: null, completions: null,
      editor: { scope: meta.scope, text: desired, revision, dirty, remoteText: conflict ? text : null,
        generation: (previous?.generation ?? 0) + (changedInput ? 1 : 0), selection: cursor } })
    journal(null)
    if (!conflict) flush()
  }
  function receive(url: string, raw: string) {
    const report = readSourceReport(origin, capability, url, raw)
    if (!report) return false
    if (report.type === "source-state") {
      const meta = report.state
      if (!meta || meta.scope !== view.available?.scope || meta.recoveryKey !== view.available?.recoveryKey) {
        if (view.editor) journal()
        hide(meta)
      } else {
        if (meta.revision < view.available.revision) return true
        publish({ available: meta, ...(view.editor && !pending && view.editor.revision === meta.revision
          ? { editor: { ...view.editor, dirty: meta.dirty } } : {}) })
        if (!pending && view.editor && meta.revision > view.editor.revision) readDocument()
      }
      return true
    }
    if (!pending || pending.command.id !== report.id || report.scope !== view.available?.scope) return true
    clearTimeout(timeout)
    const operation = pending
    const { command } = operation
    const { result } = report
    if (!result.ok) {
      if (result.code === "failed") {
        publish({ error: result.error, retryable: true })
      } else if (result.code === "blocked") {
        pending = null
        publish({ busy: null, queued: null, available: { ...view.available, editable: false },
          error: result.error, retryable: command.action === "open" })
      } else {
        pending = null
        publish({ busy: null, queued: null, error: result.error, retryable: false })
        if (command.action !== "open" && view.editor) readDocument()
      }
      return true
    }
    pending = null
    if (command.action === "close" || command.action === "advanced") { hide(); return true }
    if (command.action === "open") {
      if (result.text === undefined) {
        publish({ busy: null, opening: true, retryable: true, error: "The workspace returned no source text." })
      } else acceptDocument(result.text, result.revision, result.dirty, result.selection)
      return true
    }
    const editor = view.editor
    if (!editor) return true
    let next = { ...editor, revision: result.revision, dirty: result.dirty }
    if (command.action === "patch" && operation.submitted !== undefined) {
      base = operation.submitted
      acknowledgedCursor = boundedSelection(base, command.after)
    } else if ((command.action === "undo" || command.action === "redo") && result.text !== undefined) {
      base = result.text
      cursor = acknowledgedCursor = boundedSelection(base, result.selection ?? cursor)
      next = { ...next, text: base, selection: cursor, generation: editor.generation + 1 }
    }
    publish({ editor: next, busy: null, retryable: false, error: null,
      completions: command.action === "complete" && cursor.end === command.at ? (result.completions ?? []) : null })
    journal(null)
    flush()
    return true
  }

  return {
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    snapshot: () => view,
    receive,
    open() {
      if (!view.available || view.editor || view.opening) return
      publish({ opening: true })
      readDocument()
    },
    openInline() {
      const meta = view.available
      if (!meta || view.editor || view.opening || pending) return
      // Recover old native drafts before handing this file to the shared editor.
      let recovered = true
      try { recovered = recovery.read(recoveryKey(meta)) !== null } catch { /* The existing recovery screen reports the failure. */ }
      if (meta.inline && !recovered) dispatch({ id: uuid(), scope: meta.scope, revision: meta.revision, action: "advanced" })
      else { publish({ opening: true }); readDocument() }
    },
    select(scope: string, generation: number, selection: SourceSelection) {
      if (view.editor?.scope !== scope || view.editor.generation !== generation) return
      cursor = boundedSelection(view.editor.text, selection)
      if (!pending && view.editor.text === base) acknowledgedCursor = cursor
      if (view.completions) publish({ completions: null })
    },
    edit,
    act(action: Operation) {
      if (!view.editor || view.queued || view.editor.remoteText !== null || view.retryable) return
      publish({ queued: action, completions: null })
      flush()
    },
    insert(item: SourceCompletion) {
      const editor = view.editor
      if (!editor || !view.completions?.includes(item) || item.from > item.to || item.to > editor.text.length) return
      const { text, selection } = insertedCompletion(item)
      edit(editor.scope, editor.generation,
        editor.text.slice(0, item.from) + text + editor.text.slice(item.to), selection)
    },
    resolve(useDraft: boolean) {
      const editor = view.editor
      if (!editor || editor.remoteText === null || pending || (useDraft && !view.available?.editable)) return
      base = editor.remoteText
      const text = useDraft ? editor.text : base
      cursor = acknowledgedCursor = boundedSelection(text, cursor)
      publish({ editor: { ...editor, remoteText: null, text, selection: cursor, generation: editor.generation + 1 },
        queued: null, error: null })
      journal()
      flush()
    },
    retry() {
      if (pending) transmit()
      else if (view.available && (view.editor || view.opening)) readDocument()
    },
    dismiss() {
      if (view.editor) journal()
      if (!view.journalError) hide()
    },
    flush,
    disconnect() { if (view.editor) journal(); hide(null) },
    dispose() { clearTimeout(timeout); listeners.clear() },
  }
}

export type SourceSession = ReturnType<typeof createSourceSession>
