import type { Page, Request, Route, WebSocketRoute } from "@playwright/test"
import { randomBytes } from "node:crypto"
import { accountName } from "../../src/features/auth/accountName.ts"
import { FakeProjectServer } from "../../src/features/project-storage/fakeServer.ts"
import { RemoteError } from "../../src/features/project-storage/remote.ts"
import { FakeAgentChanges } from "./fake-agent-changes.ts"
import { commentsFor, FakeComments } from "./fake-comments.ts"
import { FakeLiveServer, liveNotesFor, LostReply } from "./fake-live-notes.ts"
import { FakeProjectCategories } from "./fake-project-categories.ts"
import { FakeNoteReviewError, FakeNoteReviews, noteReviewsFor } from "./fake-note-reviews.ts"
import { inspectImage } from "../../src/features/images/format.ts"
import { imageDigest, imageObjectKeys } from "../../src/features/images/types.ts"

/**
 * A stand-in for the Supabase project the browser-test build points at
 * (http://127.0.0.1:54321, see .env.browser-test). Auth, the project
 * functions, the table reads sync makes and Realtime are answered here; the
 * project data lives in the same in-memory server the unit tests use.
 */

export const SUPABASE = "http://127.0.0.1:54321"
export const person = {
  id: "0b6a4a52-6f3e-4c1a-9d59-3b7f1c2a9e01",
  aud: "authenticated",
  role: "authenticated",
  email: "person@example.com",
  app_metadata: { provider: "email" },
  user_metadata: {},
  created_at: "2026-09-26T00:00:00Z",
}
/** A second person of a test, for a page of their own. */
export const somebodyElse: typeof person = { ...person, id: "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f", email: "other@example.com" }
const firstPerson = person
/** Each person has a token of their own, so a test can tell whose sign-in a request was sent with. */
export const session = (user: typeof person = person) => ({
  access_token: `header.${Buffer.from(JSON.stringify({ sub: user.id.split("-")[0] })).toString("base64url")}.signature`,
  token_type: "bearer",
  expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  refresh_token: "refresh-token",
  user,
})

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
  "access-control-expose-headers": "*",
}

/** The image Edge Function stand-in, shared by intercepted requests and the phone loopback transport. */
export async function receiveTestImage(server: FakeProjectServer, url: URL, bytes: Uint8Array<ArrayBuffer>, mediaType?: string) {
  const projectId = url.searchParams.get("project_id")!
  const id = url.searchParams.get("asset_id")!
  const header = inspectImage(bytes, mediaType)
  const original = new Blob([bytes], { type: header.mediaType })
  // Tiny PNG uploads can be their own bounded, static preview. Other
  // formats get a static fixture, as a server decoder would provide.
  const preview = header.mediaType === "image/png" && !header.animated && bytes.length <= 32768 ? original : new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==", "base64")], { type: "image/png" })
  const asset = await server.remote(person.id).uploadImage!(projectId, { id, ...imageObjectKeys(projectId, id), media_type: header.mediaType, byte_length: bytes.length, width: header.width, height: header.height, sha256: await imageDigest(bytes), preview_type: "image/png", preview_byte_length: preview.size, preview_width: header.mediaType === "image/png" ? header.width : 1, preview_height: header.mediaType === "image/png" ? header.height : 1 }, original)
  server.assets.get(`${projectId}/${id}`)!.preview = preview
  return { asset }
}

/** The one-time code the stand-in Auth accepts for `person`. */
export const otpCode = "123456"
export const emailTokenHash = "synthetic-email-token-hash-123456"

const { ELABORATING_BROWSER_TEST_LIVE: everywhere } = process.env
/**
 * ELABORATING_BROWSER_TEST_LIVE switches live editing on for every test that
 * does not say: 1, or `manual`, where what is typed stays a private draft until
 * Save. A test tagged `@private-draft` is about text that waits for Save, so it
 * runs as `manual` with 1 too. One tagged `@ordinary-editor` is about what only
 * a note that is not live does; what a live note does instead is in
 * live-editor.spec.ts.
 */
export const liveEverywhere: boolean | "manual" = everywhere === "manual" ? "manual" : everywhere === "1"
/** The path of a picture added to a note, by the name it came with. In a live note its name ends with letters of its own. */
export const addedPicture = (stem: string, before = "", after = "") => {
  // The source editor shows a space as a hard one.
  const plain = (text: string) => text.replace(/[^\w\s]/g, "\\$&").replace(/ /g, "\\s")
  return new RegExp(`${plain(before)}images/${stem}${liveEverywhere ? "-[0-9a-f]{8}" : ""}\\.png${plain(after)}`)
}

type Options = {
  server?: FakeProjectServer
  /** The public test backend origin embedded in this build. */
  origin?: string
  /** Sign-in providers Auth reports on in its public settings. */
  providers?: { github?: boolean; google?: boolean }
  /** Answer the consent step of an OAuth request with this redirect. */
  consentRedirect?: string
  /** The agents (OAuth grants) the person has approved; listing fails when this is "error". */
  grants?: OAuthGrant[] | "error"
  /** Whether Auth reports passkey sign-in on (see `FakeSupabase.passkeys`). */
  passkeys?: boolean
  /** The person has signed up with a password and not confirmed their email yet. */
  unconfirmed?: boolean
  /** The session is over a day old, so a password change needs the emailed code (`otpCode`) first. */
  staleSession?: boolean
  /**
   * Live editing is switched on. With `manual`, every hosted note is live too,
   * and what is typed stays a private draft until Save.
   */
  live?: boolean | "manual"
  /** Who the page is signed in as: `person` unless given (sign in with `signedIn(page, session(somebodyElse))`). */
  as?: typeof person
}

/** A passkey the stand-in Auth registered for `person`, with the browser's credential id. */
export type FakePasskey = { id: string; friendly_name: string; created_at: string; last_used_at?: string; credentialId: string }

// The relying party the stand-in Auth names: WebAuthn needs a domain, so
// passkey journeys open the app at localhost rather than 127.0.0.1.
const RP_ID = "localhost"
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

/** An approved agent, as Supabase Auth lists it. */
export type OAuthGrant = { client: { id: string; name: string; uri: string; logo_uri: string }; scopes: string[]; granted_at: string }

export type FakeSupabase = {
  server: FakeProjectServer
  /** The comment functions, over the server's projects; `comments.call(user, rpc, args)` writes as someone else. */
  comments: FakeComments
  /** Personal categories, seeded with the same RPC calls the app uses. */
  categories: FakeProjectCategories
  /** The agent changes functions; `agentChanges.save(user, project, path, content)` saves as someone's agent. */
  agentChanges: FakeAgentChanges
  /** Database-backed note reviews shared by every page using this server. */
  reviews: FakeNoteReviews
  /** Live editing, shared by every page using this server; `live.note(project, path)` is one note with its room. */
  live: FakeLiveServer
  requests: Request[]
  /** Requests refused while offline. */
  refused: Request[]
  /** The passkeys registered through the stand-in Auth, which accepts any credential it registered. */
  passkeys: FakePasskey[]
  /** The person's password, which signs in; Settings and the reset page change it. */
  password: string
  /** While true, every request fails as if the network were down. */
  offline: boolean
  /** Set once the `delete-account` function has deleted the person's account. */
  accountDeleted: boolean
  /** Push a change signal for a project over Realtime. `quiet`: nothing but typing is new, or nothing but suggestions. */
  signal(projectId: string, revision: number, quiet?: boolean | "suggestions"): void
  liveSignal(fileId: string, event?: string, payload?: object): void
  /** The Realtime topics the page has left, such as `realtime:project:<id>`. */
  left: string[]
  /** A new pass for the app in a chat's panel, as the MCP server mints one for `person`; redeem_panel_pass takes it once. */
  mintPanelPass(): string
}

/** `file_versions` as the Data API answers the app's history reads, under the reader's own access. */
export function readVersions(server: FakeProjectServer, user: string, url: URL, accept?: string): unknown {
  const params = url.searchParams,
    projectId = params.get("project_id")!.slice(3),
    project = server.projects.get(projectId)
  if (!project || !server.role(user, project)) return []
  const files = new Set(project.history.map(({ fileId }) => fileId)),
    only = params.get("file_id")?.slice(3)
  const time = (at: number) => new Date(at).toISOString()
  let rows: Record<string, unknown>[] = [...files]
    .filter((id) => only === undefined || id === only)
    .flatMap((id) =>
      server.versionsOf(projectId, id).map((row) => ({
        file_id: id, project_id: projectId, version: row.version, path: row.path, kind: row.kind ?? "text", asset: row.asset ?? null,
        deleted: row.content === null, content: row.content, author_id: row.author, created_at: time(row.created),
        origin: row.origin, origin_version: row.originVersion, started_at: row.started === null ? null : time(row.started), first_version: row.first,
        coauthors: row.coauthors.map((user_id) => ({ user_id })),
      })),
    )
  const holds = (row: Record<string, unknown>, column: string, op: string, value: string) => {
    const mine = row[column] as string | number | boolean,
      theirs = typeof mine === "number" ? Number(value) : typeof mine === "boolean" ? value === "true" : column.endsWith("_at") ? time(Date.parse(value)) : value
    if (op === "eq") return mine === theirs
    if (op === "lt") return mine < theirs
    if (op === "gte") return mine >= theirs
    if (op === "gt") return mine > theirs
    if (op === "lte") return mine <= theirs
    if (op === "in") return value.slice(1, -1).split(",").includes(String(mine))
    throw new Error(`No fake for ${op}`)
  }
  for (const [column, condition] of params) {
    if (["select", "order", "limit"].includes(column)) continue
    if (column === "or") {
      // (a.lt.x,and(a.eq.x,b.lt.y)): the rows after the last one of a page.
      const [, a, x, b, y] = /^\((\w+)\.lt\.(.+?),and\(\1\.eq\..+?,(\w+)\.lt\.(.+)\)\)$/.exec(condition)!
      rows = rows.filter((row) => holds(row, a, "lt", x) || (holds(row, a, "eq", x) && holds(row, b, "lt", y)))
    } else {
      const dot = condition.indexOf(".")
      rows = rows.filter((row) => holds(row, column, condition.slice(0, dot), condition.slice(dot + 1)))
    }
  }
  const order = (params.get("order") ?? "").split(",").filter(Boolean).map((part) => part.split("."))
  rows.sort((one, two) => {
    for (const [column, direction] of order) {
      const [a, b] = [one[column] as string | number, two[column] as string | number]
      if (a !== b) return (a < b ? -1 : 1) * (direction === "desc" ? -1 : 1)
    }
    return 0
  })
  rows = rows.slice(0, Number(params.get("limit") ?? rows.length))
  const columns = params.get("select")!.replace(/\(.*?\)/g, "").split(",").map((column) => column.split(":")[0])
  const found = rows.map((row) => Object.fromEntries(columns.map((column) => {
    if (!(column in row)) throw new RemoteError("access", `permission denied for column ${column}`)
    return [column, row[column]]
  })))
  return accept?.includes("vnd.pgrst.object") ? found[0] : found
}

const errorStatus: Record<RemoteError["kind"], number> = { network: 503, access: 403, archived: 409, limit: 409, "account-limit": 429, "path-taken": 409, invalid: 400, unavailable: 403, "image-expired": 410 }
const errorCode: Record<RemoteError["kind"], string> = { network: "", access: "42501", archived: "55000", limit: "54000", "account-limit": "PT429", "path-taken": "23505", invalid: "22023", unavailable: "42501", "image-expired": "PT410" }

/** Answer Supabase for `page`, as `person`. */
export async function fakeSupabase(page: Page, options: Options = {}): Promise<FakeSupabase> {
  const person = options.as ?? firstPerson
  const server = options.server ?? new FakeProjectServer()
  server.emails.set(person.id, person.email)
  const remote = server.remote(person.id)
  const sockets: WebSocketRoute[] = []
  // The person's user metadata, which Settings changes (their name).
  let metadata: Record<string, unknown> = { ...person.user_metadata }
  const me = () => ({ ...person, user_metadata: metadata })
  const panelPasses = new Set<string>()
  const fake: FakeSupabase = {
    server,
    comments: commentsFor(server),
    categories: new FakeProjectCategories(server),
    agentChanges: new FakeAgentChanges(server),
    reviews: noteReviewsFor(server),
    live: liveNotesFor(server),
    requests: [],
    refused: [],
    passkeys: [],
    password: "a password",
    offline: false,
    accountDeleted: false,
    left: [],
    mintPanelPass() {
      const pass = randomBytes(32).toString("hex")
      panelPasses.add(pass)
      return pass
    },
    signal(projectId, revision, quiet = false) {
      for (const socket of sockets) {
        socket.send(JSON.stringify([null, null, `realtime:project:${projectId}`, "broadcast", { type: "broadcast", event: "changed", payload: { revision, ...(quiet ? { quiet } : {}) } }]))
      }
    },
    liveSignal(fileId, event = "changed", payload = {}) {
      for (const socket of sockets) socket.send(JSON.stringify([null, null, `realtime:live:${fileId}`, "broadcast", { type: "broadcast", event, payload }]))
    },
  }
  // Loaded only then: released iPhone apps run their own tests with this file, beside a Playwright of theirs.
  const tags = liveEverywhere ? (await import("@playwright/test")).test.info().tags : []
  const live = options.live ?? (tags.includes("@ordinary-editor") ? false : liveEverywhere && tags.includes("@private-draft") ? "manual" : liveEverywhere)
  if (live) fake.live.enabled = true
  if (live === "manual")
    // As if the person had chosen it for every note (src/features/collaboration/mode.ts).
    await page.addInitScript(() => {
      const { getItem } = Storage.prototype
      Storage.prototype.getItem = function (key) {
        return getItem.call(this, key) ?? (key.startsWith("live-mode:") ? "manual-live" : null)
      }
    })
  fake.live.pages.push(fake)
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, headers: CORS, contentType: "application/json", body: JSON.stringify(body) })

  const answer = async (route: Route, work: () => Promise<unknown>) => {
    try {
      return await json(route, (await work()) ?? null)
    } catch (error) {
      if (!(error instanceof RemoteError)) throw error
      if (error.kind === "network") return route.abort("internetdisconnected")
      const message = error.kind === "unavailable" ? "Project unavailable" : error.message
      return json(route, { code: error instanceof FakeNoteReviewError ? error.code : errorCode[error.kind], message, details: error.detail, hint: null }, error instanceof FakeNoteReviewError && error.code === "40001" ? 409 : errorStatus[error.kind])
    }
  }

  await page.route(`${options.origin ?? SUPABASE}/**`, async (route) => {
    const request = route.request()
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS })
    if (fake.offline) {
      fake.refused.push(request)
      return route.abort("internetdisconnected")
    }
    fake.requests.push(request)
    const url = new URL(request.url())
    const path = url.pathname
    const query = (name: string, op: string) => {
      const value = url.searchParams.getAll(name).find((entry) => entry.startsWith(`${op}.`))
      return value === undefined ? undefined : value.slice(op.length + 1)
    }

    // Auth
    if (path.startsWith("/auth/v1/")) {
      if (path.endsWith("/token")) {
        if (url.searchParams.get("grant_type") === "password") {
          const body = request.postDataJSON() ?? {}
          if (body.email !== person.email || body.password !== fake.password) {
            return json(route, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }, 400)
          }
          if (options.unconfirmed) return json(route, { code: 400, error_code: "email_not_confirmed", msg: "Email not confirmed" }, 400)
        }
        return json(route, { ...session(person), user: me() })
      }
      // Auth's password rules, as supabase/config.toml sets them: 10 or more, letters and digits.
      const weak = (password: string) =>
        password.length < 10 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)
          ? json(route, { code: 422, error_code: "weak_password", msg: "Password should be at least 10 characters.", weak_password: { reasons: ["length", "characters"] } }, 422)
          : null
      if (path.endsWith("/signup")) {
        const body = request.postDataJSON() ?? {}
        const refused = weak(String(body.password ?? ""))
        if (refused) return refused
        // With confirmations on, Auth answers with a user and no session, whether or not the email had an account.
        return json(route, { ...person, id: crypto.randomUUID(), email: body.email, confirmation_sent_at: new Date().toISOString(), identities: [] })
      }
      if (path.endsWith("/recover") || path.endsWith("/reauthenticate")) return json(route, {})
      if (path.endsWith("/user") && request.method() === "PUT" && typeof request.postDataJSON()?.password === "string") {
        const { password, nonce } = request.postDataJSON() as { password: string; nonce?: string }
        if (options.staleSession && !nonce) return json(route, { code: 400, error_code: "reauthentication_needed", msg: "Password update requires reauthentication" }, 400)
        if (nonce !== undefined && nonce !== otpCode) return json(route, { code: 422, error_code: "reauthentication_not_valid", msg: "Invalid nonce" }, 422)
        const refused = weak(password)
        if (refused) return refused
        if (password === fake.password) return json(route, { code: 422, error_code: "same_password", msg: "New password should be different from the old password." }, 422)
        fake.password = password
        return json(route, me())
      }
      if (path.endsWith("/user")) {
        const { data } = request.method() === "PUT" ? (request.postDataJSON() ?? {}) : {}
        if (data && typeof data === "object") {
          metadata = { ...metadata, ...data }
          // Comments and members name the person as the database would.
          const name = accountName(metadata)
          if (name) server.names.set(person.id, name)
          else server.names.delete(person.id)
        }
        return json(route, me())
      }
      if (path.endsWith("/otp")) return json(route, {})
      if (path.endsWith("/settings")) {
        return json(route, {
          external: { email: true, github: options.providers?.github ?? false, google: options.providers?.google ?? false },
          disable_signup: false,
          passkeys_enabled: options.passkeys ?? false,
        })
      }
      // Passkeys: the WebAuthn options Auth sends, and what it answers once
      // the browser's authenticator has signed them.
      const challenge = { challenge_id: crypto.randomUUID(), expires_at: Math.floor(Date.now() / 1000) + 300 }
      if (path.endsWith("/passkeys/registration/options")) {
        return json(route, {
          ...challenge,
          options: {
            challenge: base64url(crypto.getRandomValues(new Uint8Array(32))),
            rp: { id: RP_ID, name: "elaborat.ing" },
            user: { id: base64url(new TextEncoder().encode(person.id)), name: person.email, displayName: person.email },
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
            excludeCredentials: fake.passkeys.map((passkey) => ({ type: "public-key", id: passkey.credentialId })),
            attestation: "none",
            timeout: 60_000,
          },
        })
      }
      if (path.endsWith("/passkeys/registration/verify")) {
        const { credential } = request.postDataJSON() ?? {}
        const passkey = { id: crypto.randomUUID(), friendly_name: "Test authenticator", created_at: new Date().toISOString(), credentialId: String(credential?.id) }
        fake.passkeys.push(passkey)
        return json(route, { id: passkey.id, friendly_name: passkey.friendly_name, created_at: passkey.created_at })
      }
      if (path.endsWith("/passkeys/authentication/options")) {
        return json(route, { ...challenge, options: { challenge: base64url(crypto.getRandomValues(new Uint8Array(32))), rpId: RP_ID, userVerification: "preferred", timeout: 60_000 } })
      }
      if (path.endsWith("/passkeys/authentication/verify")) {
        const { credential } = request.postDataJSON() ?? {}
        const passkey = fake.passkeys.find((entry) => entry.credentialId === credential?.id)
        // Auth answers a credential it has no record of as a failed verification.
        if (!passkey) return json(route, { code: 400, error_code: "webauthn_verification_failed", msg: "Credential verification failed" }, 400)
        passkey.last_used_at = new Date().toISOString()
        return json(route, session(person))
      }
      if (path.endsWith("/passkeys") && request.method() === "GET") {
        return json(route, fake.passkeys.map(({ id, friendly_name, created_at, last_used_at }) => ({ id, friendly_name, created_at, last_used_at })))
      }
      const removed = /\/passkeys\/([^/]+)$/.exec(path)?.[1]
      if (removed && request.method() === "DELETE") {
        fake.passkeys = fake.passkeys.filter((passkey) => passkey.id !== removed)
        return route.fulfill({ status: 204, headers: CORS })
      }
      if (path.endsWith("/verify")) {
        const body = request.postDataJSON() ?? {}
        if (body.email === person.email && body.token === otpCode || body.type === "email" && body.token_hash === emailTokenHash) return json(route, session(person))
        return json(route, { code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" }, 403)
      }
      // A provider sign-in starts with the browser going to Auth's authorize URL.
      if (path.endsWith("/authorize")) return route.fulfill({ status: 200, contentType: "text/html", body: "<title>Provider sign-in</title>" })
      if (path.endsWith("/logout")) return route.fulfill({ status: 204, headers: CORS })
      if (path.endsWith("/oauth/authorizations/auth-123")) {
        return json(route, {
          authorization_id: "auth-123",
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          client: { id: "client-1", name: "Claude", uri: "https://claude.ai", logo_uri: "" },
          user: { id: person.id, email: person.email },
          scope: "openid email",
        })
      }
      if (path.endsWith("/oauth/authorizations/auth-123/consent") && options.consentRedirect) return json(route, { redirect_url: options.consentRedirect })
      if (path.endsWith("/user/oauth/grants")) {
        if (options.grants === "error") return json(route, { code: 500, error_code: "unexpected_failure", msg: "Grants are unavailable" }, 500)
        const grants = options.grants ?? []
        if (request.method() === "DELETE") {
          const clientId = url.searchParams.get("client_id")
          const index = grants.findIndex((grant) => grant.client.id === clientId)
          if (index === -1) return json(route, { code: 404, error_code: "oauth_client_not_found", msg: "No grant for that client" }, 404)
          grants.splice(index, 1)
          return route.fulfill({ status: 204, headers: CORS })
        }
        return json(route, grants)
      }
      return json(route, { msg: `No fake for ${request.method()} ${path}` }, 404)
    }

    // Project functions
    const rpc = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(path)?.[1]
    if (rpc) {
      const body = request.postDataJSON() ?? {}
      if (rpc === "redeem_panel_pass") return json(route, typeof body.pass === "string" && panelPasses.delete(body.pass))
      if (rpc === "list_projects") return answer(route, () => remote.listProjects())
      if (rpc === "create_project") return answer(route, () => remote.createProject(body.project_id, body.title))
      if (rpc === "rename_project") return answer(route, () => remote.renameProject(body.project_id, body.title))
      if (rpc === "save_files") return answer(route, () => remote.saveFiles(body.project_id, body.mutation_id, body.changes))
      if (FakeNoteReviews.handles(rpc)) return answer(route, () => fake.reviews.call(person.id, rpc, body))
      if (FakeLiveServer.handles(rpc)) {
        try {
          return await json(route, await fake.live.rpc(person.id, rpc, body))
        } catch (error) {
          const { code, message, details } = error as { code?: string; message: string; details?: string | null }
          if (!code) throw error
          return json(route, { code, message, details, hint: null }, code === "42501" ? 403 : 400)
        }
      }
      if (rpc === "read_image_upload") return answer(route, async () => {
        const status = await remote.imageUploadStatus!(body.project_id, body.asset_id)
        return body.include_status ? status : status.status === "available" ? status.asset : null
      })
      if (rpc === "list_invitations") return answer(route, () => remote.listInvitations())
      if (rpc === "accept_invitation") return answer(route, () => remote.acceptInvitation(body.project_id))
      if (rpc === "leave_project") return answer(route, async () => (await remote.leaveProject(body.project_id), { project_id: body.project_id, left: true }))
      if (rpc === "archive_project") return answer(route, () => remote.archiveProject(body.project_id))
      if (rpc === "unarchive_project") return answer(route, () => remote.unarchiveProject(body.project_id))
      if (rpc === "delete_project") return answer(route, async () => (await remote.deleteProject(body.project_id), { id: body.project_id, deleted: true }))
      if (rpc === "list_members") return answer(route, () => remote.listMembers(body.project_id))
      if (rpc === "transfer_project") return answer(route, () => remote.transferProject(body.project_id, body.new_owner_id))
      if (rpc === "account_deletion_summary") {
        const owned = [...server.projects.values()].filter((project) => project.owner === person.id)
        return json(route, {
          owned: owned
            .sort((a, b) => a.title.toLowerCase().localeCompare(b.title.toLowerCase()))
            .map((project) => ({
              id: project.id,
              title: project.title,
              archived: project.archivedAt !== null,
              members: [...project.members.values()].filter((member) => member.acceptedAt).length,
            })),
          shared: [...server.projects.values()].filter((project) => project.members.get(person.id)?.acceptedAt).length,
        })
      }
      if (FakeProjectCategories.handles(rpc)) return answer(route, async () => fake.categories.call(person.id, rpc, body))
      if (FakeComments.handles(rpc)) return answer(route, async () => fake.comments.call(person.id, rpc, body))
      if (FakeAgentChanges.handles(rpc)) return answer(route, async () => fake.agentChanges.call(person.id, rpc, body))
      if (rpc === "change_member_role") {
        return answer(route, async () => {
          await remote.changeMemberRole(body.project_id, body.member_id, body.previous_role, body.invited_at, body.member_role)
          return { project_id: body.project_id, member_id: body.member_id, role: body.member_role }
        })
      }
      if (rpc === "share_project") {
        return answer(route, async () => (
          await remote.shareProject(body.project_id, body.member_id, body.member_role),
          { project_id: body.project_id, member_id: body.member_id, role: body.member_role }
        ))
      }
    }

    // Raw authenticated image uploads and private storage downloads use the
    // same immutable identities as the local sync test server.
    if (path === "/functions/v1/images" && request.method() === "POST") {
      return answer(route, () => receiveTestImage(server, url, new Uint8Array(request.postDataBuffer() ?? []), request.headers()["content-type"]))
    }
    const imageStorage = /^\/storage\/v1\/object\/(?:authenticated\/)?project-images\/(.+)$/.exec(path)
    if (imageStorage) {
      try {
        const [projectId, assetId, version] = imageStorage[1].split("/")
        const found = server.assets.get(`${projectId}/${assetId}`)
        if (!found) return json(route, { message: "Image not found" }, 404)
        const bytes = await remote.downloadImage!(projectId, found.asset, version === "preview")
        return route.fulfill({ status: 200, headers: CORS, contentType: bytes.type, body: Buffer.from(await bytes.arrayBuffer()) })
      } catch (error) {
        if (!(error instanceof RemoteError)) throw error
        return json(route, { message: error.message }, errorStatus[error.kind])
      }
    }

    if (path === "/functions/v1/live-notes") {
      try {
        return await json(route, await fake.live.request(person.id, request.postDataJSON()))
      } catch (error) {
        if (error instanceof LostReply) return route.abort("failed")
        const { status, body } = fake.live.failure(error)
        return json(route, body, status)
      }
    }

    // The share Edge Function: invite an email, with or without an account.
    if (path === "/functions/v1/share") {
      const { projectId, email, role } = request.postDataJSON() ?? {}
      try {
        await remote.inviteByEmail(projectId, email, role)
        return await json(route, { projectId, email, role })
      } catch (error) {
        if (!(error instanceof RemoteError)) throw error
        if (error.kind === "network") return route.abort("internetdisconnected")
        return json(route, { error: error.message }, error.kind === "access" || error.kind === "account-limit" ? errorStatus[error.kind] : 400)
      }
    }

    // The delete-account Edge Function: with the person's email typed to
    // confirm, their projects go, they leave the rest, and the account goes.
    if (path === "/functions/v1/delete-account") {
      const { email } = request.postDataJSON() ?? {}
      if (String(email).trim().toLowerCase() !== person.email) return json(route, { error: "That is not the email of this account" }, 400)
      let projects = 0
      for (const project of [...server.projects.values()]) {
        if (project.owner === person.id) {
          server.drop(project.id)
          projects++
        } else project.members.delete(person.id)
      }
      fake.accountDeleted = true
      return json(route, { deleted: true, projects })
    }

    // The search Edge Function: a passage for each file, in the projects the
    // person can read (or the one asked for), whose text has every word of the query.
    if (path === "/functions/v1/search") {
      // Over a per-account limit, the function answers 429 with the database's message.
      if (server.limited) return json(route, { error: server.limited }, 429)
      const { query: text, projectId: onlyProject } = request.postDataJSON() ?? {}
      const words = String(text ?? "").toLowerCase().split(/\s+/).filter(Boolean)
      const results = [...server.projects.values()]
        .filter((project) => project.owner === person.id || project.members.get(person.id)?.acceptedAt)
        .filter((project) => !onlyProject || project.id === onlyProject)
        .flatMap((project) =>
          [...project.files.values()]
            .filter((file) => words.every((word) => file.content.toLowerCase().includes(word)))
            .map((file) => ({ project_id: project.id, file_id: file.id, path: file.path, headings: "", content: file.content, score: 1 })),
        )
      return json(route, { results })
    }

    // Version history, which orders, filters and pages the rows themselves.
    if (path.endsWith("/file_versions") && query("project_id", "eq") && (query("file_id", "eq") || query("version", "gt") === undefined))
      return answer(route, async () => readVersions(server, person.id, url, request.headers().accept))

    if (path.endsWith("/note_review_decisions")) return answer(route, async () => fake.reviews.decisionRows(person.id, url.searchParams))

    // Table reads (everything fits in the first page here)
    if (url.searchParams.has("or") || (path.endsWith("/project_folders") && query("path", "gt") !== undefined)) return json(route, [])
    const projectId = query("project_id", "eq")
    if (!projectId && path.endsWith("/project_files") && query("path", "ilike")) {
      const pattern = query("path", "ilike")!.slice(1, -1).replace(/\\(.)/g, "$1").toLocaleLowerCase()
      const matches = [...server.projects.values()]
        .filter(project => project.owner === person.id || project.members.get(person.id)?.acceptedAt)
        .flatMap(project => [...project.files.values()].filter(file => file.path.toLocaleLowerCase().includes(pattern))
          .map(file => ({ project_id: project.id, path: file.path })))
        .sort((a, b) => a.path.localeCompare(b.path)).slice(0, 50)
      return json(route, matches)
    }
    // Who last changed some files: `path=in.(a,"b,c")`, quoted where a value has a comma or parenthesis.
    if (projectId && path.endsWith("/project_files") && url.searchParams.get("select")?.includes("updated_by")) {
      const list = query("path", "in") ?? "()"
      const paths = [...list.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((match) => match[1]?.replace(/\\(.)/g, "$1") ?? match[2])
      return answer(route, () => remote.fileEditors(projectId, paths))
    }
    // The last saved version of one note, for its suggestions.
    if (projectId && path.endsWith("/project_files") && query("id", "eq")) {
      const project = server.projects.get(projectId),
        file = project && server.role(person.id, project) ? [...project.files.values()].find((row) => row.id === query("id", "eq")) : undefined
      return json(route, file ? { version: file.version, content: file.content } : null)
    }
    if (projectId && path.endsWith("/project_files") && query("path", "eq")) {
      return answer(route, () => remote.requestedFile!(projectId, query("path", "eq")!, Number(query("version", "lte"))))
    }
    if (projectId && path.endsWith("/project_files")) {
      return answer(route, () => remote.changedFiles(projectId, Number(query("version", "gt")), Number(query("version", "lte"))))
    }
    if (projectId && path.endsWith("/file_versions")) {
      return answer(route, async () =>
        (await remote.deletedFiles(projectId, Number(query("version", "gt")), Number(query("version", "lte")))).map((row) => ({ file_id: row.id, version: row.version })),
      )
    }
    if (projectId && path.endsWith("/project_folders")) return answer(route, async () => (await remote.folders(projectId)).map((folder) => ({ path: folder })))
    // Projects deleted while the person was in them: `project_id=in.(a,b)`.
    if (path.endsWith("/deleted_projects")) {
      const ids = (query("project_id", "in") ?? "()").slice(1, -1).split(",").filter(Boolean)
      return answer(route, async () => (await remote.deletedProjects(ids)).map((id) => ({ project_id: id })))
    }
    return json(route, { message: `No fake for ${request.method()} ${path}${url.search}` }, 404)
  })

  // Realtime (protocol 2.0.0: each text frame is [join_ref, ref, topic, event, payload]).
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, (socket) => {
    sockets.push(socket)
    socket.onMessage((message) => {
      if (typeof message !== "string") return
      const [joinRef, ref, topic, event] = JSON.parse(message) as [string | null, string | null, string, string, unknown]
      if (event === "phx_leave") fake.left.push(topic)
      if (event === "phx_join" || event === "heartbeat" || event === "access_token" || event === "phx_leave") {
        socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]))
      }
    })
  })
  return fake
}

/** Start the page already signed in as `person`, with `kept` as the session the client keeps (a new one unless given). */
export async function signedIn(page: Page, kept = session()) {
  // Init scripts run in every frame; the rendered note's sandboxed frame has
  // no storage, and reading it there throws.
  await page.addInitScript((stored) => {
    if (window === window.top) localStorage.setItem("sb-127-auth-token", stored)
  }, JSON.stringify(kept))
}

/** Wait until the page has made no request, answered or refused, for `ms`. */
export async function quiet(fake: FakeSupabase, ms = 500) {
  let count = -1
  while (count !== fake.requests.length + fake.refused.length) {
    count = fake.requests.length + fake.refused.length
    await new Promise((resolve) => setTimeout(resolve, ms))
  }
}
