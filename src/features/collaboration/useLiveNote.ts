import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { flushSync } from "react-dom"
import type { DocumentSnapshot } from "@/features/document"
import type { NoteStore } from "@/features/workbench/noteStore"
import type { TabFile } from "@/features/workbench/tabs"
import type { WorkspaceStore } from "@/features/workbench/workspaceStore"
import { addOpenText, openTextChanged, type NewestText } from "@/features/project-storage/openText"
import { accountOf } from "@/features/project-storage/model"
import { accountClient, loadClient } from "@/lib/supabase/client"
import type { LiveBinding, LiveShown, LiveTextView } from "./binding"
import { askLive, liveIsOn, rememberLive } from "./enabled"
import { keptPassages, type Kept } from "./kept"
import { onModes, rememberedMode, rememberMode } from "./mode"
import { liveCode, openNotes } from "./openNotes"
import { addOpenNote } from "./openVersions"
import { leavePassages, onPassages, passagesLeft } from "./passages"

/** How soon a note that could not go live tries again. */
const AGAIN_FIRST = 5_000
const AGAIN_MAX = 5 * 60_000
/** How often someone who only reads asks whether the note is live yet. */
const ASK_AGAIN = 10_000

/** The same name for the same draft: a page that closes halfway adds it once. */
function draftName(revision: string, text: string): string {
  let a = 0xdeadbeef,
    b = 0x41c6ce57
  for (const value of [revision, text])
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index)
      a = Math.imul(a ^ code, 2654435761)
      b = Math.imul(b ^ code, 1597334677)
    }
  return `${revision}:${text.length}:${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`
}

export type LiveNoteOptions = {
  client: WorkspaceStore
  path: string
  /** The file's id on the server and its newest version there. */
  server: { id: string; version: number } | null
  /** A hosted note that is on screen, alone or in another note, and shows its saved version. */
  wanted: boolean
  /** This person can only read. They follow live text that is there, and never start it. */
  reads: boolean
  store: NoteStore
  /** What the note opened with. */
  opening: TabFile
  /** The saved version the text in the editor is based on. */
  base: string | null
  /** Its text must not change place now: a save or a proposal is under way, or a word is being composed. */
  busy: () => boolean
  /** The text is live from now on, or the ordinary editor's again. `revision` is the saved version it goes on from. */
  onSwitch: (to: "live" | "ordinary", revision: string) => void
  /** The text does not go live now. It may later, when that is tried again. */
  onStay: () => void
  /** Stores the suggestions typed a moment ago. The ordinary review goes on with what is stored. */
  storeSuggestions: () => Promise<void>
}

export type LiveNote = {
  /** Null while the ordinary editor has the text. */
  binding: LiveBinding | null
  shown: LiveShown | null
  /** Makes the text of one rendered view. Null until the note has been live. */
  view: ((document: DocumentSnapshot) => LiveTextView) | null
  /** The document that was on screen when it went live first. */
  from: DocumentSnapshot | null
  /** Passages that someone else changed too, with this person's version of them. */
  kept: readonly Kept[]
  settle: (passage: Kept) => void
  /** Resolves when the text is not on its way between the ordinary editor and live text. */
  settled: () => Promise<void>
}

const NO_CLASHES: readonly Kept[] = []
const never = () => () => {}

/**
 * Puts an open note on live text once live editing is on for its project, under
 * the editors that show it: nothing is replaced, nothing on screen moves, and
 * nobody waits. Until then, and whenever that fails, the ordinary editor has it.
 */
export function useLiveNote({ client, path, server, wanted, reads, store, opening, base, busy, onSwitch, onStay, storeSuggestions }: LiveNoteOptions): LiveNote {
  const [held, setHeld] = useState<{ key: string; binding: LiveBinding } | null>(null)
  const [code, setCode] = useState<{ module: Awaited<ReturnType<typeof liveCode.load>>; from: DocumentSnapshot } | null>(null)
  const binding = held?.binding ?? null
  const shown = useSyncExternalStore(binding?.shown.subscribe ?? never, () => binding?.shown.snapshot() ?? null)
  /** A failed start is tried again after a while, and at once when the network or the window comes back. */
  const [attempt, setAttempt] = useState(0)
  const failed = useRef(0)
  /** The draft is from before this visit until something was saved. */
  const fromBefore = useRef(opening.savedContent !== undefined && opening.content !== (opening.savedContent ?? ""))
  const crossing = useRef<Promise<void> | null>(null)
  const latest = useRef({ base, busy, onSwitch, onStay, storeSuggestions })
  useLayoutEffect(() => {
    if (latest.current.base !== null && base !== latest.current.base && !store.snapshot().dirty) fromBefore.current = false
    latest.current = { base, busy, onSwitch, onStay, storeSuggestions }
  })

  const fileId = server?.id
  const { persistenceKey: scope, projectId } = client
  const key = projectId && fileId ? JSON.stringify([scope, fileId]) : null
  /** Passages that waited when live editing was switched off. */
  const left = useSyncExternalStore(onPassages, () => (key ? passagesLeft(scope, fileId!) : NO_CLASHES))
  const version = server?.version
  useEffect(() => {
    if (!held) return
    // Its own place in the count, for as long as it is on this text.
    void openNotes.join(held.key, () => Promise.resolve(held.binding))
    const { binding } = held
    const out = addOpenNote({ scope, version: () => binding.version() })
    const unsaved = (): NewestText["unsaved"] => {
      const { draft, dirty } = binding.shown.snapshot()
      return draft ? "private" : dirty ? "waiting" : null
    }
    let told = unsaved()
    const stop = binding.shown.subscribe(() => {
      if (told === unsaved()) return
      told = unsaved()
      openTextChanged(scope)
    })
    const gone = addOpenText({
      scope,
      fileId: binding.fileId,
      journal: binding.journal,
      // In Manual the text here is the one this person last took in, which can be older than the saved file.
      look: () => (binding.shown.snapshot().mode === "manual" && !unsaved() ? null : { text: store.snapshot().text, unsaved: unsaved() }),
    })
    // Open notes too take a choice for all notes, and one for this note in another tab.
    const follows = onModes(() => binding.follow(rememberedMode(scope, binding.fileId)))
    return () => {
      out()
      stop()
      gone()
      follows()
      openNotes.leave(held.key)
    }
  }, [held, scope, store])

  const enter = useCallback(
    (key: string, binding: LiveBinding, revision: string, taken: string) => {
      const from = store.snapshot(),
        name = draftName(revision, from.text)
      if (from.text !== taken) binding.add(name, taken, from.text)
      store.attach(binding.store(from))
      setHeld({ key, binding })
      setCode((before) => before ?? { module: liveCode.loaded()!, from })
      latest.current.onSwitch("live", revision)
    },
    [store],
  )
  // A note opened again under a new name goes on in the live note it was, before it is painted.
  useLayoutEffect(() => {
    if (!wanted || !key || binding || !opening.live || opening.revision === null || store.tells()) return
    const ready = openNotes.ready(key)
    // The text belongs to the live note, which React does not hold: this is where the editor takes it from there.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (ready) enter(key, ready, opening.revision, opening.content)
  }, [binding, enter, key, opening, store, wanted])

  useEffect(() => {
    if (!wanted || !key || !projectId || !fileId || !version || binding) return
    let gone = false
    let joined = false
    const goLive = async () => {
      await loadClient()
      const supabase = accountClient(accountOf(scope))
      if (!(await liveIsOn(scope, async () => (await askLive(supabase, projectId, fileId)).on)) || gone) return
      if (reads && !(await askLive(supabase, projectId, fileId)).room) {
        // Nobody has typed in it yet. This person cannot start that, and nothing tells them when someone else does.
        if (!gone) again = setTimeout(() => setAttempt((count) => count + 1), ASK_AGAIN)
        return
      }
      const { openLive } = await liveCode.load()
      while (latest.current.busy()) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        if (gone) return
      }
      // From here to the end no save of the ordinary editor may come between.
      let done = () => {}
      const crossed = new Promise<void>((resolve) => {
        done = resolve
      })
      crossing.current = crossed
      try {
        await client.flushLocalDrafts()
        const file = await client.read(path)
        const { revision, savedContent } = file
        // Only text that is exactly a version of the server's can start or join live text. A save that waits to be sent goes first.
        if (gone || !file.server || file.server.id !== fileId || revision === null || savedContent === null || file.unsynced || file.conflict) return
        // Edits made on an older version, which is not on this device any more: the person chooses first, as in the ordinary editor.
        if (file.draft && file.draftRevision !== undefined && file.draftRevision !== revision) return
        if (latest.current.base !== revision) return
        // Null, not the saved text: a version that came in meanwhile would make a draft of that.
        const drop = () => client.persistDrafts([{ path, content: null, baseRevision: revision }])
        // The text on screen before anything was typed: the saved file, or what a live note had.
        const shown = opening.live && !store.tells() ? opening.content : savedContent
        let taken = shown
        joined = true
        const next = await openNotes.join(key, () =>
          openLive({
            scope,
            projectId,
            fileId,
            path,
            saved: { version: file.server!.version, content: savedContent },
            mode: rememberedMode(scope, fileId),
            fromBefore: Boolean(file.draft) && fromBefore.current,
            reads,
            draft: async () => {
              await client.flushLocalDrafts()
              const { draft, content } = await client.read(path)
              if (!draft || content === shown) return null
              taken = content
              return { name: draftName(revision, content), base: shown, text: content }
            },
            discard: drop,
          }),
        )
        while (!gone && latest.current.busy()) await new Promise((resolve) => setTimeout(resolve, 50))
        if (gone || latest.current.base !== revision) return
        flushSync(() => enter(key, next, revision, taken))
        // What was typed until now is in the live note, so the ordinary draft can go once that is on this device.
        void next.keep().then(drop).catch(() => {})
      } finally {
        crossing.current = null
        done()
      }
    }
    let again: ReturnType<typeof setTimeout> | undefined
    void goLive()
      .then(() => {
        failed.current = 0
        if (!gone) latest.current.onStay()
      })
      .catch(() => {
        if (gone) return
        latest.current.onStay()
        again = setTimeout(() => setAttempt((count) => count + 1), Math.min(AGAIN_FIRST * 2 ** failed.current++, AGAIN_MAX))
      })
      .finally(() => {
        if (joined) openNotes.leave(key)
      })
    return () => {
      gone = true
      clearTimeout(again)
    }
  }, [attempt, base, binding, client, enter, fileId, key, opening, path, projectId, reads, scope, store, version, wanted])

  // Live editing was switched off, a reader's note has no live text any more, or the note was deleted and there is
  // another file in its place, as when it is recovered: the ordinary editor goes on in place, and is live again when it can be.
  const replaced = shown?.state === "no-access" && held !== null && key !== null && key !== held.key
  const over = shown?.state === "off" || shown?.state === "ended" ? shown.state : replaced ? "replaced" : null
  useEffect(() => {
    if (!held || !over) return
    const { key, binding } = held
    let gone = false
    const goBack = async () => {
      const { carryUnsent, createLocalTextStore } = await liveCode.load()
      // What others typed is a version first, or it would leave the screen until it is one.
      if (over !== "replaced")
        await binding
          .version()
          .then(() => client.sharedReviews?.refresh())
          .catch(() => {})
      await latest.current.storeSuggestions()
      while (!gone && latest.current.busy()) await new Promise((resolve) => setTimeout(resolve, 50))
      if (gone) return
      const { savedContent, revision, server } = await client.read(path)
      if (gone || savedContent === null || revision === null) return
      // What was typed and did not arrive before the note was deleted is this person's to save, however they worked in it.
      if (over === "replaced" && server) rememberMode(scope, server.id, rememberedMode(scope, binding.fileId))
      fromBefore.current = over === "replaced" || binding.shown.snapshot().fromBefore
      const placed = binding.placedIn(savedContent),
        { text } = placed
      const now = store.snapshot()
      flushSync(() => {
        store.attach(createLocalTextStore({ ...now, text, revision: now.revision + Number(text !== now.text) }, savedContent))
        openNotes.drop(key)
        const waits = [...binding.shown.snapshot().kept, ...keptPassages(placed)],
          fileId = server?.id ?? binding.fileId
        if (waits.length) leavePassages(scope, fileId, [...passagesLeft(scope, fileId), ...waits])
        setHeld(null)
        // On this device it is remembered only below: a page that closes first has to find the live note's text again.
        if (over === "off") rememberLive(scope, false, { setItem() {}, removeItem() {} })
        latest.current.onSwitch("ordinary", revision)
      })
      if (over === "replaced" && server) carryUnsent(scope, binding.fileId, server.id)
      await client.persistDrafts([{ path, content: text, baseRevision: revision }])
      await client.flushLocalDrafts()
      await binding.abandon()
      if (over === "off") rememberLive(scope, false)
    }
    void goBack().catch(() => {
      // The live note still has the text, on this device too. Looking again tells whether it is still switched off.
      if (!gone) binding.refresh()
    })
    return () => {
      gone = true
    }
  }, [client, held, over, path, scope, store])

  useEffect(() => {
    const back = () => {
      if (binding) binding.refresh()
      else if (failed.current > 0) setAttempt((count) => count + 1)
    }
    const hidden = () => {
      if (document.visibilityState === "hidden") binding?.flush()
      else back()
    }
    const leaving = () => binding?.flush()
    // Nobody has to type to learn that the network is gone.
    const cut = () => binding?.refresh()
    window.addEventListener("offline", cut)
    window.addEventListener("online", back)
    window.addEventListener("focus", back)
    window.addEventListener("pagehide", leaving)
    document.addEventListener("visibilitychange", hidden)
    return () => {
      window.removeEventListener("offline", cut)
      window.removeEventListener("online", back)
      window.removeEventListener("focus", back)
      window.removeEventListener("pagehide", leaving)
      document.removeEventListener("visibilitychange", hidden)
    }
  }, [binding])
  // The person's role changed, or the file is not in the project any more: the server says what that means for this note.
  useEffect(() => {
    // Opening already checked for journals left in another tab. A role
    // change needs fresh permissions, without another scan while typing.
    binding?.refresh(false)
  }, [binding, fileId, reads])

  const view = useMemo(() => code && ((document: DocumentSnapshot) => code.module.viewOf(store.text(), document)), [code, store])
  const settle = useCallback(
    (passage: Kept) => {
      binding?.settle(passage)
      if (fileId && left.includes(passage)) leavePassages(scope, fileId, left.filter((other) => other !== passage))
    },
    [binding, fileId, left, scope],
  )
  const settled = useCallback(async () => {
    while (crossing.current) await crossing.current
  }, [])
  const kept = shown?.kept ?? NO_CLASHES
  return { binding, shown, view, from: code?.from ?? null, kept: left.length ? [...left, ...kept] : kept, settle, settled }
}
