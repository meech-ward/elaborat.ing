import { ImageVersions } from "../images/ImageVersions"
import { downloadImageAsset } from "../images/assetDownload"
import { Bot, ChevronDown, CircleAlert, X } from "lucide-react"
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { personName } from "@/features/auth/accountName"
import { askWhetherLive, bringBack, revertWords, useLiveKnown } from "@/features/collaboration/bringBack"
import { useProjectComments } from "@/features/comments"
import { AgentChangeRow, Banner, DiffBlock, EmptyState, LoadingLine, type AgentChangeAction } from "@/features/design-system"
import { LocalConflictError } from "@/features/project-storage/fileStore"
import { RemoteError } from "@/features/project-storage/remote"
import { editorLanguageForPath, kindForPath } from "@/features/workbench/session"
import type { WorkspaceFileRef } from "@/features/workbench/workspaceStore"
import { showWords } from "@/lib/onScreen"
import { cn } from "@/lib/utils"
import { diagramPath, linkedDiagram } from "./linkedDiagram"
import type { AgentChangesSurfaceProps } from "./AgentChangesSurface"
import { revertDiagram } from "./revertDiagram"
import { DIFF_LIMIT_BYTES, type AgentChange } from "./remote"
import type { ProjectAgentChanges } from "./store"

// The Agent changes view (AgentChangesSurface.tsx loads it): the versions
// agents saved in the project, newest first. The ones since the person last
// looked show first; Show earlier adds the rest, a page at a time. Opening
// it marks everything up to now seen. The list has no contents: a change's
// diff loads when it is shown, and Revert loads the text it saves.

const keyOf = (change: Pick<AgentChange, "file_id" | "version">) => `${change.file_id}:${change.version}`

/**
 * The changes loaded, newest first. Opened at a change past the first page,
 * they are the first page and the page from that change down, and `gap` is
 * the oldest version above the changes not loaded between them.
 */
type Loaded = { changes: AgentChange[]; seen: number; more: boolean; gap: number | null }

/** A change's diff: loading, its two texts, too large to show, or failed. */
type Diff = { status: "loading" } | { status: "ready"; before: string; after: string } | { status: "too-large" } | { status: "error" }

/** What the agent did to the file, from the version before it. */
function actionOf(change: AgentChange): AgentChangeAction {
  if (change.deleted) return "deleted"
  if (!change.previous || change.previous.deleted) return "created"
  if (change.previous.path !== change.path && change.previous.same_content) return "moved"
  return "changed"
}

/** What Revert does: bring back the previous version's text and path, delete the file, or nothing (neither changed). */
function revertAction(change: AgentChange): "restore" | "delete" | null {
  if (!change.previous || change.previous.deleted) return "delete"
  if (!change.deleted && change.previous.same_content && change.previous.path === change.path) return null
  return "restore"
}

/** Revert needs the previous version's text: the agent deleted the file or changed its text. */
const restoresText = (change: AgentChange) => change.deleted || !change.previous?.same_content

/** Only the text of a note changed. Where notes are live the server undoes that in the note's newest text, and what was written since stays. */
const onlyText = ({ path, kind, deleted, previous }: AgentChange) =>
  kindForPath(path) === "note" && kind !== "image" && !deleted && previous !== null && !previous.deleted && previous.path === path && !previous.same_content

/** The change shows a diff: a text file the agent changed or created. */
function showsDiff(change: AgentChange): boolean {
  const action = actionOf(change)
  return kindForPath(change.path) !== "drawing" && (action === "changed" || action === "created")
}

/** Both texts of a change's diff together, in bytes. */
const diffSize = (change: AgentChange) => (change.size ?? 0) + (change.previous?.size ?? 0)

/**
 * Why Revert cannot run now, or null. Revert saves over this device's copy
 * (`local`), so that copy must be the agent's version (none, when the agent
 * deleted the file): newer means the file changed again, even if the list
 * loaded before that; older means the agent's version has not synced here.
 * `byServer`: the server undoes it in the text as it is by then. A draft of
 * the ordinary editor goes into the live note when that opens, and only while
 * this device still has the version it was typed on, so that comes first.
 */
function revertBlocked(change: AgentChange, local: WorkspaceFileRef | undefined, reverted: boolean, byServer = false): string | null {
  if (reverted) return "Reverted"
  const at = local?.server?.version
  if (!byServer) {
    if (!change.latest || (at !== undefined && at > change.version)) return "Changed again since"
    if (change.deleted ? at !== undefined : at !== change.version) return `This device has not synced version ${change.version} yet`
  }
  if (local && (local.draft || local.unsynced || local.conflict)) return byServer ? "Unsynced edits on this device. Open the note first." : "Unsynced edits on this device"
  return null
}

/** Once the comments show `fileId`, open the thread in them. */
function openThreadOnceShown(controller: NonNullable<ReturnType<typeof useProjectComments>>["controller"], fileId: string, threadId: string) {
  const shown = () => controller.getState().target?.file?.fileId === fileId
  if (shown()) return controller.openThread(threadId)
  const stop = controller.subscribe(() => {
    if (!shown()) return
    stop()
    controller.openThread(threadId)
  })
  setTimeout(stop, 15_000)
}

export function AgentChangesView({
  store,
  compact,
  workspace,
  readOnly,
  onOpenFile,
}: AgentChangesSurfaceProps & { store: ProjectAgentChanges }) {
  const comments = useProjectComments()
  const [focus] = useState(() => store.getState().focus)
  const focusKey = focus ? `${focus.fileId}:${focus.version}` : null
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [problem, setProblem] = useState<string | null>(null)
  const [earlier, setEarlier] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [files, setFiles] = useState<ReadonlyMap<string, WorkspaceFileRef>>(new Map())
  const [reverting, setReverting] = useState<string | null>(null)
  const [results, setResults] = useState<ReadonlyMap<string, { text: string; done: boolean }>>(new Map())
  const [attempt, setAttempt] = useState(0)
  const [diffs, setDiffs] = useState<ReadonlyMap<string, Diff>>(new Map())
  const controller = comments?.controller
  const [verifiedCanvas, setVerifiedCanvas] = useState(false)
  const currentDiagram = () => focus && diagramPath(focus, controller?.getState().target ?? null)
  const canvas = useSyncExternalStore(controller?.subscribe ?? (() => () => {}), () => verifiedCanvas ? currentDiagram() : null)
  const [focusMissing, setFocusMissing] = useState(false)
  const scrolled = useRef(false)
  /** Requests to undo something in a live note that got no answer yet. */
  const [ids] = useState(() => new Map<string, string>())
  const scope = workspace.persistenceKey
  const known = useLiveKnown(scope)
  const [unanswered, setUnanswered] = useState(false)
  const inNote = (change: AgentChange) => onlyText(change) && kindForPath(files.get(change.file_id)?.path ?? "") === "note"
  const byServer = (change: AgentChange) => known === true && inNote(change)

  // A change's two texts, when its diff shows.
  const loadDiff = useCallback(
    async (change: AgentChange) => {
      const key = keyOf(change)
      const set = (diff: Diff) => setDiffs((current) => new Map(current).set(key, diff))
      if (change.kind === "image") return;
      if (diffSize(change) > DIFF_LIMIT_BYTES) return set({ status: "too-large" })
      set({ status: "loading" })
      try {
        const texts = await store.remote.contents(store.projectId, change.file_id, change.version)
        set({ status: "ready", before: texts.previous?.content ?? "", after: texts.content ?? "" })
      } catch (error) {
        set({ status: error instanceof RemoteError && error.kind === "limit" ? "too-large" : "error" })
      }
    },
    [store],
  )

  // This device's copies, by the server's file id: where each file is now, and whether it has edits not synced yet.
  const refreshFiles = useCallback(async () => {
    const { files: listed } = await workspace.listEntries()
    setFiles(new Map(listed.flatMap((file) => (file.server ? [[file.server.id, file] as const] : []))))
    return listed
  }, [workspace])
  // Sync can bring a file's newer version while the view is open.
  useEffect(() => workspace.subscribe(() => void refreshFiles().catch(() => {})), [refreshFiles, workspace])

  useEffect(() => {
    let active = true
    const load = async () => {
      setStatus("loading")
      try {
        const listing = refreshFiles().catch(() => {})
        const page = await store.remote.list(store.projectId)
        let all = page.changes
        let more = page.more
        let gap: number | null = null
        let missing = false
        // Opened at a change past the first page: the page from it down, with a gap above it.
        if (focus && !all.some((change) => keyOf(change) === focusKey)) {
          const oldest = all.at(-1)?.version
          const at = page.more && oldest !== undefined && focus.version < oldest ? await store.remote.list(store.projectId, focus.version + 1) : null
          if (at && oldest !== undefined && at.changes.some((change) => keyOf(change) === focusKey)) {
            all = [...all, ...at.changes]
            more = at.more
            gap = oldest
          } else missing = true
        }
        const diagram = missing && focus ? await linkedDiagram(store, focus, () => controller?.getState().target ?? null) : null
        // Revert's state needs this device's copies.
        await listing
        if (!active) return
        const first = all[0]
        const seen = page.seen
        setLoaded({ changes: all, seen, more, gap })
        setFocusMissing(missing && !diagram)
        setVerifiedCanvas(Boolean(diagram))
        // The newest change starts open, and so does the one a link opened; their diffs load.
        const open = all.filter((change, index) => (index === 0 && change.version > seen) || (!missing && keyOf(change) === focusKey))
        setExpanded(new Set(open.map(keyOf)))
        for (const change of open) if (showsDiff(change)) void loadDiff(change)
        if (focus && all.some((change) => keyOf(change) === focusKey && change.version <= seen)) setEarlier(true)
        setStatus("ready")
        // Looked at: up to now, nothing is new. The marker is only a hint, so a failure is let go.
        if (first && first.version > seen) {
          const revision = Math.max(...all.map((change) => change.version))
          void store.remote.markSeen(store.projectId, revision).then(() => store.markedSeen(), () => {})
        }
      } catch {
        if (active) setStatus("error")
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [attempt, controller, focus, focusKey, loadDiff, refreshFiles, store])

  // Before a note was opened nobody has asked yet whether notes are live here. It matters only for what this person could undo.
  const asksAbout = known === null && !readOnly && !unanswered ? loaded?.changes.find(inNote)?.file_id : undefined
  useEffect(() => {
    if (!asksAbout) return
    let active = true
    askWhetherLive(scope, store.projectId, asksAbout).catch(() => {
      if (active) setUnanswered(true)
    })
    return () => {
      active = false
    }
  }, [asksAbout, scope, store])
  const asking = (change: AgentChange) => asksAbout !== undefined && inNote(change)

  // The change a link opened comes into view and takes the keyboard.
  useEffect(() => {
    if (!focus || status !== "ready" || scrolled.current) return
    scrolled.current = true
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-change-key="${focusKey}"]`)
      row?.scrollIntoView({ block: "start" })
      row?.focus({ preventScroll: true })
    })
  }, [focus, focusKey, status])

  const close = () => store.close()

  const showEarlier = async () => {
    if (!loaded) return
    if (!earlier) {
      setEarlier(true)
      if (loaded.changes.some((change) => change.version <= loaded.seen) || !loaded.more) return
    }
    setLoadingMore(true)
    setProblem(null)
    try {
      const page = await store.remote.list(store.projectId, loaded.changes[loaded.changes.length - 1].version)
      setLoaded({ ...loaded, changes: [...loaded.changes, ...page.changes], more: page.more })
    } catch {
      setProblem("Earlier changes did not load. Check your connection and try again.")
    } finally {
      setLoadingMore(false)
    }
  }

  // The changes between the first page and the page a link opened, a page at a time.
  const fillGap = async () => {
    if (!loaded || loaded.gap === null) return
    const gap = loaded.gap
    setLoadingMore(true)
    setProblem(null)
    try {
      const page = await store.remote.list(store.projectId, gap)
      const above = loaded.changes.filter((change) => change.version >= gap)
      const below = loaded.changes.filter((change) => change.version < gap)
      const until = below[0]?.version ?? 0
      const added = page.changes.filter((change) => change.version > until)
      const oldest = added.at(-1)
      // Closed once the page reaches the changes below it.
      const closed = !oldest || added.length < page.changes.length || !page.more
      setLoaded({ ...loaded, changes: [...above, ...added, ...below], gap: closed ? null : oldest.version })
    } catch {
      setProblem("Changes did not load. Check your connection and try again.")
    } finally {
      setLoadingMore(false)
    }
  }

  const revert = async (change: AgentChange) => {
    const key = keyOf(change)
    const action = revertAction(change)
    if (!action) return
    setReverting(key)
    const say = (text: string, done: boolean) => setResults((current) => new Map(current).set(key, { text, done }))
    // Pressed before it is known whether notes are live, it waits for the answer.
    if (byServer(change) || (asking(change) && (await askWhetherLive(scope, store.projectId, change.file_id).catch(() => false)))) {
      const outcome = await bringBack({ scope, projectId: store.projectId, fileId: change.file_id, action: "revert", version: change.version }, ids)
      flushSync(() => {
        say(revertWords(outcome), outcome.result === "done" || outcome.result === "same")
        setReverting((now) => (now === key ? null : now))
      })
      const words = document.querySelector(`[data-change-key="${key}"] [role="status"]`)
      showWords(words, words?.closest('[data-slot="scroll-area-viewport"]'))
      return
    }
    try {
      if (change.path.toLowerCase().endsWith(".d2")) {
        const saved = await store.remote.contents(store.projectId, change.file_id, change.version, true)
        await revertDiagram(workspace, change, saved)
        const affected = saved.companions?.map((part) => part.path).join(", ")
        const result = change.deleted ? `${change.path} is back.` : `${change.path}.`
        say(`Reverted: ${result}${affected ? ` Also reverted ${affected}.` : " No other files were changed."}`, true)
        await refreshFiles().catch(() => {})
        return
      }
      // The text Revert saves: the version before, from its diff when that loaded (none: Revert deletes the file, or only moves it back).
      let content: string | null = null
      if (action === "restore" && restoresText(change) && change.previous?.kind !== "image") {
        const diff = diffs.get(key)
        content =
          diff?.status === "ready" ? diff.before : ((await store.remote.contents(store.projectId, change.file_id, change.version, true)).previous?.content ?? null)
        if (content === null) return say(`Not reverted: version ${change.previous?.version} did not load.`, false)
      }
      const listed = await refreshFiles()
      const local = listed.find((file) => file.server?.id === change.file_id)
      const blocked = revertBlocked(change, local, false)
      if (blocked) return say(`Not reverted: ${blocked.toLowerCase()}.`, false)
      const before = change.previous?.version
      // Where the file was before the agent's change.
      const path = change.previous?.path ?? change.path
      if (action === "restore" && change.previous?.kind === "image" && change.previous.asset) {
        if (!workspace.cacheImage) throw new Error("Image history is unavailable on this device.");
        if (local?.path !== path && listed.some(file => file.path === path)) return say(`Not reverted: another file is at ${path} now.`, false);
        const asset = change.previous.asset;
        const [bytes, preview] = await Promise.all([downloadImageAsset(store.projectId, asset), downloadImageAsset(store.projectId, asset, true)]);
        await workspace.cacheImage(bytes, asset, preview);
        await workspace.save(local?.revision && local.path !== path
          ? [{ kind: "move", from: local.path, to: path, expectedRevision: local.revision, asset }]
          : [{ kind: "asset", path, asset, expectedRevision: local?.revision ?? null }]);
        say(`Reverted: image version ${before} is saved as a new version.`, true);
      } else if (action === "delete") {
        // The agent created the file: reverting deletes it.
        if (!local?.revision) return say(`Not reverted: ${change.path} is not on this device.`, false)
        await workspace.save([{ kind: "delete", path: local.path, expectedRevision: local.revision }])
        say(`Reverted: ${local.path} is deleted, as it was before.`, true)
      } else if (local?.revision && local.path !== path) {
        // The agent moved the file: it moves back, with the version before's text when the agent changed that too.
        if (listed.some((file) => file.path === path)) return say(`Not reverted: another file is at ${path} now.`, false)
        await workspace.save([{ kind: "move", from: local.path, to: path, expectedRevision: local.revision, ...(content === null ? {} : { content }) }])
        say(content === null ? `Reverted: the file is back at ${path}.` : `Reverted: the file is back at ${path}, with version ${before}'s text.`, true)
      } else if (local?.revision && content !== null) {
        await workspace.write(local.path, { content, expectedRevision: local.revision })
        say(`Reverted: version ${before}'s text is saved as a new version.`, true)
      } else if (content !== null) {
        // The agent deleted the file: it comes back where it was.
        if (listed.some((file) => file.path === path)) return say(`Not reverted: another file is at ${path} now.`, false)
        await workspace.save([{ kind: "write", path, content, expectedRevision: null, requireClean: true, expectedServer: null }])
        say(`Reverted: ${path} is back, with version ${before}'s text.`, true)
      }
      await refreshFiles().catch(() => {})
    } catch (error) {
      say(
        error instanceof LocalConflictError
          ? `Not reverted: ${change.path} changed on this device just now. Try again.`
          : `Not reverted: ${error instanceof Error ? error.message : String(error)}`,
        false,
      )
    } finally {
      setReverting(null)
    }
  }

  const open = (path: string) => {
    close()
    onOpenFile(path)
  }

  const touch = compact
  // The first change below the gap, which Show changes in between sits over.
  const gap = loaded?.gap ?? null
  const belowGap = gap === null ? undefined : loaded?.changes.find((change) => change.version < gap)
  const gapKey = belowGap ? keyOf(belowGap) : null
  const row = (change: AgentChange) => {
    const key = keyOf(change)
    const local = files.get(change.file_id)
    const kind = kindForPath(change.path)
    const action = actionOf(change)
    const result = results.get(key)
    const person = change.author ? (personName(change.author.name ?? null, change.author.email) ?? null) : null
    const isExpanded = expanded.has(key)
    const diff = diffs.get(key)
    const thread = change.thread
    const blocked = revertBlocked(change, local, result?.done === true, byServer(change))
    let body
    if (kind === "image") {
      body = isExpanded ? <ImageVersions projectId={store.projectId} before={change.previous?.asset ?? null} after={change.deleted ? null : change.asset ?? null} /> : null;
    } else if (kind === "drawing") {
      body = <p className="m-0 text-muted-foreground">Canvas changed. Open the drawing to see it.</p>
    } else if (action === "deleted") {
      body = <p className="m-0 text-muted-foreground">The file was deleted{change.previous ? `. Revert brings back version ${change.previous.version}.` : "."}</p>
    } else if (action === "moved") {
      body = <p className="m-0 text-muted-foreground">Moved from {change.previous?.path}. The text did not change.</p>
    } else if (!isExpanded) {
      body = null
    } else if (diff?.status === "ready") {
      body = (
        <DiffBlock
          before={diff.before}
          after={diff.after}
          language={editorLanguageForPath(change.path)}
          beforeLabel={change.previous ? `Version ${change.previous.version}` : "Before"}
          afterLabel={`Version ${change.version}`}
          legend={
            change.previous
              ? `Lines marked − were in version ${change.previous.version}, and lines marked + are in version ${change.version}.`
              : `The agent created the file: every line is new in version ${change.version}.`
          }
          className="h-[min(50dvh,24rem)]"
        />
      )
    } else if (diff?.status === "too-large") {
      body = <p className="m-0 text-muted-foreground">Too large to show here. Open the file to see it.</p>
    } else if (diff?.status === "error") {
      body = (
        <p className="m-0 text-muted-foreground">
          The changes did not load.{" "}
          <Button variant="inline" size="inline" onClick={() => void loadDiff(change)}>
            Try again
          </Button>
        </p>
      )
    } else {
      body = <LoadingLine label="Loading the changes" />
    }
    return (
      <Fragment key={key}>
        {key === gapKey && (
          <li>
            <Button variant="ghost" size={touch ? "touch" : "sm"} disabled={loadingMore} onClick={() => void fillGap()}>
              <ChevronDown data-icon="inline-start" aria-hidden="true" />
              {loadingMore ? "Loading…" : "Show changes in between"}
            </Button>
          </li>
        )}
        <li>
          <AgentChangeRow
            data-change-key={key}
            agent={change.agent}
            person={person}
            path={change.path}
            kind={kind}
            action={action}
            movedFrom={action === "moved" ? change.previous?.path : undefined}
            version={change.version}
            when={change.created_at}
            isNew={loaded !== null && change.version > loaded.seen}
            active={focusKey === key}
            size={touch ? "touch" : "default"}
            thread={
              thread
                ? {
                    opening: thread.opening,
                    onShow:
                      local && comments
                        ? () => {
                            open(local.path)
                            openThreadOnceShown(comments.controller, change.file_id, thread.id)
                          }
                        : undefined,
                  }
                : null
            }
            expanded={isExpanded}
            onExpandedChange={(next) => {
              setExpanded((current) => {
                const changed = new Set(current)
                if (next) changed.add(key)
                else changed.delete(key)
                return changed
              })
              if (next && showsDiff(change) && (!diff || diff.status === "error")) void loadDiff(change)
            }}
            onOpen={local ? () => open(local.path) : undefined}
            onRevert={readOnly || !revertAction(change) ? undefined : () => void revert(change)}
            // While it is asked nothing is said that the answer takes back.
            revertBlocked={blocked && asking(change) ? true : blocked}
            reverting={reverting === key}
            revertStays={byServer(change) || asking(change)}
            status={result?.text}
          >
            {body}
          </AgentChangeRow>
        </li>
      </Fragment>
    )
  }

  const fresh = loaded ? loaded.changes.filter((change) => change.version > loaded.seen) : []
  const older = loaded ? loaded.changes.filter((change) => change.version <= loaded.seen) : []
  const canShowEarlier = loaded !== null && (!earlier ? older.length > 0 || loaded.more : loaded.more)

  let content
  if (status === "loading" && !loaded) {
    content = null
  } else if (status === "error") {
    content = (
      <EmptyState
        icon={<CircleAlert />}
        title="Agent changes did not load"
        description="Check your connection and try again."
        actions={
          <Button variant="secondary" size={touch ? "touch" : "default"} onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        }
        className="py-10"
      />
    )
  } else if (loaded) {
    const listClass = cn("m-0 flex list-none flex-col p-0", touch ? "gap-2.5" : "gap-2")
    content = (
      <>
        {canvas && focus && (
          <div data-change-key={focusKey} className="rounded-md border p-3 text-sm">
            <p className="m-0 font-medium">{canvas} · Canvas changed in version {focus.version}</p>
            <Button variant="inline" size="inline" onClick={() => {
              const path = currentDiagram()
              if (path) open(path)
            }}>Open current diagram</Button>
          </div>
        )}
        {(focusMissing || (verifiedCanvas && !canvas)) && <Banner tone="info">That version is not an agent change.</Banner>}
        {fresh.length > 0 ? (
          <section aria-label="New since you last looked" className="flex flex-col gap-2">
            <h3 className="m-0 flex h-6 items-center gap-1.5 px-1 text-[11px] leading-none font-semibold tracking-[0.07em] text-dim uppercase">
              New since you last looked <span className="font-mono font-normal tracking-normal">{fresh.length}</span>
            </h3>
            <ul className={listClass}>{fresh.map(row)}</ul>
          </section>
        ) : (
          <EmptyState
            icon={<Bot />}
            title={canvas ? "Nothing new in the file list" : loaded.changes.length === 0 && !loaded.more ? "No agent changes yet" : "Nothing new"}
            description={canvas ? "Canvas changes are shown with their diagram." :
              loaded.changes.length === 0 && !loaded.more
                ? "When an agent saves a file in this project, it shows here."
                : "No agent has saved a file here since you last looked."
            }
            className="py-8"
          />
        )}
        {earlier && older.length > 0 && (
          <section aria-label="Earlier" className="flex flex-col gap-2">
            <h3 className="m-0 flex h-6 items-center gap-1.5 px-1 text-[11px] leading-none font-semibold tracking-[0.07em] text-dim uppercase">Earlier</h3>
            <ul className={listClass}>{older.map(row)}</ul>
          </section>
        )}
        {problem && <p role="alert" className="m-0 px-1 text-xs text-destructive">{problem}</p>}
        {canShowEarlier && (
          <Button variant="ghost" size={touch ? "touch" : "sm"} className="self-start" disabled={loadingMore} onClick={() => void showEarlier()}>
            <ChevronDown data-icon="inline-start" aria-hidden="true" />
            {loadingMore ? "Loading…" : "Show earlier"}
          </Button>
        )}
      </>
    )
  }

  return (
    <Sheet open onOpenChange={(next) => !next && close()}>
      <SheetContent
        side={compact ? "bottom" : "right"}
        showCloseButton={false}
        className={cn(
          "gap-0 overflow-hidden border-border p-0 shadow-panel",
          compact
            ? "rounded-t-panel border-x data-[side=bottom]:h-[85svh]"
            : "data-[side=right]:w-[min(800px,100vw)] data-[side=right]:sm:max-w-none",
        )}
      >
        {compact && (
          <div aria-hidden="true" className="flex shrink-0 justify-center pt-2">
            <span className="h-1 w-9 rounded-pill bg-border" />
          </div>
        )}
        <div className={cn("flex shrink-0 items-center gap-2 border-b border-border", touch ? "h-14 pr-2.5 pl-4" : "h-12 pr-2 pl-3.5")}>
          <Bot aria-hidden="true" className={cn("shrink-0 text-muted-foreground", touch ? "size-5" : "size-4")} />
          <SheetTitle className={cn("leading-none font-semibold", touch ? "text-[17px]" : "text-sm")}>Agent changes</SheetTitle>
          <SheetClose
            render={<Button variant="ghost" size={touch ? "icon-lg" : "icon"} className="ml-auto" aria-label="Close agent changes" />}
          >
            <X aria-hidden="true" />
          </SheetClose>
        </div>
        <SheetDescription className="sr-only">The files agents saved in this project, newest first.</SheetDescription>
        {status === "loading" && <LoadingLine label="Loading agent changes" className="shrink-0" />}
        <ScrollArea className="min-h-0 flex-1">
          <div className={cn("flex flex-col", touch ? "gap-4 p-3 pb-6 text-[15px]" : "gap-3.5 p-3 text-[13px]")}>{content}</div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
