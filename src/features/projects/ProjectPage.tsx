import { Link, useNavigate } from "@tanstack/react-router"
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PanelPage } from "@/components/panel"
import { AgentChangesProvider, AgentFollow, ProjectAgentChanges, SupabaseAgentChangesRemote } from "@/features/agent-changes"
import { CommentsController, NEEDS_CONNECTION, ProjectComments, ProjectCommentsProvider, SupabaseCommentsRemote, type ProjectCommentsValue } from "@/features/comments"
import { accountName } from "@/features/auth/accountName"
import { LazyShareFileDialog } from "@/features/file-sharing/LazyShareFileDialog"
import { CustomCodeProvider, type CustomCodePolicy } from "@/features/custom-code"
import { retryAuth, useAuth } from "@/features/auth/useAuth"
import { Banner, BannerAction, type MenuEntry } from "@/features/design-system"
import { parseProjectLocation, projectHref, useProjectHref } from "@/features/navigation"
import { ProjectChanges } from "@/features/project-storage/changes"
import type { ConflictChoice } from "@/features/project-storage/sync"
import { stoppedSyncMessage } from "@/features/project-storage/syncDiagnostics"
import { canEdit } from "@/features/project-storage/model"
import { embedded, openOnSite } from "@/features/embed/mode"
import { projectWorkspace, workspacePersistenceKey } from "@/features/workbench/workspaceStore"
import { writeProjectView } from "@/features/workbench/projectViews"
import { loadWorkbench } from "@/features/workbench/load"
import { projectHits, type SearchPassage } from "@/features/workbench/contentSearch"
import { accountClient } from "@/lib/supabase/client"
import { fileStoreFor, libraryFor, openLocalProject, useLibraryState, type ProjectAccount } from "./account"
import { useProjectDownload } from "./useProjectDownload"
import { LazyDeletedProjectPage } from "./LazyDeletedProject"
import { LazyMembersDialog } from "./LazyMembersDialog"
import { projectMenuEntries } from "./projectMenu"
import { QuietPulls } from "./quietPulls"
import { readOnlyReason } from "./readOnly"
import { syncDot } from "./statusLabel"
import { useBackgroundRefresh } from "./useBackgroundRefresh"
import { useDepartureGuard } from "./useDepartureGuard"
import { MOBILE_FOREGROUND } from "../../../shared/mobileLifecycle"

// The editor loads in its own chunk (see features/workbench/load.ts).
const WorkspaceWorkbench = lazy(() => loadWorkbench().then((module) => ({ default: module.WorkspaceWorkbench })))

/** Wait this long after a save before syncing, so a burst of saves is sent together. */
const SYNC_DELAY_MS = 1_000
/** How soon a sync that the server could not finish is tried again: this much later each time, up to a minute. */
const SYNC_AGAIN_MS = 15_000

/**
 * One project at its URL: downloaded on first open, kept in sync, and edited
 * in the workbench. A file's URL opens it.
 */
export function ProjectPage({ account }: { account: ProjectAccount }) {
  const location = parseProjectLocation(useProjectHref())
  if (location.kind === "invalid") {
    return (
      <PanelPage>
        <p role="alert">
          {location.message}{" "}
          <Link to="/" className="text-(--accent-soft-text) underline underline-offset-4">
            Go to your projects
          </Link>
          .
        </p>
      </PanelPage>
    )
  }
  return <OpenProject key={`${account.userId}:${location.projectId}`} account={account} projectId={location.projectId} initialPath={location.path} />
}

function OpenProject({ account, projectId, initialPath }: { account: ProjectAccount; projectId: string; initialPath: string | null }) {
  const [requestedPath] = useState(initialPath)
  const library = libraryFor(account)
  const state = useLibraryState(library)
  const projectRequests = useMemo(() => ({ library, projectId, controller: new AbortController() }), [library, projectId])
  useEffect(() => () => projectRequests.controller.abort(), [projectRequests])
  const navigate = useNavigate()
  const [openingAttempt, setOpeningAttempt] = useState(0)
  const [opened, setOpened] = useState<"opening" | "open" | "missing">("opening")
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [waitingCopy, setWaitingCopy] = useState<{ notice: string; dismissed: boolean } | null>(null)
  const [sharing, setSharing] = useState(false)
  const [sharingFile, setSharingFile] = useState<{ fileId: string; path: string } | null>(null)
  const onError = useCallback((message: string) => setError(message), [])
  useBackgroundRefresh(library, onError)
  // Its owner deleted it: its page says so in its place (below), and leaving it keeps nothing.
  const deleted = state.deleted.find((candidate) => candidate.id === projectId)
  const { registerLeaveGuard, departureError } = useDepartureGuard(projectId, opened === "open" && !deleted)
  const download = useProjectDownload(library, onError, setNotice)
  const entry = state.entries.find((candidate) => candidate.id === projectId)
  const syncing = state.syncing.includes(projectId)
  const accessNotice = entry?.stopped === "access-lost" ? stoppedSyncMessage(entry.stopped) : null
  useEffect(() => {
    const report = () => window.dispatchEvent(new CustomEvent("elaborating:project-status:v1", { detail: {
      projectId, title: account.local ? "Local project" : entry?.title ?? "Project",
      loading: opened === "opening" && !error,
      error: deleted ? "This project has been deleted." : opened === "missing" ? "This project is unavailable." : error ?? accessNotice,
    } }));
    window.addEventListener("elaborating:project-status-probe:v1", report);
    report();
    return () => window.removeEventListener("elaborating:project-status-probe:v1", report);
  }, [projectId, account.local, entry?.title, opened, error, deleted, accessNotice]);

  const [syncRequests] = useState(() => new SyncRequests())

  const [quietPulls] = useState(() => new QuietPulls())
  /** The last sync could not finish and is tried again by itself, `times` in a row now. It is said until it worked. */
  const [again, setAgain] = useState<{ times: number; message: string } | null>(null)
  const syncNow = useCallback(async (retryStopped = false) => {
    quietPulls.pulling()
    const isCurrent = syncRequests.start()
    setError(null)
    try {
      const outcome = await library.syncProject(projectId, retryStopped, projectRequests.controller.signal)
      // The library keeps the recovered files even if this page has since closed.
      if (projectRequests.controller.signal.aborted) return
      if (outcome.status === "synced" && outcome.notice && !outcome.waiting) setNotice(outcome.notice)
      if (outcome.projectId !== projectId) {
        await navigate({ href: projectHref(outcome.projectId), replace: true, ignoreBlocker: true })
      } else if (isCurrent()) {
        // Stopped errors come from the refreshed project, so a late older
        // request cannot restore its refusal after a successful retry.
        const waits = outcome.status === "incomplete" && outcome.again === true
        setError(outcome.status === "incomplete" && !waits ? outcome.message : null)
        setAgain((last) => (waits ? { times: (last?.times ?? 0) + 1, message: outcome.message } : null))
        if (outcome.status === "synced") {
          const { notice, waiting } = outcome
          // A copy waiting for room is found again by every sync: say it once, until there is room.
          setWaitingCopy((current) => (notice && waiting ? (current?.notice === notice ? current : { notice, dismissed: false }) : null))
        }
      }
    } catch (cause) {
      if (isCurrent() && !projectRequests.controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [library, navigate, projectId, projectRequests, quietPulls, syncRequests])
  useEffect(() => {
    if (!again) return
    const timer = setTimeout(() => void syncNow(), Math.min(again.times * SYNC_AGAIN_MS, 60_000))
    return () => clearTimeout(timer)
  }, [again, syncNow])

  // Download on first open, then sync. A new local project's welcome note
  // first opens in its Rendered view, on a desktop too.
  const viewsKey = workspacePersistenceKey(library.partition, projectId)
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    void loadWorkbench()
    const opening = account.local
      ? openLocalProject(() => import("./welcomeNote")).then((welcome) => {
          if (welcome) writeProjectView(viewsKey, welcome, "rendered")
          return true
        })
      : library.open(projectId, requestedPath, controller.signal)
    opening
      .then((found) => {
        if (!active) return
        setOpened(found ? "open" : "missing")
        if (found && account.online) void syncNow()
      })
      .catch((cause: unknown) => active && setError(cause instanceof Error ? cause.message : String(cause)))
    return () => {
      active = false
      controller.abort()
    }
  }, [account.local, account.online, library, openingAttempt, projectId, requestedPath, syncNow, viewsKey])

  // The project's comments, in memory while it is open. Its own writes are
  // marked as seen, so they do not come back as a change to pull.
  const [seenRevisions] = useState(() => new SeenRevisions())
  const [reviewChanges] = useState(() => new Set<(files: Promise<void>) => void>())
  const [comments] = useState(() =>
    account.local
      ? null
      : {
          store: new ProjectComments(new SupabaseCommentsRemote(accountClient(account.userId)), projectId, seenRevisions.seen),
          controller: new CommentsController(),
        },
  )

  // The versions agents saved here: the count of those new to this person, and the view.
  const [agentChanges] = useState(() =>
    account.local ? null : new ProjectAgentChanges(new SupabaseAgentChangesRemote(accountClient(account.userId)), projectId),
  )
  useEffect(() => () => agentChanges?.dispose(), [agentChanges])
  // In a chat's panel the workbench follows the agent: the newest save one of
  // the person's agents makes to a note, drawing or diagram opens there.
  const [agentFollow] = useState(() => (embedded && agentChanges ? new AgentFollow(agentChanges.remote, projectId, account.userId) : null))
  useEffect(() => () => agentFollow?.dispose(), [agentFollow])

  // Hear about changes made elsewhere while the project is open: files sync,
  // the comments listed so far reload, and agent changes are counted again
  // (and in a chat's panel looked at, for a save to follow). Once this project's sync stops
  // because the server no longer lists it for this person (their access
  // ended, or its owner deleted it), the page leaves the channel at once
  // (docs/architecture.md, the decision on change signals).
  const listening = account.online && opened === "open" && !deleted && entry?.stopped !== "access-lost"
  useEffect(() => {
    if (!listening) return
    const reviewsChanged = (files = Promise.resolve()) => reviewChanges.forEach((listener) => listener(files))
    const refreshDiscussion = () => {
      reviewsChanged()
      comments?.store.refresh()
      void agentChanges?.refresh()
      void agentFollow?.refresh()
    }
    const catchUp = () => {
      void syncNow()
      refreshDiscussion()
    }
    const stopQuiet = quietPulls.start(syncNow)
    const changes = new ProjectChanges(
      accountClient(account.userId),
      projectId,
      0,
      (revision, only) => {
        // Who shows the note has what others type in it.
        if (only === "typing") return quietPulls.heard()
        if (only === "suggestions") return reviewsChanged()
        reviewsChanged(syncNow())
        comments?.store.changed(revision)
        agentChanges?.changed()
        agentFollow?.changed()
      },
      // Signals sent while the channel was away are not replayed, so each (re)join reloads the comments listed so far and counts again.
      (status) => {
        if (status !== "SUBSCRIBED") return
        refreshDiscussion()
      },
    )
    seenRevisions.listen(changes)
    window.addEventListener(MOBILE_FOREGROUND, catchUp)
    return () => {
      window.removeEventListener(MOBILE_FOREGROUND, catchUp)
      stopQuiet()
      seenRevisions.listen(null)
      void changes.close()
    }
  }, [account.userId, agentChanges, agentFollow, comments, listening, projectId, quietPulls, reviewChanges, seenRevisions, syncNow])

  // The person's own name, set in Settings, shows with their comments at once.
  const auth = useAuth()
  const ownName = auth.status === "ready" ? accountName(auth.user.user_metadata) : null
  const namedAs = useRef(ownName)
  useEffect(() => {
    if (namedAs.current === ownName) return
    namedAs.current = ownName
    comments?.store.refresh()
  }, [comments, ownName])

  // Saves sync shortly after they happen, a burst of them together.
  const [delayedSync] = useState(() => new Delayed(SYNC_DELAY_MS))
  useEffect(() => () => delayedSync.cancel(), [delayedSync])
  const commenter = entry?.role === "commenter" && !entry.archived
  const workspace = useMemo(
    () =>
      Object.assign(projectWorkspace(fileStoreFor(library, projectId), {
        afterSave: () => {
          if (account.online) delayedSync.run(() => void syncNow())
        },
        subscribeSync: (listener) => library.subscribeFiles(projectId, listener),
        catchUp: () => quietPulls.now(),
        beforeRead: (path, signal) => library.requestFile(projectId, path, signal ? AbortSignal.any([signal, projectRequests.controller.signal]) : projectRequests.controller.signal),
      }), account.local ? {} : { sharedReviews: { userId: account.userId, commenter, refresh: async () => { await syncNow() }, subscribe: (listener: (files: Promise<void>) => void) => {
        reviewChanges.add(listener)
        return () => reviewChanges.delete(listener)
      } } }),
    [account.local, account.online, account.userId, commenter, delayedSync, library, projectId, projectRequests, quietPulls, reviewChanges, syncNow],
  )

  // The files panel's search: the server's search in this project.
  const searchFiles = useCallback(
    async (query: string) => {
      const { data, error } = await accountClient(account.userId).functions.invoke<{ results: SearchPassage[] }>("search", {
        body: { query, matchCount: 30, projectId },
      })
      if (error) {
        if (error.name === "FunctionsFetchError") throw new Error("Search needs a connection.")
        // Over the searches a minute limit, the function answers 429 with a message that says when to try again.
        const limited = error.context instanceof Response && error.context.status === 429 ? await error.context.json().catch(() => null) : null
        throw new Error(typeof limited?.error === "string" ? limited.error : `Search failed: ${error.message}`)
      }
      return projectHits(data?.results ?? [], projectId)
    },
    [account.userId, projectId],
  )

  const unarchive = useCallback(async () => {
    setError(null)
    try {
      await library.unarchive(projectId)
    } catch (cause) {
      setError(`Not unarchived: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }, [library, projectId])

  const resolveConflict = useCallback(
    async (path: string, choice: ConflictChoice) => {
      const resolution = await library.sync.resolve(projectId, path, choice)
      // The choice is made; the sync that sends it reports for itself.
      if (account.online) void syncNow()
      return resolution
    },
    [account.online, library, projectId, syncNow],
  )

  // What this person may do with comments: viewers read them; commenters,
  // editors and the owner write them while online and the project is not archived.
  const role = entry?.role ?? null
  const archived = entry?.archived ?? false
  const commentsOffline = !account.online || state.offline
  const commentsViewer = role === "viewer"
  const commentsValue: ProjectCommentsValue | null =
    comments && role && !accessNotice
      ? {
          ...comments,
          userId: account.userId,
          owner: role === "owner",
          editor: canEdit(role),
          viewer: commentsViewer,
          canWrite: !commentsViewer && !archived && !commentsOffline,
          writeBlocked: commentsViewer
            ? null
            : archived
              ? "This project is archived, so its comments can't change."
              : commentsOffline
                ? NEEDS_CONNECTION
                : null,
          online: !commentsOffline,
        }
      : null

  // A project shared with the person (or one whose role is not known yet) asks
  // before a note runs custom components; their own never does. Memoized:
  // the notice fetches names again when the policy changes.
  const asksFirst = !account.local && role !== "owner"
  const customCode = useMemo<CustomCodePolicy | null>(
    () =>
      asksFirst
        ? {
            key: `${account.userId}:${projectId}`,
            editors: async (paths) => {
              const editors = await library.fileEditors(projectId, paths)
              return new Map([...editors].map(([path, editor]) => [path, editor.userId === account.userId ? "you" : editor.name]))
            },
          }
        : null,
    [account.userId, asksFirst, library, projectId],
  )

  if (deleted) return <LazyDeletedProjectPage library={library} project={deleted} onLeave={() => navigate({ to: "/" })} />
  if (opened === "missing") {
    return (
      <PanelPage>
        <h1 className="text-[21px] leading-tight font-semibold">Project not found</h1>
        <p>
          This project is not on this device, and {account.online ? "you do not have access to it on the server" : "you are offline"}.{" "}
          <Link to="/" className="text-(--accent-soft-text) underline underline-offset-4">
            Go to your projects
          </Link>
          .
        </p>
      </PanelPage>
    )
  }
  if (opened === "opening") {
    function retryOpening() {
      if (auth.status === "error") {
        retryAuth()
        return
      }
      setError(null)
      setOpeningAttempt(attempt => attempt + 1)
    }
    return (
      <PanelPage>
        {error ? (
          <Banner tone="danger" action={<BannerAction onClick={retryOpening}>Retry opening</BannerAction>}>
            {error}{" "}
            <Link to="/" className="text-(--accent-soft-text) underline underline-offset-4">Go to your projects</Link>
          </Banner>
        ) : (
          <p role="status" className="text-[13px] text-muted-foreground">Opening project...</p>
        )}
      </PanelPage>
    )
  }

  const readOnly = readOnlyReason(entry)
  // The project menu starts with the other projects, the way home and Download project; the workbench adds its other actions.
  // In a chat's panel, downloading and sharing are on the site, and the menu opens the project there.
  const go = (href: string) => void navigate({ href })
  const projectName = account.local ? "Local project" : (entry?.title ?? "Project")
  const projectMenu: MenuEntry[] = [
    ...(account.local ? [{ label: "Home", group: "home", onSelect: () => go("/") }] : projectMenuEntries(state.entries, projectId, go)),
    ...(embedded
      ? [{ label: "Open in elaborat.ing", group: "actions", onSelect: openOnSite }]
      : [{ label: "Download project", group: "actions", onSelect: () => void (async () => { await quietPulls.now(); await download.start(projectId, projectName) })() }]),
  ]
  const stoppedMessage = entry?.stopped && !entry.archived ? stoppedSyncMessage(entry.stopped, entry.stoppedDetail) : null
  const problem = departureError ?? error ?? again?.message ?? (syncing ? null : stoppedMessage)
  const notices = (
    <>
      {readOnly ? (
        <Banner
          tone={entry?.archived ? "warn" : "info"}
          action={entry?.archived && canEdit(entry.role) ? <BannerAction onClick={() => void unarchive()}>Unarchive</BannerAction> : undefined}
        >
          {readOnly}
        </Banner>
      ) : null}
      {entry?.preparation && (entry.preparation.initial || entry.preparation.error) ? (
        <Banner tone={entry.preparation.error ? "warn" : "info"} action={entry.preparation.error && account.online ? <BannerAction onClick={() => void syncNow(true)}>Retry preparation</BannerAction> : undefined}>
          {entry.preparation.error ?? (entry.preparation.metadata
            ? `Preparing the offline copy: ${entry.preparation.images} of ${entry.preparation.total} images ready. You can use the files that have loaded.`
            : "Loading the remaining files. You can use the files that have loaded.")}
        </Banner>
      ) : null}
      {problem ? <Banner tone="danger">{problem}</Banner> : null}
      {notice ? (
        <Banner tone="info" action={<BannerAction onClick={() => setNotice(null)}>Dismiss</BannerAction>}>
          {notice}
        </Banner>
      ) : null}
      {waitingCopy && !waitingCopy.dismissed ? (
        <Banner tone="info" action={<BannerAction onClick={() => setWaitingCopy({ ...waitingCopy, dismissed: true })}>Dismiss</BannerAction>}>
          {waitingCopy.notice}
        </Banner>
      ) : null}
    </>
  )

  // The sync state sits with the person in the account panel.
  const offline = !account.online || state.offline
  const sync = entry && !account.local ? { ...syncDot(entry, offline, syncing), accessNotice } : null

  return (
    <ProjectCommentsProvider value={commentsValue}>
      <AgentChangesProvider value={accessNotice ? null : agentChanges}>
      <CustomCodeProvider value={customCode}>
      <Suspense
        fallback={
          <PanelPage>
            <p role="status" className="text-[13px] text-muted-foreground">
              Loading the editor...
            </p>
          </PanelPage>
        }
      >
        <WorkspaceWorkbench
          client={workspace}
          projectId={projectId}
          projectName={projectName}
          projectServices={!account.local && entry && !accessNotice && !embedded ? { library, profile: account.userId, access: {
            owner: entry.role === "owner", online: !offline, prepared: !entry.preparation && entry.status !== "not-downloaded",
            count: entry.fileCount,
          } } : undefined}
          projectMenu={projectMenu}
          onShare={entry?.role === "owner" && account.online && !embedded ? () => setSharing(true) : undefined}
          onShareFile={entry?.role === "owner" && !offline && !account.local && !embedded ? file => {
            if (file.server) setSharingFile({ fileId: file.server.id, path: file.path })
          } : undefined}
          projectNotices={notices}
          sync={sync}
          onSyncNow={account.online && !account.local ? () => void syncNow(true) : undefined}
          syncNowDisabled={syncing}
          searchFiles={account.online && !account.local && !accessNotice ? searchFiles : null}
          onLeaveGuard={registerLeaveGuard}
          onResolveConflict={resolveConflict}
          readOnly={readOnly}
          filesLoading={entry?.preparation?.initial === true && !entry.preparation.metadata}
          local={account.local}
          accountEmail={account.email}
          follow={agentFollow}
        />
        {download.dialog}
        {sharing && entry ? (
          <LazyMembersDialog library={library} projectId={projectId} title={entry.title} owner={entry.role === "owner"} you={account.userId} onClose={() => setSharing(false)} />
        ) : null}
        {sharingFile && entry?.role === "owner" && !offline && !account.local && !embedded ? (
          <LazyShareFileDialog key={`${account.userId}:${sharingFile.fileId}`} projectId={projectId} fileId={sharingFile.fileId} path={sharingFile.path} userId={account.userId} workspace={workspace} onClose={() => setSharingFile(null)} />
        ) : null}
      </Suspense>
      </CustomCodeProvider>
      </AgentChangesProvider>
    </ProjectCommentsProvider>
  )
}

/** Only the newest sync request may replace a transient error. */
class SyncRequests {
  private current = 0
  start(): () => boolean {
    const request = ++this.current
    return () => request === this.current
  }
}

/** Passes revisions this device made itself (comment writes) to the change listener open now, so they are not pulled. */
class SeenRevisions {
  private changes: ProjectChanges | null = null
  listen(changes: ProjectChanges | null) {
    this.changes = changes
  }
  seen = (revision: number) => this.changes?.seen(revision)
}

/** Runs the latest scheduled work once, `ms` after the last request. */
class Delayed {
  private timer: ReturnType<typeof setTimeout> | undefined
  constructor(private readonly ms: number) {}
  run(work: () => void) {
    clearTimeout(this.timer)
    this.timer = setTimeout(work, this.ms)
  }
  cancel() {
    clearTimeout(this.timer)
  }
}
