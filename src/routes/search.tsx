import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod/mini"
import { SearchPage } from "@/features/projects/SearchPage"
export const Route = createFileRoute("/search")({
  validateSearch: z.object({ q: z.catch(z.optional(z.string().check(z.maxLength(200))), undefined) }),
  component: SearchPage,
})
