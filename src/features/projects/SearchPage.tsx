import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react"
import { Link, useElementScrollRestoration, useNavigate, useSearch } from "@tanstack/react-router"
import { ArrowUpRight, FileText, Folder, Search } from "lucide-react"
import { AccountHeader } from "@/features/auth"
import { Banner, SearchField } from "@/features/design-system"
import { projectHref } from "@/features/navigation"
import { snippet } from "@/features/workbench/contentSearch"
import { fileStoreFor, libraryFor, LOCAL_ACCOUNT, useLibraryState, useProjectAccount, type ProjectAccount } from "./account"
import { useBackgroundRefresh } from "./useBackgroundRefresh"
import { searchAllProjects, uniqueSearchHits, type ProjectSearchHit } from "./search"

export function SearchPage() {
  const account = useProjectAccount()
  return <div className="global-search-page min-h-svh bg-background">
    <div className="global-search-web-navigation"><AccountHeader /></div>
    <main className="mx-auto w-full max-w-3xl px-4 pt-4 pb-12 sm:px-6">
      <Link to="/" className="global-search-web-navigation inline-flex min-h-11 items-center text-sm text-muted-foreground">‹ Home</Link>
      <h1 className="global-search-web-navigation mb-5 text-3xl font-semibold tracking-tight">Search</h1>
      {account.kind === "loading" ? <p role="status">Loading your projects…</p> :
        <SearchResults key={account.kind === "account" ? account.account.userId : "local"} account={account.kind === "account" ? account.account : LOCAL_ACCOUNT} />}
    </main>
  </div>
}
function SearchResults({ account }: { account: ProjectAccount }) {
  const library = libraryFor(account)
  const state = useLibraryState(library)
  const { q: routeQuery = "" } = useSearch({ from: "/search" })
  const [input, setInput] = useState<{ query: string; request: number } | null>(null)
  const inputRequest = useRef(0)
  const query = input?.query ?? routeQuery
  const scrollEntry = useElementScrollRestoration({ getElement: () => window })
  const [returnTo] = useState(() => ({ query, scrollEntry }))
  const restored = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<{ query: string; hits: ProjectSearchHit[]; warning: string | null; complete: boolean } | null>(null)
  const onError = useCallback((message: string) => setError(message), [])
  useBackgroundRefresh(library, onError)
  const navigate = useNavigate()
  // WebKit limits history writes. Keep typing synchronous and replace the
  // route after a pause, or immediately before following a result.
  const pending = useRef<{ timer: number; commit: () => Promise<void> } | null>(null)
  useEffect(() => () => {
    if (pending.current) window.clearTimeout(pending.current.timer)
    pending.current = null
  }, [])
  const setQuery = (q: string) => {
    if (pending.current) window.clearTimeout(pending.current.timer)
    const request = ++inputRequest.current
    setInput({ query: q, request })
    let saving: Promise<void> | undefined
    const commit = () => saving ??= navigate({ to: "/search", search: { q: q || undefined }, replace: true, resetScroll: false }).then(() => {
      setInput(current => current?.request === request ? null : current)
    }, () => {
      if (request === inputRequest.current) setError("The search address could not update. Try again.")
    }).finally(() => {
      if (pending.current?.commit === commit) pending.current = null
    })
    pending.current = { timer: window.setTimeout(commit, 350), commit }
  }
  const openResult = async (href: string, document: boolean) => {
    const change = pending.current
    if (change) {
      window.clearTimeout(change.timer)
      await change.commit()
      if (pending.current || location.pathname !== "/search") return
    }
    await navigate({ href, state: document ? { fileOpener: "search" } : {} })
  }
  const flushBeforeLink = (event: MouseEvent<HTMLAnchorElement>, document: boolean) => {
    if (!pending.current || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    void openResult(event.currentTarget.pathname, document)
  }
  const trimmed = query.trim()
  const projects = state.entries.filter(entry => !entry.archived && entry.title.toLocaleLowerCase().includes(trimmed.toLocaleLowerCase()))
  useEffect(() => {
    if (!trimmed) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      let cached: ProjectSearchHit[] = [], remoteHits: ProjectSearchHit[] = []
      const publish = (complete = false, warning: string | null = null) => {
        if (!abort.signal.aborted) setResult({ query: trimmed, hits: uniqueSearchHits([...cached, ...remoteHits]), warning, complete })
      }
      const local = async () => {
        const hits: ProjectSearchHit[] = []
        for (const project of state.entries) {
          if (abort.signal.aborted) return []
          if (project.status === "not-downloaded") continue
          try {
            const entries = await fileStoreFor(library, project.id).listEntries()
            hits.push(...entries.files.filter(file => file.path.toLocaleLowerCase().includes(trimmed.toLocaleLowerCase()))
              .map(file => ({ projectId: project.id, path: file.path, text: "" })))
          } catch { /* Projects not cached locally remain searchable on the server. */ }
        }
        return hits
      }
      const remote = account.online && !account.local && navigator.onLine ? searchAllProjects(trimmed, abort.signal, hits => { remoteHits = hits; publish() }).catch(error => {
        if (abort.signal.aborted) throw error
        return { hits: [], warning: "Online search could not finish. Results saved on this device are still shown." }
      })
        : Promise.resolve({ hits: [], warning: "Searching project titles and file names saved on this device. Connect to search document contents." })
      void Promise.all([local().then(hits => { cached = hits; publish() }), remote]).then(([, found]) => {
        remoteHits = found.hits; publish(true, found.warning)
      }).catch(() => publish(true, "Search could not finish. Try again."))
    }, 300)
    return () => { clearTimeout(timer); abort.abort() }
  }, [account.local, account.online, library, state.entries, trimmed])
  const answered = result?.query === trimmed ? result : null
  const hits = answered?.hits ?? []
  useLayoutEffect(() => {
    // Results arrive after the route itself. Restore again once they can
    // support the original offset, without reopening the search keyboard.
    if (restored.current || !answered?.complete) return
    restored.current = true
    if (returnTo.query === query && returnTo.scrollEntry) {
      window.scrollTo({ top: returnTo.scrollEntry.scrollY, left: returnTo.scrollEntry.scrollX, behavior: "instant" })
    }
  }, [answered?.complete, query, returnTo])
  return <>
    <div role="search"><SearchField size="touch" autoFocus={!query} aria-label="Search projects and documents" placeholder="Projects, file names, or words in a document"
      value={query} onChange={event => setQuery(event.target.value)} onClear={() => setQuery("")} maxLength={200}
      onKeyDown={event => {
        if (event.key === "Escape") setQuery("")
        if (event.key === "Enter") {
          const target = projects[0] ? projectHref(projects[0].id) : hits[0] ? projectHref(hits[0].projectId, hits[0].path) : null
          if (target) { event.preventDefault(); void openResult(target, !projects[0]) }
        }
      }} /></div>
    {error && <Banner tone="warn" className="mt-4">{error}</Banner>}
    {!trimmed && <p className="my-5 flex items-center gap-2 text-sm text-muted-foreground"><Search size={16} />Find a project or jump straight to a document.</p>}
    {projects.length > 0 && <section className="mt-6" aria-label="Matching projects">
      <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Projects</h2>
      {projects.slice(0, trimmed ? 50 : 12).map(project => <Link key={project.id} to={projectHref(project.id)} onClick={event => flushBeforeLink(event, false)} className="flex min-h-14 items-center gap-3 rounded-lg px-3 py-3 hover:bg-muted focus-visible:outline-2">
        <Folder className="size-5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 break-words">{project.title}</span><ArrowUpRight className="size-4 shrink-0" />
      </Link>)}
    </section>}
    {trimmed && <section className="mt-6" aria-label="Matching documents">
      <h2 className="mb-2 text-sm font-semibold text-muted-foreground">Documents</h2>
      {!answered?.complete && <p role="status" className="p-3 text-sm text-muted-foreground">Searching…</p>}
      {answered?.warning && <p role="status" className="mb-3 text-sm text-muted-foreground">{answered.warning}</p>}
      {answered?.complete && hits.length === 0 && <p role="status" className="p-3 text-muted-foreground">No matching documents.</p>}
      {hits.map(hit => { const excerpt = snippet(hit.text, trimmed); return <Link key={JSON.stringify([hit.projectId,hit.path])} to={projectHref(hit.projectId, hit.path)} state={{ fileOpener: "search" }} onClick={event => flushBeforeLink(event, true)} className="flex gap-3 rounded-lg px-3 py-4 hover:bg-muted focus-visible:outline-2">
        <FileText className="mt-0.5 size-5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1">
          <span className="block break-words font-medium">{hit.path}</span>
          <span className="block text-sm text-muted-foreground">{state.entries.find(project => project.id === hit.projectId)?.title ?? "Shared project"}</span>
          {hit.text && <span className="mt-1 block text-sm text-muted-foreground">{excerpt.before}<strong className="text-foreground">{excerpt.match}</strong>{excerpt.after}</span>}
        </span><ArrowUpRight className="mt-1 size-4 shrink-0" />
      </Link>})}
    </section>}
  </>
}
