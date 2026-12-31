/**
 * Who else is in a note, for the button that shows them. The server says who
 * has it open; what arrives in the note says who wrote and when. An agent is
 * here for a while after each save it makes.
 */
import type { LivePerson } from "./binding"

export type Peer = { actor_id: string; name: string; via_agent: boolean; agent_name: string | null; editing: boolean }
export type Who = Pick<Peer, "actor_id" | "name" | "via_agent" | "agent_name">

/** The server counts someone as writing this long after a key. Then it is asked again. */
const WRITING = 8_000
/** The answer to that has this long to come before the ring goes. */
const GRACE = 2_000
/** An agent that saved is listed this long, also when its lease on the note has ended. */
const AGENT_STAYS = 5 * 60_000

export const personKey = ({ actor_id, via_agent, agent_name }: Pick<Who, "actor_id" | "via_agent" | "agent_name">) =>
  via_agent ? `${actor_id}:${agent_name ?? ""}` : actor_id

/** "Ana", or "Claude, for Ana". */
export const personLabel = ({ name, agent, own }: Pick<LivePerson, "name" | "agent" | "own">) =>
  agent === null ? name : `${agent || "An agent"}, for ${own ? "you" : name}`

type Clock = { now(): number; after(ms: number, work: () => void): () => void }
const browserClock: Clock = {
  now: () => Date.now(),
  after(ms, work) {
    const timer = setTimeout(work, ms)
    return () => clearTimeout(timer)
  },
}
type Known = { who: Who; here: boolean; until: number; wroteAt: number | null }

export class People {
  private readonly known = new Map<string, Known>()
  private value: readonly LivePerson[] | null = []
  private readonly listeners = new Set<() => void>()
  private timer: (() => void) | null = null
  private asked = false
  private unknown = false

  constructor(
    /** The person who is looking. They are not in the list; their agents are. */
    private readonly me: string,
    /** Asks the server again who is here. */
    private readonly ask: () => void,
    private readonly clock: Clock = browserClock,
  ) {}

  snapshot = () => this.value
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  dispose() {
    this.timer?.()
    this.listeners.clear()
  }

  /** The server's newest list, or null when it cannot be read: then nothing is shown. */
  read(peers: readonly Peer[] | null) {
    this.asked = false
    this.unknown = peers === null
    if (peers) {
      const now = this.clock.now()
      for (const one of this.known.values()) one.here = false
      for (const peer of peers) {
        const one = this.of(peer)
        one.here = true
        one.until = 0
      }
      // One person in two tabs can write in either.
      for (const peer of peers) if (peer.editing) this.of(peer).until = now + WRITING
    }
    this.look()
  }
  /** Something they wrote arrived. `at` is when, by the server's clock. */
  wrote(who: Who, at: number) {
    const now = this.clock.now(),
      one = this.of(who),
      when = Math.min(at, now)
    one.wroteAt = Math.max(one.wroteAt ?? 0, when)
    if (now - when < WRITING) one.until = Math.max(one.until, when + WRITING)
    this.look()
  }
  private of(who: Who): Known {
    const key = personKey(who)
    let one = this.known.get(key)
    if (!one) this.known.set(key, (one = { who, here: false, until: 0, wroteAt: null }))
    one.who = who
    return one
  }

  private look() {
    this.timer?.()
    this.timer = null
    const now = this.clock.now()
    let next = Infinity
    const people: LivePerson[] = []
    for (const [key, one] of this.known) {
      const { who, here, until, wroteAt } = one
      if (key === this.me) continue
      const stays = who.via_agent && wroteAt !== null && now - wroteAt < AGENT_STAYS
      if (!here && !stays) continue
      if (stays && !here) next = Math.min(next, wroteAt! + AGENT_STAYS)
      let writing = until > now
      if (writing) next = Math.min(next, until)
      else if (here && until > 0 && until + GRACE > now && this.wasWriting(key)) {
        // Whoever goes on writing says nothing new, so ask, and keep the ring until the answer.
        writing = true
        next = Math.min(next, until + GRACE)
        if (!this.asked) {
          this.asked = true
          this.ask()
        }
      }
      people.push({ key, name: who.name, agent: who.via_agent ? (who.agent_name ?? "") : null, own: who.actor_id === this.me, writing, wroteAt })
    }
    if (next < Infinity) this.timer = this.clock.after(Math.max(50, next - now + 10), () => this.look())
    this.show(this.unknown ? null : people)
  }
  private wasWriting = (key: string) => this.value?.find((person) => person.key === key)?.writing ?? false
  private show(next: readonly LivePerson[] | null) {
    const same =
      next === null || this.value === null
        ? next === this.value
        : next.length === this.value.length &&
          next.every((person, index) => {
            const before = this.value![index]
            return (Object.keys(person) as (keyof LivePerson)[]).every((part) => person[part] === before[part])
          })
    if (same) return
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
}
