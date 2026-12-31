import { expect, test } from "bun:test"
import { decideLive } from "./decisions"
import { LiveRemoteError } from "./session"

type Body = Record<string, unknown>
function service(...answers: (LiveRemoteError | object)[]) {
  const asked: Body[] = []
  return {
    asked,
    decide: async (body: Body) => {
      asked.push(body)
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      return answer
    },
  }
}
const now = async () => {}

test("a restore that got no answer is sent again with its id", async () => {
  const live = service(new LiveRemoteError("network"), new LiveRemoteError("busy"), { status: "applied", sequence: 12, version: 41 })
  expect(await decideLive(live, "restore", 30, now)).toEqual({ status: "applied", sequence: 12, version: 41 })
  expect(live.asked).toHaveLength(3)
  expect(new Set(live.asked.map((body) => body.mutation_id)).size).toBe(1)
  expect(live.asked[0]).toMatchObject({ action: "restore", version: 30 })
})
test("the same text is not a change, and a refusal is not repeated", async () => {
  expect(await decideLive(service({ status: "same" }), "restore", 30, now)).toEqual({ status: "same" })
  const live = service(new LiveRemoteError("passage", "Someone changed the same text since."))
  await expect(decideLive(live, "revert", 30, now)).rejects.toMatchObject({ code: "passage" })
  expect(live.asked).toHaveLength(1)
})
test("it stops asking after a while and says why", async () => {
  const live = service(...Array.from({ length: 9 }, () => new LiveRemoteError("network")))
  await expect(decideLive(live, "restore", 30, now)).rejects.toMatchObject({ code: "network" })
  expect(live.asked).toHaveLength(5)
})
test("asked for again later with its id, it is still the same request", async () => {
  const id = crypto.randomUUID(),
    live = service(...Array.from({ length: 5 }, () => new LiveRemoteError("network")), { status: "applied", sequence: 12, version: 41 })
  await expect(decideLive(live, "restore", 30, now, id)).rejects.toMatchObject({ code: "network" })
  expect(await decideLive(live, "restore", 30, now, id)).toMatchObject({ version: 41 })
  expect(new Set(live.asked.map((body) => body.mutation_id))).toEqual(new Set([id]))
})
