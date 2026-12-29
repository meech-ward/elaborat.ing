import { expect, test } from "bun:test"
import { People, personLabel, type Peer } from "./people"

function clock() {
  let now = 1_000_000
  let timers: { at: number; work: () => void }[] = []
  return {
    now: () => now,
    after(ms: number, work: () => void) {
      const timer = { at: now + ms, work }
      timers.push(timer)
      return () => {
        timers = timers.filter((other) => other !== timer)
      }
    },
    pass(ms: number) {
      const end = now + ms
      for (;;) {
        const next = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        timers = timers.filter((other) => other !== next)
        now = next.at
        next.work()
      }
      now = end
    },
  }
}
const peer = (actor_id: string, editing = false, agent?: string): Peer => ({ actor_id, name: actor_id.toUpperCase(), via_agent: agent !== undefined, agent_name: agent ?? null, editing })
const world = () => {
  const time = clock()
  let asked = 0
  const people = new People("me", () => asked++, time)
  return { time, people, asked: () => asked, seen: () => people.snapshot()?.map((person) => `${personLabel(person)}${person.writing ? " writes" : ""}`) ?? null }
}

test("you are not in the list, your agent is, and two tabs of one person are one", () => {
  const { people, seen } = world()
  people.read([peer("me"), peer("me"), peer("ana"), peer("ana", true), peer("me", true, "Claude"), peer("ben", false, "Codex")])
  expect(seen()).toEqual(["ANA writes", "Claude, for you writes", "Codex, for BEN"])
  people.read([peer("me")])
  expect(seen()).toEqual([])
})

test("someone who goes on writing is asked about, and never stops in between", () => {
  const { people, time, asked, seen } = world()
  let changes = 0
  people.subscribe(() => changes++)
  people.read([peer("ana", true)])
  for (let round = 1; round <= 5; round++) {
    time.pass(8_200)
    expect(asked()).toBe(round)
    people.read([peer("ana", true)])
  }
  expect(changes).toBe(1)
  time.pass(8_200)
  people.read([peer("ana")])
  expect(seen()).toEqual(["ANA"])
  expect(changes).toBe(2)
  time.pass(60_000)
  expect(asked()).toBe(6)
})

test("without an answer the ring goes by itself", () => {
  const { people, time, seen } = world()
  people.read([peer("ana", true)])
  time.pass(9_000)
  expect(seen()).toEqual(["ANA writes"])
  time.pass(2_000)
  expect(seen()).toEqual(["ANA"])
})

test("what arrives says who wrote and when, and an agent stays for a while after it", () => {
  const { people, time, seen } = world()
  people.read([peer("ana")])
  people.wrote(peer("ana"), time.now() - 120_000)
  people.wrote(peer("ana", false, "Claude"), time.now())
  expect(seen()).toEqual(["ANA", "Claude, for ANA writes"])
  expect(people.snapshot()![0].wroteAt).toBe(time.now() - 120_000)
  people.read([peer("ana")])
  time.pass(4 * 60_000)
  expect(seen()).toEqual(["ANA", "Claude, for ANA"])
  time.pass(2 * 60_000)
  expect(seen()).toEqual(["ANA"])
  // A person who left is gone at once.
  people.read([])
  expect(seen()).toEqual([])
})

test("a list that cannot be read shows nobody, and comes back", () => {
  const { people, seen } = world()
  people.read([peer("ana")])
  people.read(null)
  expect(seen()).toBeNull()
  people.read([peer("ana")])
  expect(seen()).toEqual(["ANA"])
})
