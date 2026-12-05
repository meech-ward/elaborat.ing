import { createFileRoute } from "@tanstack/react-router"
import { SearchPage } from "@/features/projects/SearchPage"
export const Route = createFileRoute("/search")({ component: SearchPage })
