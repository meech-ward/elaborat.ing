import { Link } from "@tanstack/react-router"
import type { ComponentProps } from "react"
import { PanelPage } from "@/components/panel"
import { Button } from "@/components/ui/button"
import { Banner, BannerAction } from "@/features/design-system"
import { importAgain, moduleLoader, useModule } from "@/lib/moduleLoader"
import type { DeletedProjectBanner, DeletedProjectPage } from "./DeletedProject"

// What stands in for a project its owner deleted loads when there is one, off
// the first paint of the home and project pages. Try again must not load the
// page again: a project that left this device is only known until then.
const deletedProject = moduleLoader(importAgain(() => import("./DeletedProject")))

export function LazyDeletedProjectBanner(props: ComponentProps<typeof DeletedProjectBanner>) {
  const { module, error, retry } = useModule(deletedProject, true)
  if (module) return <module.DeletedProjectBanner {...props} />
  return error ? (
    <Banner tone="warn" action={<BannerAction onClick={retry}>Try again</BannerAction>}>
      {props.project.title} was deleted by its owner. What is left of it on this device could not load.
    </Banner>
  ) : null
}

export function LazyDeletedProjectPage(props: ComponentProps<typeof DeletedProjectPage>) {
  const { module, error, retry } = useModule(deletedProject, true)
  if (module) return <module.DeletedProjectPage {...props} />
  return (
    <PanelPage>
      <h1 className="text-[21px] leading-tight font-semibold [overflow-wrap:anywhere]">{props.project.title}</h1>
      <p role="status">This project was deleted by its owner.{error ? " What is left of it on this device could not load." : null}</p>
      {error ? (
        <>
          <Button onClick={retry}>Try again</Button>
          <p>
            <Link to="/" className="text-(--accent-soft-text) underline underline-offset-4">
              Back to your projects
            </Link>
          </p>
        </>
      ) : null}
    </PanelPage>
  )
}
