import * as z from "zod/mini"
import { PALETTE_IDS } from "./palettes"
import { readingPreferencesSchema, type ReadingPreferences } from "./reading"
import { themes, type AppearanceSetting } from "./tokens"

const preferences = z.object({
  theme: z.enum(PALETTE_IDS),
  mode: z.enum(["system", "light", "dark"]),
  reading: readingPreferencesSchema,
})

/** The shared provider remains responsible for persistence and resolved colors. */
export function installPreferences(
  host: EventTarget,
  setting: AppearanceSetting,
  reading: ReadingPreferences,
  apply: (next: AppearanceSetting, reading: ReadingPreferences) => void,
) {
  const eventName = "elaborating:display-command:v1"
  const publish = () => host.dispatchEvent(new CustomEvent("elaborating:display-state:v1", {
    detail: { ...setting, reading, themes },
  }))
  const handle = (event: Event) => {
    if (!(event instanceof CustomEvent)) return
    const parsed = preferences.safeParse(event.detail)
    if (!parsed.success) return
    const { theme, mode, reading } = parsed.data
    apply({ theme, mode }, reading)
    event.preventDefault()
  }
  host.addEventListener(eventName, handle)
  publish()
  return () => host.removeEventListener(eventName, handle)
}
