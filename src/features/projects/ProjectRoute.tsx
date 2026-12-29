import { Link } from "@tanstack/react-router"
import { PanelPage } from "@/components/panel"
import { SignInProblem } from "@/features/auth"
import { parseProjectLocation, useProjectHref } from "@/features/navigation"
import { LOCAL_PROJECT_ID } from "@/features/project-storage/localProject"
import { LOCAL_ACCOUNT, useProjectAccount, type ProjectAccount } from "./account"

// Apart from the home page's module, so the project page does not load the
// home page's list and welcome with it.

/** Shows the project page for the account (the local project without one), or the reason it cannot. */
export function ProjectRoute({ children }: { children: (account: ProjectAccount) => React.ReactNode }) {
  const result = useProjectAccount()
  const href = useProjectHref()
  if (result.kind === "account") return <>{children(result.account)}</>
  const location = parseProjectLocation(href)
  if (result.kind === "signed-out" && location.kind === "project" && location.projectId === LOCAL_PROJECT_ID) return <>{children(LOCAL_ACCOUNT)}</>
  if (result.kind === "loading") {
    return (
      <PanelPage>
        <p role="status" className="text-muted-foreground">
          Checking your session...
        </p>
      </PanelPage>
    )
  }
  if (result.kind === "unconfigured") {
    return (
      <PanelPage>
        <p role="alert">This copy of elaborat.ing is not connected to a Supabase project yet.</p>
      </PanelPage>
    )
  }
  if (result.problem) {
    return (
      <PanelPage>
        <SignInProblem message={result.problem} />
      </PanelPage>
    )
  }
  const next = href
  return (
    <PanelPage>
      <p>
        <Link to="/sign-in" search={{ next }} className="text-(--accent-soft-text) underline underline-offset-4">
          Sign in
        </Link>{" "}
        to open this project.
      </p>
    </PanelPage>
  )
}
