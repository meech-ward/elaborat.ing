import { Bot, UsersRound } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { initialFor, relativeTime } from "@/features/design-system"
import { typedIn } from "@/lib/typedIn"
import { cn } from "@/lib/utils"
import type { LiveBinding, LivePerson } from "../binding"
import { personLabel } from "../people"
import type { LiveOpen } from "./header"
import { doing, peopleWords, tellNews, type Told } from "./words"

/** A round mark for a person, a squarer one with a robot for an agent. */
function Mark({ person, className }: { person: LivePerson; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center text-[11px] font-semibold",
        person.agent === null ? "rounded-full bg-accent-soft text-accent-soft-text" : "rounded-row bg-seg text-foreground",
        person.writing && "live-writing",
        className,
      )}
    >
      {person.agent === null ? initialFor(person.name) : <Bot className="size-3.5!" />}
    </span>
  )
}

/** Who else is in the note. Nothing while there is nobody, or while that cannot be told. */
export function PeopleButton({ binding, round = false, tight = false, open, setOpen }: { binding: LiveBinding; round?: boolean; /** Save is beside it. */ tight?: boolean; open: LiveOpen; setOpen: (open: LiveOpen) => void }) {
  const from = useRef<HTMLElement | null>(null)
  const known = useSyncExternalStore(binding.people.subscribe, binding.people.snapshot),
    people = known ?? []
  // Whoever writes is among the marks. Otherwise their order never changes.
  const marked = people.length > 3 ? [...people.filter(({ writing }) => writing), ...people.filter(({ writing }) => !writing)].slice(0, 3) : people
  return (
    <>
      <News people={known} />
      {people.length > 0 && (
        <Popover open={open === "people"} onOpenChange={(next) => setOpen(next ? "people" : null)}>
          <PopoverTrigger
            onPointerDownCapture={(event) => {
              if (open !== "people") from.current = event.pointerType === "touch" ? null : typedIn()
            }}
            onKeyDownCapture={() => { from.current = null }}
            render={
              round ? (
                <Button
                  variant="outline"
                  size="icon-lg"
                  aria-label={peopleWords(people)}
                  className={cn("relative rounded-full border-panel-border bg-panel text-foreground shadow-[0_6px_18px_var(--shadow)]", tight ? "max-[430px]:hidden" : "max-[359px]:hidden")}
                />
              ) : (
                <Button variant="ghost" size="sm" aria-label={peopleWords(people)} className={cn("gap-2 px-2 text-foreground", tight ? "@max-[680px]/header:hidden" : "@max-[540px]/header:hidden")} />
              )
            }
          >
            {round ? (
              <>
                <Mark person={marked[0]} />
                {people.length > 1 && <Count>{people.length}</Count>}
              </>
            ) : (
              <>
                <span className="hidden items-center gap-2 @[760px]/header:flex">
                  {marked.map((person) => (
                    <Mark key={person.key} person={person} />
                  ))}
                </span>
                <span className="flex items-center gap-1.5 @[760px]/header:hidden">
                  {marked[0].writing ? <Mark person={marked[0]} /> : <UsersRound aria-hidden="true" />}
                </span>
                <span aria-hidden="true" className="font-mono text-xs text-muted-foreground tabular-nums">{people.length}</span>
              </>
            )}
          </PopoverTrigger>
          <PopoverContent align="end" className="gap-1" finalFocus={() => from.current?.isConnected ? from.current : true}>
            <PopoverTitle className="px-1">Also in this note</PopoverTitle>
            <PeopleList people={people} />
          </PopoverContent>
        </Popover>
      )}
    </>
  )
}
export const Count = ({ children }: { children: number }) => (
  <span
    aria-hidden="true"
    className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-pill bg-primary px-1 font-mono text-[11px] font-semibold text-primary-foreground ring-2 ring-panel"
  >
    {children}
  </span>
)

/** The time as it passes, for "2 minutes ago". */
export function useNow(every = 20_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), every)
    return () => clearInterval(timer)
  }, [every])
  return now
}

function PeopleList({ people }: { people: readonly LivePerson[] }) {
  const now = useNow()
  return (
    <ul className="flex max-h-[50vh] flex-col overflow-y-auto">
      {people.map((person) => (
        <li key={person.key} className="flex min-h-10 items-center gap-2.5 px-1.5 py-1">
          <Mark person={person} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{personLabel(person)}</span>
            <span className="block text-xs text-muted-foreground">{doing(person, (time) => relativeTime(new Date(time), now))}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** So often at most a screen reader hears who came, left or began to write. */
const NEWS_EVERY = 10_000
function News({ people }: { people: readonly LivePerson[] | null }) {
  const [news, setNews] = useState("")
  const told = useRef<Told>({ people: [], at: 0 })
  useEffect(() => {
    const tell = () => {
      const next = tellNews(told.current, people, Date.now())
      told.current = next.told
      // Empty when there is nothing to say, or the same words would not be heard a second time.
      setNews(next.news)
    }
    const timer = setTimeout(tell, Math.max(300, told.current.at + NEWS_EVERY - Date.now()))
    return () => clearTimeout(timer)
  }, [people])
  return (
    <span role="status" data-live-news="" className="sr-only">
      {news}
    </span>
  )
}
