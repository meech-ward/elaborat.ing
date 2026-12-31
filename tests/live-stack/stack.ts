import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { promisify } from "node:util"
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { SupabaseProjectRemote, type MemberRole } from "../../src/features/project-storage/remote.ts"

// The server's side of these tests: people, projects and what the database
// holds. Everything a person does here goes through the app's own calls with
// that person's token. Only the switch, and looking at what is stored, use the
// database directly.

function given(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set. These tests need a running Supabase stack: see .github/workflows/live-stack.yml.`)
  return value
}
export const API_URL = given("LIVE_STACK_API_URL")
export const PUBLISHABLE_KEY = given("LIVE_STACK_PUBLISHABLE_KEY")
const SECRET_KEY = given("LIVE_STACK_SECRET_KEY")
const DB_URL = given("LIVE_STACK_DB_URL")

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A client with nothing of its own: sign in, or pass a token. */
export const newClient = (accessToken?: () => Promise<string>): SupabaseClient =>
  createClient(API_URL, PUBLISHABLE_KEY, accessToken ? { accessToken } : { auth: { persistSession: false, autoRefreshToken: false, storageKey: randomUUID() } })
const admin = createClient(API_URL, SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } })

const run = promisify(execFile)
const psql = async (command: string) =>
  (await run("psql", [DB_URL, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", command], { maxBuffer: 256 * 1024 * 1024 })).stdout
/** The rows of one query. */
export const rows = async <Row>(query: string): Promise<Row[]> => JSON.parse(await psql(`select coalesce(json_agg(found), '[]') from (${query}) found`)) as Row[]
/** An id as SQL. Only ids go into these queries. */
const id = (value: string) => {
  if (!/^[0-9a-f-]{36}$/.test(value)) throw new Error(`Not an id: ${value}`)
  return `'${value}'::uuid`
}

/** Live editing on or off for everyone, with the statements in docs/live-notes.md. `clear`: the row is not there, as on a new server. */
export async function switchLive(to: "on" | "off" | "clear") {
  if (to === "on") await psql("insert into private.live_settings (enabled) values (true) on conflict (id) do update set enabled = true, owners = null")
  else if (to === "off") await psql("update private.live_settings set enabled = false")
  else await psql("delete from private.live_settings")
}

export type Person = {
  name: string
  id: string
  email: string
  password: string
  /** Signed in apart from any browser, for calls by hand. */
  client: SupabaseClient
  remote: SupabaseProjectRemote
  token: () => Promise<string>
}
/** A new account with a confirmed address and a password, signed in once. */
export async function person(name: string): Promise<Person> {
  const email = `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`,
    password = `Passw0rd${randomUUID().slice(0, 12)}`
  const made = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } })
  if (made.error) throw made.error
  const client = newClient()
  const signedIn = await client.auth.signInWithPassword({ email, password })
  if (signedIn.error) throw signedIn.error
  const token = async () => {
    const { data, error } = await client.auth.getSession()
    if (error || !data.session) throw error ?? new Error(`${name} is signed out`)
    return data.session.access_token
  }
  return { name, id: made.data.user.id, email, password, client, remote: new SupabaseProjectRemote(client), token }
}

/** One file of one project. `id` stays when it is renamed. */
export type Note = { project: string; id: string; path: string; owner: Person }
export const fileAt = async (project: string, path: string) =>
  (await rows<{ id: string; version: number; content: string }>(`select id, version, content from public.project_files where project_id = ${id(project)} and path = '${path.replaceAll("'", "''")}'`)).at(0) ?? null

/** A project of `owner` with these files, and with members who have accepted. Returns its first file. */
export async function project(owner: Person, files: Record<string, string>, members: [Person, MemberRole][] = []): Promise<Note> {
  const project = randomUUID(),
    paths = Object.keys(files)
  await owner.remote.createProject(project, "Live on a real stack")
  const saved = await owner.remote.saveFiles(project, randomUUID(), paths.map((path) => ({ op: "put", path, content: files[path] })))
  if (saved.status !== "saved") throw new Error(`The project's files were not saved: ${JSON.stringify(saved)}`)
  for (const [member, role] of members) {
    await owner.remote.shareProject(project, member.id, role)
    await member.remote.acceptInvitation(project)
  }
  return noteAt({ project, owner }, paths[0])
}
export async function noteAt({ project, owner }: Pick<Note, "project" | "owner">, path: string): Promise<Note> {
  const file = await fileAt(project, path)
  if (!file) throw new Error(`There is no ${path}`)
  return { project, id: file.id, path, owner }
}

/** The saved file, or null once it is deleted. */
export const file = async (note: Note) =>
  (await rows<{ path: string; version: number; content: string }>(`select path, version, content from public.project_files where id = ${id(note.id)}`)).at(0) ?? null
export type Room = { session_id: string; sequence: number; saved_sequence: number; saved_version: number; source: string; unsaved_since: string | null }
/** The note's room with the text everyone shares, or null. */
export const room = async (note: Note) =>
  (await rows<Room>(`select session_id, sequence, saved_sequence, saved_version, prepared_source as source, unsaved_since from private.live_notes where file_id = ${id(note.id)}`)).at(0) ?? null
export const sharedText = async (note: Note) => (await room(note))?.source ?? null
/** Whose copies of the note are open now. */
export const here = async (note: Note) =>
  (await rows<{ actor_id: string }>(`select actor_id from private.live_note_presence where file_id = ${id(note.id)} and expires_at > now() and agent_client_id is null`)).map(({ actor_id }) => actor_id)
export type Version = { version: number; path: string; content: string | null; deleted: boolean; origin: string; author: string; coauthors: string[]; agent: boolean; created_at: string; started_at: string | null }
export const versions = (note: Note) =>
  rows<Version>(`select v.version, v.path, v.content, v.deleted, v.origin, v.author_id as author, v.agent_client_id is not null as agent, v.created_at, v.started_at,
      array(select c.user_id from public.file_version_coauthors c where c.file_id = v.file_id and c.version = v.version order by c.place) as coauthors
    from public.file_versions v where v.file_id = ${id(note.id)} order by v.version`)
/** How often the job that saves what nobody saved has run since `since`, by how it ended. */
export const jobRuns = (since: Date) =>
  rows<{ status: string; runs: number }>(`select d.status, count(*)::int as runs from cron.job_run_details d join cron.job j using (jobid)
    where j.jobname = 'sweep-live-notes' and d.start_time > '${since.toISOString()}' group by 1`)

/** One answer of a tool: `value` is its JSON, or the words of an error. */
export type Answer = { failed: boolean; value: unknown; ms: number }
export type Agent = { token: string; call: (tool: string, args: Record<string, unknown>) => Promise<Answer> }
/** An agent that `owner` connected as an OAuth client, and that calls the real MCP server. */
export async function agent(owner: Person, name = "Test agent"): Promise<Agent> {
  const redirect = "http://127.0.0.1:9/callback",
    verifier = randomUUID() + randomUUID(),
    auth = async (path: string, init: RequestInit) => {
      const response = await fetch(`${API_URL}/auth/v1/oauth/${path}`, { redirect: "manual", ...init, headers: { apikey: PUBLISHABLE_KEY, ...init.headers } })
      if (response.status >= 400) throw new Error(`${path.split("?")[0]}: ${response.status} ${await response.text()}`)
      return response
    },
    json = { "content-type": "application/json" },
    own = { authorization: `Bearer ${await owner.token()}` }
  const registered = await auth("clients/register", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ client_name: name, redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
  })
  const { client_id } = (await registered.json()) as { client_id: string }
  const asked = await auth(
    `authorize?${new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: redirect,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: "live-stack",
      scope: "email",
    })}`,
    {},
  )
  const authorization = new URL(asked.headers.get("location") ?? "").searchParams.get("authorization_id")
  await auth(`authorizations/${authorization}`, { headers: own })
  const consent = await auth(`authorizations/${authorization}/consent`, { method: "POST", headers: { ...json, ...own }, body: JSON.stringify({ action: "approve" }) })
  const allowed = (await consent.json()) as { redirect_url?: string; redirect_to?: string }
  const answered = await auth("token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: new URL(allowed.redirect_url ?? allowed.redirect_to ?? "").searchParams.get("code") ?? "",
      code_verifier: verifier,
      client_id,
      redirect_uri: redirect,
    }).toString(),
  })
  const { access_token: token } = (await answered.json()) as { access_token: string }
  let count = 0
  const call = async (tool: string, args: Record<string, unknown>): Promise<Answer> => {
    const at = Date.now()
    const response = await fetch(`${API_URL}/functions/v1/mcp-server`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", ...json },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++count, method: "tools/call", params: { name: tool, arguments: args } }),
    })
    const text = await response.text(),
      data = text.split("\n").filter((line) => line.startsWith("data:")).at(-1)?.slice(5) ?? text
    let message: { error?: unknown; result?: { isError?: boolean; content: { text?: string }[] } }
    try {
      message = JSON.parse(data)
    } catch {
      throw new Error(`${tool}: ${response.status} ${text.slice(0, 300)}`)
    }
    if (!message.result) throw new Error(`${tool}: ${JSON.stringify(message.error)}`)
    const words = message.result.content.map(({ text }) => text ?? "").join("\n")
    let value: unknown = words
    try {
      value = JSON.parse(words)
    } catch {
      // The words of an error.
    }
    return { failed: message.result.isError === true, value, ms: Date.now() - at }
  }
  return { token, call }
}

/** What a container of the stack has logged since then, line by line. */
export async function logged(service: "realtime" | "edge_runtime" | "auth" | "db", since: number): Promise<string[]> {
  const { stdout, stderr } = await run("docker", ["logs", "--since", new Date(since).toISOString(), `supabase_${service}_elaborating`], { maxBuffer: 256 * 1024 * 1024 })
  // Tokens stay out of the log.
  return `${stdout}\n${stderr}`.split("\n").map((line) => line.replace(/eyJ[\w.-]+/g, "***")).filter(Boolean)
}
