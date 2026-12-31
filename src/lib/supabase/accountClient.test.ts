import { expect, test } from "bun:test"
import { createClient, type Session } from "@supabase/supabase-js"
import { SupabaseLiveRemote } from "@/features/collaboration/remote"
import { SupabaseProjectRemote } from "@/features/project-storage/remote"
import { tokenOf } from "./client"

const ADA = "0b6a4a52-6f3e-4c1a-9d59-3b7f1c2a9e01", BEN = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f"
const signedInAs = (id: string) => ({ access_token: `token of ${id}`, user: { id } }) as Session

/** A browser whose session changes, and what Ada's client sends. */
function browser() {
  const state = { session: signedInAs(ADA) as Session | null, meanwhile: () => {} }
  const sent: { path: string; as: string | null }[] = []
  const client = createClient("https://example.supabase.co", "sb_publishable_test", {
    accessToken: () => tokenOf({ getSession: async () => {
      const { session } = state
      state.meanwhile()
      return { data: { session }, error: null } as never
    } }, ADA),
    global: { fetch: (async (url: unknown, init: RequestInit) => {
      sent.push({ path: new URL(String(url)).pathname, as: new Headers(init.headers).get("Authorization") })
      return Response.json({})
    }) as unknown as typeof fetch },
  })
  return { state, sent, client }
}

test("what an account has waiting is never sent as someone else, or as nobody", async () => {
  const { state, sent, client } = browser(), id = crypto.randomUUID()
  const live = new SupabaseLiveRemote(client, id, id), files = new SupabaseProjectRemote(client)
  for (const session of [signedInAs(BEN), null]) {
    state.session = session
    // As without a network: it waits, and is tried again.
    await expect(live.push(id, id, "")).rejects.toMatchObject({ code: "network" })
    await expect(live.save()).rejects.toMatchObject({ code: "network" })
    await expect(files.saveFiles(id, id, [])).rejects.toMatchObject({ kind: "network" })
    await expect(files.uploadImage(id, { id, media_type: "image/png" } as never, new Blob())).rejects.toMatchObject({ kind: "network" })
  }
  expect(sent).toEqual([])
})
test("a session that changes while a request is made does not change whose it is", async () => {
  const { state, sent, client } = browser(), id = crypto.randomUUID()
  state.meanwhile = () => void (state.session = signedInAs(BEN))
  await new SupabaseLiveRemote(client, id, id).push(id, id, "").catch(() => {})
  expect(sent).toEqual([{ path: "/functions/v1/live-notes", as: `Bearer token of ${ADA}` }])
})
