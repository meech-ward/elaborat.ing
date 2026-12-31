/**
 * Settings' sections, in a chunk of their own that loads the first time
 * Settings opens (SettingsDialog.tsx): Appearance and Reading, Use your
 * ChatGPT plan (with VITE_CHATGPT_PLAN), and signed in, Account and Passkeys.
 */
import { useId } from "react"
import { Button } from "@/components/ui/button"
import { useAppearance } from "@/features/appearance"
import { ReadingControls, SettingRow } from "@/features/appearance/ReadingControls"
import { PlanSettings } from "@/features/assistant/PlanSettings"
import { ColorModeToggle, PaletteSelect } from "@/features/design-system"
import { AccountSection } from "./AccountSection"
import { PasskeysSection } from "./PasskeysSection"

export function SettingsSections({ onDeleted }: { onDeleted: () => void }) {
  return (
    <>
      <AppearanceSection />
      <ReadingSection />
      {import.meta.env.VITE_CHATGPT_PLAN && <PlanSettings />}
      <AccountSection onDeleted={onDeleted} />
      <PasskeysSection />
    </>
  )
}

/** The palette and Light, Dark or System: the library's appearance controls. */
function AppearanceSection() {
  const paletteId = useId()
  return (
    <section aria-labelledby="settings-appearance" className="grid gap-3">
      <h3 id="settings-appearance" className="text-sm font-semibold">
        Appearance
      </h3>
      <SettingRow label="Palette" htmlFor={paletteId}>
        <PaletteSelect id={paletteId} />
      </SettingRow>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span className="text-[13px]">Mode</span>
        <ColorModeToggle />
      </div>
    </section>
  )
}

/** How rendered notes read in this browser; files are unchanged. */
function ReadingSection() {
  const { reading, setReading, resetReading } = useAppearance()
  return (
    <section aria-labelledby="settings-reading" className="grid gap-3">
      <h3 id="settings-reading" className="text-sm font-semibold">
        Reading
      </h3>
      <ReadingControls value={reading} onChange={(change) => setReading({ ...reading, ...change })} />
      <p className="text-xs text-muted-foreground">
        Full-height drawings show whole, however tall. Wide content can extend beyond the text column, never beyond the window. A new file link opens with these settings.
      </p>
      <div>
        <Button variant="outline" size="sm" onClick={resetReading}>
          Reset reading defaults
        </Button>
      </div>
    </section>
  )
}
