import { useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { History, X } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { bringBack, restoreWords, useLiveKnown } from "@/features/collaboration/bringBack"
import { Banner, DiffBlock, LoadingLine } from "@/features/design-system"
import { holdOnScreen, showWords, type Hold } from "@/lib/onScreen"
import { loadClient } from "@/lib/supabase/client"
import { cn } from "@/lib/utils"
import { ImageVersions } from "../images/ImageVersions"
import { byteLength } from "../project-storage/model"
import { editorLanguageForPath, kindForPath } from "../workbench/session"
import type { WorkspaceFileRef } from "../workbench/workspaceStore"
import type { FileHistoryViewProps } from "./context"
import { formatHistoryDay, formatHistoryTimestamp, groupVersions, historyAuthorNames, historyDay, historyOrigin, versionKey, withNewest, writtenLive, HISTORY_TIME_ZONE } from "./grouping"
import { SupabaseFileHistoryRemote, type DeletedFile, type FileHistoryAuthor, type FileHistoryPage, type FileHistoryRemote, type FileVersion, type FileVersionContent } from "./remote"
import { recoverDeletedVersion, restoreBlocked, restoreVersion } from "./restore"

const DIFF_LIMIT = 1024 * 1024
type Contents = (version: FileVersion) => Promise<FileVersionContent>

/** Each comparison loads independently, only while expanded. */
function Comparison({ remote, projectId, fileId, first, after, contents }: {
  remote: FileHistoryRemote; projectId: string; fileId: string; first: FileVersion; after: FileVersion; contents: Contents
}) {
  const [loaded, setLoaded] = useState<{ before: FileVersionContent | null; after: FileVersionContent } | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        // Revision order defines the before state, even when transaction timestamps cross midnight out of order.
        const [before, end] = await Promise.all([
          remote.predecessor(projectId, fileId, first.version).then(row => row ? contents(row) : null),
          contents(after),
        ])
        if (active) { setLoaded({ before, after: end }); setFailed(false) }
      } catch { if (active) setFailed(true) }
    }
    void load()
    return () => { active = false }
  }, [remote, projectId, fileId, first.version, after, contents, attempt])
  if (failed) return <p role="alert">The comparison did not load. <Button variant="inline" size="inline" onClick={() => { setFailed(false); setAttempt(value => value + 1) }}>Try again</Button></p>
  if (!loaded) return <LoadingLine label="Loading the changes" />
  const { before, after: end } = loaded
  const beforeText = before?.content ?? ""
  const afterText = end.content ?? ""
  return <div className="flex flex-col gap-2">
    <p className="m-0 text-xs text-muted-foreground">{before ? `Before: version ${before.version} at ${before.path}` : "Before: the file did not exist"}. After: version {end.version} at {end.path}{end.deleted ? " (deleted)" : ""}.</p>
    {end.version !== after.version && <p className="m-0 text-xs text-muted-foreground">Version {after.version} took newer text while people were typing. It is version {end.version} now.</p>}
    {before?.kind === "image" || end.kind === "image"
      ? <ImageVersions projectId={projectId} before={before?.deleted ? null : before?.asset ?? null} after={end.deleted ? null : end.asset} />
      : byteLength(beforeText) + byteLength(afterText) > DIFF_LIMIT
        ? <p className="m-0 text-muted-foreground">Too large to compare here. You can still restore an individual save.</p>
        : <DiffBlock before={beforeText} after={afterText} language={editorLanguageForPath(end.path)}
          beforeLabel={before ? `Version ${before.version}` : "Before creation"} afterLabel={`Version ${end.version}`}
          className="h-[min(45dvh,24rem)]" />}
  </div>
}

export function FileHistoryView({ workspace, projectId, path, compact, readOnly, isDirty, onClose, deleted, onBack, selected }: FileHistoryViewProps & { deleted?: DeletedFile; onBack?: () => void }) {
  const [remote, setRemote] = useState<FileHistoryRemote | null>(null)
  const [page, setPage] = useState<FileHistoryPage | null>(null)
  const [baseline, setBaseline] = useState<WorkspaceFileRef | null>(null)
  const [current, setCurrent] = useState<WorkspaceFileRef | undefined>()
  const [authors, setAuthors] = useState<FileHistoryAuthor[]>([])
  const [authorsFailed, setAuthorsFailed] = useState(false)
  const [byAgents, setByAgents] = useState<ReadonlySet<number>>(new Set())
  const [problem, setProblem] = useState<string | null>(null)
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  const [attempt, setAttempt] = useState(0)
  const [latestKnown, setLatestKnown] = useState(0)
  const [chosenContent, setChosenContent] = useState<FileVersionContent | null>(null)
  const [expandedDays, setExpandedDays] = useState<ReadonlySet<string>>(new Set())
  const [expandedSaves, setExpandedSaves] = useState<ReadonlySet<number>>(new Set())
  const [loadingMore, setLoadingMore] = useState(false)
  const [restoring, setRestoring] = useState<number | null>(null)
  const [results, setResults] = useState<ReadonlyMap<number, string>>(new Map())
  const [restored, setRestored] = useState(false)
  const [destination, setDestination] = useState(path)
  /** Of a note on live text: the version that was brought back last, and the requests that got no answer yet. */
  const [broughtBack, setBroughtBack] = useState<number | null>(null)
  const [ids] = useState(() => new Map<string, string>())
  const area = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const held = useRef<Hold | null>(null)
  const fileId = deleted?.file_id ?? baseline?.server?.id
  /** The server restores in the text as it is by then, so nothing typed since this list loaded is in the way. */
  const byServer = useLiveKnown(workspace.persistenceKey) === true && !deleted && kindForPath(current?.path ?? path) === "note"
  const contents = useMemo<Contents>(() => {
    const cache = new Map<number, Promise<FileVersionContent>>()
    if (chosenContent && chosenContent.file_id === fileId) cache.set(chosenContent.version, Promise.resolve(chosenContent))
    return version => {
      if (!remote || version.file_id !== fileId) return Promise.reject(new Error("History is not ready for this file."))
      let pending = cache.get(version.version)
      if (!pending) {
        pending = remote.content(projectId, fileId, version.version).catch(error => { cache.delete(version.version); throw error })
        cache.set(version.version, pending)
      }
      return pending
    }
  }, [remote, projectId, fileId, chosenContent])

  useEffect(() => {
    let active = true
    const load = async () => {
      setStatus("loading"); setProblem(null)
      try {
        const [{ files }, client] = await Promise.all([deleted ? Promise.resolve({ files: [] }) : workspace.listEntries(), loadClient()])
        const file = deleted ? undefined : files.find(row => row.path === path)
        const identity = deleted?.file_id ?? file?.server?.id
        if (!active) return
        setBaseline(file ?? null); setCurrent(file)
        if (selected && selected.fileId !== identity) throw new Error("The selected file has changed.")
        if (!identity) { setStatus("ready"); return }
        const service = new SupabaseFileHistoryRemote(client)
        setRemote(service)
        // Authors never hold up the requested history.
        void service.authors(projectId).then(value => { if (active) { setAuthors(value); setAuthorsFailed(false) } }, () => { if (active) setAuthorsFailed(true) })
        // An iOS list selection names a snapshot, never a restore command.
        // Re-read the latest version too, so a newer save still blocks restore.
        const [latest, chosen] = await Promise.all([
          service.list(projectId, identity),
          selected ? service.content(projectId, identity, selected.version) : null,
        ])
        if (!active) return
        if (chosen && (chosen.file_id !== identity || chosen.version !== selected?.version)) throw new Error("Invalid snapshot.")
        const listing = chosen ? { versions: [chosen], previous: null, more: false } : latest
        setLatestKnown(latest.versions.reduce((max, version) => Math.max(version.version, max), 0))
        setChosenContent(chosen)
        if (chosen) setExpandedSaves(new Set([chosen.version]))
        setPage(listing)
        setExpandedDays(new Set(groupVersions(listing.versions, listing.previous).slice(0, 1).map(day => day.day)))
        setStatus("ready")
      } catch { if (active) setStatus("error") }
    }
    void load()
    return () => { active = false }
  }, [workspace, projectId, path, attempt, deleted, selected])

  useEffect(() => {
    if (!baseline?.server) return
    let active = true
    const refresh = async () => {
      try {
        const { files } = await workspace.listEntries()
        if (active) setCurrent(files.find(file => file.server?.id === baseline.server?.id))
      } catch { /* A failed refresh cannot authorize a restore; restore rechecks before saving. */ }
    }
    const stop = workspace.subscribe(() => void refresh())
    void refresh()
    return () => { active = false; stop() }
  }, [workspace, baseline])

  const days = page ? groupVersions(page.versions, page.previous) : []
  const live = writtenLive(page?.versions ?? [])
  useEffect(() => {
    if (!live || !remote || !fileId) return
    let active = true
    // Asked again with more versions. Without an answer the names stay as they are.
    void remote.agentVersions(projectId, fileId).then(versions => { if (active) setByAgents(new Set(versions)) }, () => {})
    return () => { active = false }
  }, [live, remote, projectId, fileId, page])
  const latest = page?.versions.reduce((version, row) => Math.max(version, row.version), latestKnown)
  const baselineVersion = page?.versions.find(version => version.version === baseline?.server?.version) ?? page?.versions[0]
  let blocked = baselineVersion ? restoreBlocked(current, baselineVersion, readOnly, isDirty(current?.path ?? path)) : "This file has not synced yet."
  if (!byServer) {
    if (!blocked && baseline && (baseline.revision !== current?.revision || baseline.server?.version !== current?.server?.version || baseline.path !== current?.path)) blocked = "This file changed since history loaded. Close and reopen history before restoring."
    if (!blocked && (baseline?.server?.version ?? 0) < (latest ?? 0)) blocked = "Sync the latest version before restoring."
    if (deleted) blocked = readOnly
    if (restored) blocked = deleted ? "A recovered copy was saved on this device." : "Restored. Close and reopen history to see the new save after sync."
  }

  const showEarlier = async () => {
    if (!remote || !fileId || !page || days.length === 0) return
    setLoadingMore(true); setProblem(null)
    try {
      const earlier = await remote.list(projectId, fileId, days.at(-1)!.day)
      setPage({ ...earlier, versions: [...page.versions, ...earlier.versions] })
    } catch { setProblem("Earlier saves did not load. Check your connection and try again.") }
    finally { setLoadingMore(false) }
  }
  const restore = async (version: FileVersion) => {
    if ((!deleted && !baseline) || blocked || restoring !== null || readOnly) return
    setRestoring(versionKey(version))
    try {
      const value = await contents(version)
      if (value.version !== version.version) throw new Error("This version has newer text now. Close and reopen history, and look at it again before restoring it.")
      if (deleted) await recoverDeletedVersion({ workspace, projectId, deleted, version: value, destination, readOnly, isDirty })
      else if (baseline) await restoreVersion({ workspace, projectId, file: baseline, version, content: value.content, readOnly, isDirty })
      const message = deleted ? `Version ${version.version} recovered to ${destination} on this device. Sync will create a new file.` :
        `Version ${version.version} saved on this device as a new save. Sync checks the server revision.`
      setResults(values => new Map(values).set(versionKey(version), message))
      setRestored(true)
    } catch (error) { setResults(values => new Map(values).set(versionKey(version), `Not restored: ${error instanceof Error ? error.message : String(error)}`)) }
    finally { setRestoring(null) }
  }
  /** The newest versions come into the list as it is. Returns them, or null when they did not load. */
  const loadNewest = async (): Promise<FileVersion[] | null> => {
    const newest = await remote!.list(projectId, fileId!).catch(() => null)
    if (!newest?.versions.length) return null
    setPage(loaded => loaded && withNewest(loaded, newest))
    setExpandedDays(values => toggle(values, historyDay(newest.versions[0].created_at), true))
    return newest.versions
  }
  const restoreLive = async (version: FileVersion, button: Element) => {
    if (!remote || !fileId || blocked || restoring !== null) return
    const key = versionKey(version)
    setRestoring(key); setBroughtBack(null); setResults(new Map())
    held.current?.end()
    held.current = area.current && list.current && holdOnScreen(button, area.current, list.current)
    const outcome = await bringBack({ scope: workspace.persistenceKey, projectId, fileId, action: "restore", version: version.version }, ids)
    const done = outcome.result === "done"
    const newest = done || outcome.result === "changed" ? await loadNewest() : null
    const words = restoreWords(outcome, version.version, newest?.find(row => versionKey(row) === key)?.version)
    flushSync(() => {
      setResults(new Map([[key, done && !newest ? `${words} The list did not load again. Close it and open it again to see the new version.` : words]]))
      if (done) setBroughtBack(key)
      setRestoring(null)
    })
    held.current?.keep()
    showWords(button.nextElementSibling, area.current)
  }
  const toggle = <T,>(values: ReadonlySet<T>, value: T, open: boolean) => {
    const next = new Set(values)
    if (open) next.add(value); else next.delete(value)
    return next
  }

  return <Sheet open onOpenChange={open => { if (!open) onClose() }}>
    <SheetContent side={compact ? "bottom" : "right"} showCloseButton={false}
      className={cn("gap-0 overflow-hidden border-border p-0 shadow-panel", compact ? "rounded-t-panel data-[side=bottom]:h-[90svh]" : "data-[side=right]:w-[min(800px,100vw)] data-[side=right]:sm:max-w-none")}>
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        {onBack && <Button variant="ghost" size="sm" onClick={onBack}>Deleted files</Button>}
        <History className="size-4 text-muted-foreground" aria-hidden="true" />
        <SheetTitle className="text-sm">Version history</SheetTitle>
        <SheetClose render={<Button variant="ghost" size="icon" className="ml-auto" aria-label="Close version history" />}><X aria-hidden="true" /></SheetClose>
      </div>
      <div ref={area} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        <SheetDescription className="mb-3"><span className="break-all">{current?.path ?? path}</span>. Days and timestamps use {HISTORY_TIME_ZONE}. {live
          ? "Text typed live is saved as it grows, in versions of up to ten minutes. Version numbers count the changes in the whole project, so some are missing here."
          : "Every underlying save is kept."}</SheetDescription>
        {deleted ? <>
          <p className="mb-3 text-xs text-muted-foreground">Deleted in version {deleted.version}. Recover a saved version as a new file. Previous sharing and discussions stay with the deleted file.</p>
          {!readOnly && <label className="mb-3 block text-sm">Recover to path<Input value={destination} disabled={restoring !== null || restored} onChange={event => setDestination(event.target.value)} /></label>}
        </> : byServer ? !readOnly && <p className="mb-3 text-xs text-muted-foreground">Restore brings the text of a version back for everyone, as a new version. Every other version stays in this list.{current?.unsent === "private" && " Your private draft stays too, on top of that text."}</p>
          : <p className="mb-3 text-xs text-muted-foreground">Restore copies a save’s content to the current path as a new revision-checked save. For D2, it restores the source and regenerates the canvas with the current layout.</p>}
        {status === "loading" && <LoadingLine label="Loading version history" />}
        {status === "error" && <Banner tone="danger">Version history needs a connection and project access. <Button variant="inline" size="inline" onClick={() => setAttempt(value => value + 1)}>Try again</Button></Banner>}
        {status === "ready" && !fileId && <p>Save and sync this file to start its version history.</p>}
        {status === "ready" && page?.versions.length === 0 && <p>No saved versions are available.</p>}
        {authorsFailed && <p className="mb-3 text-xs text-muted-foreground">Author names did not load. Saves show account IDs where available.</p>}
        {blocked && !readOnly && fileId && <p className="mb-3 text-xs text-muted-foreground">{blocked}</p>}
        <div ref={list} className="flex flex-col gap-3">
          {remote && fileId && days.map(day => {
            // On phones a late comparison can push a save out from under a tap.
            const combined = !selected && <>
              <h3 className="m-0 text-xs font-semibold text-muted-foreground">Combined changes for this day</h3>
              {/* On a phone the next day follows this comparison. Reserve
                  the text diff's height and the labels above it while both
                  the versions and the comparison editor are loading. */}
              <div className={compact && day.after.kind === "text" ? "min-h-[calc(clamp(12rem,45dvh,24rem)+6rem)]" : undefined}>
                <Comparison remote={remote} projectId={projectId} fileId={fileId} first={day.versions.at(-1)!} after={day.after} contents={contents} />
              </div>
            </>
            return <details key={day.day} open={expandedDays.has(day.day)}
              onToggle={event => { const open = event.currentTarget.open; setExpandedDays(values => toggle(values, day.day, open)) }}
              className="rounded-panel border border-border">
              <summary className="cursor-pointer rounded-panel px-3 py-3 font-semibold focus-visible:outline-2 focus-visible:outline-ring">{formatHistoryDay(day.day)} · {day.versions.length} {live ? "version" : "save"}{day.versions.length === 1 ? "" : "s"}</summary>
              {expandedDays.has(day.day) && <div className="flex flex-col gap-4 px-3 pb-3">
                {!compact && combined}
                <div className="flex flex-col gap-2" aria-label={`Individual saves on ${formatHistoryDay(day.day)}`}>
                  {day.versions.map(version => <details key={versionKey(version)} open={expandedSaves.has(versionKey(version))}
                    onToggle={event => { const open = event.currentTarget.open; setExpandedSaves(values => toggle(values, versionKey(version), open)) }}
                    className="rounded-tool border border-border">
                    <summary className="cursor-pointer px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring">
                      <span className="font-semibold">Version {version.version}</span> · {historyAuthorNames(version, authors)}{live && byAgents.has(version.version) && " (by an agent)"} · <time dateTime={version.created_at}>{formatHistoryTimestamp(version.created_at)}</time>{historyOrigin(version) && ` · ${historyOrigin(version)}`}
                    </summary>
                    {expandedSaves.has(versionKey(version)) && <div className="flex flex-col gap-3 px-3 pb-3">
                      <p className="m-0 break-all text-xs text-muted-foreground">Saved at {version.path}{version.deleted ? " (deleted)" : ""}</p>
                      {version.started_at && <p className="m-0 text-xs text-muted-foreground">Typed live from <time dateTime={version.started_at}>{formatHistoryTimestamp(version.started_at)}</time> to <time dateTime={version.created_at}>{formatHistoryTimestamp(version.created_at)}</time></p>}
                      <Comparison remote={remote} projectId={projectId} fileId={fileId} first={version} after={version} contents={contents} />
                      {byServer && (!readOnly || results.has(versionKey(version))) && <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        {!readOnly && !version.deleted && <Button variant="secondary" size={compact ? "touch" : "sm"}
                          className="relative pointer-coarse:after:absolute pointer-coarse:after:-inset-y-0.5 pointer-coarse:after:inset-x-0 data-disabled:pointer-events-none data-disabled:opacity-45"
                          // Whoever pressed it with a key is still on it when it is done.
                          focusableWhenDisabled disabled={Boolean(blocked) || Boolean(restoreBlocked(current, version, readOnly)) || restoring !== null || broughtBack === versionKey(version)}
                          onClick={event => void restoreLive(version, event.currentTarget)}>{restoring === versionKey(version) ? "Restoring…" : broughtBack === versionKey(version) ? "Restored" : `Restore version ${version.version}`}</Button>}
                        <p role="status" className="m-0 min-w-0 flex-1 scroll-mb-3 basis-60 text-xs">{results.get(versionKey(version))}</p>
                      </div>}
                      {!byServer && !readOnly && !version.deleted && <Button variant="secondary" className="self-start" size={compact ? "touch" : "sm"}
                        disabled={Boolean(blocked) || (!deleted && Boolean(restoreBlocked(current, version, readOnly, isDirty(current?.path ?? path)))) || restoring !== null || version.version === baseline?.server?.version}
                        onClick={() => void restore(version)}>{restoring === versionKey(version) ? "Restoring…" : `${deleted ? "Recover" : "Restore"} version ${version.version}`}</Button>}
                      {version.deleted && <p className="m-0 text-xs text-muted-foreground">This save records a deletion. Expand an earlier save to restore its content.</p>}
                      {/* Keep the last row in place under the pointer while others type. */}
                      {version.version === (byServer ? latest : baseline?.server?.version) && <p className="m-0 text-xs text-muted-foreground">
                        {byServer && (current?.server?.version ?? 0) > version.version ? "A newer version is available." : "Current saved version"}
                      </p>}
                      {!byServer && results.has(versionKey(version)) && <p role="status" className="m-0 text-xs">{results.get(versionKey(version))}</p>}
                    </div>}
                  </details>)}
                </div>
                {compact && combined}
              </div>}
            </details>
          })}
        </div>
        {problem && <p role="alert" className="mt-3">{problem}</p>}
        {page?.more && <Button variant="ghost" className="mt-3" disabled={loadingMore} onClick={() => void showEarlier()}>{loadingMore ? "Loading…" : "Show earlier"}</Button>}
      </div>
    </SheetContent>
  </Sheet>
}

export function DeletedHistoryView(props: Omit<FileHistoryViewProps, "path">) {
  const [selected, setSelected] = useState<DeletedFile | null>(null)
  const [files, setFiles] = useState<DeletedFile[]>([])
  const [cursor, setCursor] = useState<DeletedFile | undefined>()
  const [more, setMore] = useState(false)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const service = new SupabaseFileHistoryRemote(await loadClient())
        const page = await service.deleted(props.projectId, cursor)
        if (!live) return
        setFiles(previous => cursor ? [...previous, ...page.files] : page.files)
        setMore(page.more)
        setError(false)
      } catch { if (live) setError(true) }
      finally { if (live) setPending(false) }
    })()
    return () => { live = false }
  }, [props.projectId, cursor, attempt])
  if (selected) return <FileHistoryView key={selected.file_id} {...props} path={selected.path} deleted={selected} onBack={() => setSelected(null)} />
  return <Sheet open onOpenChange={open => { if (!open) props.onClose() }}>
    <SheetContent side={props.compact ? "bottom" : "right"} showCloseButton={false} className={cn("gap-0 overflow-hidden p-0", props.compact ? "rounded-t-panel data-[side=bottom]:h-[90svh]" : "data-[side=right]:w-[min(640px,100vw)] data-[side=right]:sm:max-w-none")}>
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4">
        <SheetTitle className="text-sm">Deleted files</SheetTitle>
        <SheetClose render={<Button variant="ghost" size="icon" className="ml-auto" aria-label="Close deleted files" />}><X aria-hidden="true" /></SheetClose>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        <SheetDescription className="mb-3">Choose a deleted file to view its saved versions.</SheetDescription>
        {files.map(file => <Button key={file.file_id} variant="ghost" className="mb-1 h-auto w-full justify-start whitespace-normal text-left"
          onClick={() => setSelected(file)}>
          <span className="break-all">{file.path}<span className="block text-xs font-normal text-muted-foreground">Deleted in version {file.version} · {formatHistoryTimestamp(file.created_at)}</span></span>
        </Button>)}
        {pending && <LoadingLine label="Loading deleted files" />}
        {error && <Banner tone="danger">Deleted files need a connection and project access. <Button variant="inline" size="inline" onClick={() => { setPending(true); setError(false); setAttempt(value => value + 1) }}>Try again</Button></Banner>}
        {!pending && !error && !files.length && <p>No deleted files.</p>}
        {more && !error && <Button variant="ghost" disabled={pending} onClick={() => { setPending(true); setCursor(files.at(-1)) }}>Show earlier deletions</Button>}
      </div>
    </SheetContent>
  </Sheet>
}
