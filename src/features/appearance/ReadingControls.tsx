import { useId, type ReactNode } from "react"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { readingPreferencesSchema, type ReadingChoices, type ReadingPreferences } from "./reading"

const WIDTHS = [
  { value: "standard", label: "Standard (680px)" },
  { value: "wide", label: "Wide (1040px)" },
  { value: "full", label: "Full width" },
]
const TEXT_SIZES = [
  { value: "default", label: "Default" },
  { value: "large", label: "Large" },
  { value: "larger", label: "Larger" },
]
const SWITCHES = [
  { name: "fullHeightDrawings", label: "Full-height drawings and diagrams" },
  { name: "wideMedia", label: "Wide drawings and diagrams" },
  { name: "wideTables", label: "Wide tables" },
  { name: "wideCode", label: "Wide code blocks" },
] as const

/** A setting: its label at the start, its control at the end (stacked on a narrow screen). */
export function SettingRow({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <Label htmlFor={htmlFor} className="text-[13px] font-normal text-foreground">
        {label}
      </Label>
      {children}
    </div>
  )
}

/**
 * How notes read: the same controls in Settings, in Share file and on a
 * shared file's page. `onChange` gets only the setting that changed.
 * `drawing` leaves what a drawing's or diagram's own page can use.
 */
export function ReadingControls({ value, onChange, drawing = false }: {
  value: ReadingPreferences
  onChange: (change: ReadingChoices) => void
  drawing?: boolean
}) {
  const id = useId()
  const { width, textSize } = readingPreferencesSchema.shape
  return (
    <>
      {drawing ? null : (
        <>
          <Choice id={`${id}-width`} label="Document width" items={WIDTHS} value={value.width} onChange={(next) => onChange({ width: width.parse(next) })} />
          <Choice id={`${id}-size`} label="Text size" items={TEXT_SIZES} value={value.textSize} onChange={(next) => onChange({ textSize: textSize.parse(next) })} />
        </>
      )}
      {SWITCHES.filter(({ name }) => !drawing || name === "fullHeightDrawings").map(({ name, label }) => (
        // A long label wraps beside its switch, on the narrowest phone too.
        <div key={name} className="flex items-center justify-between gap-4">
          <Label htmlFor={`${id}-${name}`} className="min-w-0 text-[13px] font-normal text-foreground">{label}</Label>
          <Switch id={`${id}-${name}`} checked={value[name] ?? false} onCheckedChange={(checked) => onChange({ [name]: checked })} />
        </div>
      ))}
    </>
  )
}

function Choice({ id, label, items, value, onChange }: {
  id: string
  label: string
  items: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
}) {
  return (
    <SettingRow label={label} htmlFor={id}>
      <Select items={items} value={value} onValueChange={(next) => { if (next) onChange(next) }}>
        <SelectTrigger id={id} className="min-w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  )
}
