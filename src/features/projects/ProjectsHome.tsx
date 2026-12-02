import { lazy, Suspense } from "react"
import { Welcome } from "./Welcome"
import { useProjectAccount } from "./account"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { categorySelection } from "./categorySelection"
import { useMobileLibrary } from "./useMobileLibrary"
import { projectHref } from "../navigation"
import { LOCAL_PROJECT_ID } from "../project-storage/localProject"

const ProjectList = lazy(() => import("./ProjectList").then(module => ({ default: module.ProjectList })))

/**
 * The home page's body: the account's projects, or, signed out, what the
 * app is and the ways in. Nothing while the session is checked (the top bar
 * says so).
 */
export function ProjectsHome() {
  const result = useProjectAccount()
  const search = useSearch({ strict: false })
  const navigate = useNavigate()
  useMobileLibrary(result.kind === "signed-out" ? {
    kind: "guest",
    open: action => navigate({ href: action === "local" ? projectHref(LOCAL_PROJECT_ID) : "/" + action }),
  } : null, result.kind === "signed-out" && !search.category ? "guest" : null)
  if (result.kind === "account") return (
    <Suspense fallback={<p role="status" className="p-4 text-muted-foreground">Loading projects…</p>}>
      <ProjectList key={result.account.userId} account={result.account} categorySelection={categorySelection(search.category)} />
    </Suspense>
  )
  if (result.kind === "loading") return null
  return <Welcome configured={result.kind !== "unconfigured"} />
}
