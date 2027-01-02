# Platform notes

Facts about Supabase, Cloudflare and MCP Apps hosts that shape the
architecture, checked against primary sources on 2026-09-25 with Supabase CLI
2.118.0 (MCP Apps hosts on 2026-09-26). Platforms change: re-check a fact
before relying on it for something new, and update this page when it moves.

## Supabase: schema and config as code

- **CLI 3.6.0 is pinned**, checked against npm and the stable GitHub release
  on 2026-12-10. Prefer the CLI for queries, logs, advisors and project
  operations; Supabase MCP is a fallback for missing capabilities or execution
  environments without the CLI. v3 targets local services by default; use
  `--remote=<project-ref>` for hosted work and `--yes` for authorized unattended
  writes. `db query --read-only` needs no hosted-write confirmation.
  [Release](https://github.com/supabase/cli/releases/tag/v3.6.0),
  [v3 migration guide](https://supabase.com/docs/guides/local-development/cli/migrating-to-v3)
- **Declarative schemas use pg-delta**, the default diff engine for projects
  created by a recent `supabase init` (still under `[experimental.pgdelta]`,
  pre-1.0). Migrations are generated with `supabase db schema declarative sync`,
  which compares `supabase/schemas/` against the migration history, not the
  live database. Changes made in the dashboard are invisible to it.
  [Declarative schemas](https://supabase.com/docs/guides/local-development/declarative-database-schemas),
  [diff engines](https://supabase.com/docs/guides/local-development/diff-engines)
- **pg-delta models** tables, views, functions, triggers, RLS policies, grants,
  comments, domains, partitions and publications. Unsupported kinds (casts,
  operators, text search configurations and a few others) go in
  `supabase/schemas/_custom/` and ship through a versioned migration.
- **pg-delta compares constraints as `pg_get_constraintdef` text**, so a
  definition must store the same way from the schema and from its generated
  migration. A check that puts `between` next to another `and` does not:
  Postgres stores it nested, but the generated migration spells it out and is
  stored flat, so every sync reports a change. Write such checks with `>=` and
  `<=`.
  [Constraint facts](https://github.com/supabase/pg-delta/blob/main/packages/pg-delta/src/extract/relations.ts)
- **The schema directory is the full desired state.** Undeclared objects,
  including extensions, are planned as removals.
- **DML is never part of the schema.** It is an error inside a declarative
  file. The exception is extension intent: `select pgmq.create(...)` and
  `select cron.schedule(...)` belong in the schema file. Checked on CLI
  2.118.0: pg-delta generates them (the cron job as
  `cron.schedule_in_database`), a second sync finds no changes, and a queue or
  job created only in a migration is planned for removal.
- **Branch deploys run each migration in one transaction** and ignore pg-delta's
  `transaction=false` marker, so `create index concurrently` fails there.
  [Branching with GitHub](https://supabase.com/docs/guides/deployment/branching/github-integration)
- **`supabase db push` does not run as a superuser.** A function that sets an
  extension's parameter (`set hnsw.iterative_scan`) fails there with "permission
  denied to set parameter" unless the extension is loaded in that session:
  until then the parameter is an unknown placeholder, which only a superuser may
  set. pg-delta does not add the load, so a generated migration that creates
  such a function needs `select '[0]'::extensions.vector;` before it, by hand.
  Checked on CLI 2.118.0.
- **Tables are no longer exposed to the Data API automatically.** New projects
  since 2026-05-30, all projects from 2026-10-30. Grant explicitly.
  [Changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)
- **`supabase config push`** writes API, database settings, network
  restrictions, SSL enforcement, Auth and Storage settings. It is not a full
  reconciler: undeclared remote values are left alone. It never sets JWT signing
  keys, and it does not push passkey or WebAuthn settings in 3.6.0 (not
  even listed in `config diff`), though `supabase start` applies them.
  `[auth.oauth_server]` is pushed.
  [3.6.0 Auth encoder](https://github.com/supabase/cli/blob/v3.6.0/apps/cli/src/commands/config/push/push.encoders.ts)
- **Storage buckets** in `config.toml` are applied by `supabase seed buckets`,
  not `config push`.
- **Vault secrets** declared under `[db.vault]` are synced by `supabase db push`
  when it applies migrations (unless `--skip-vault`). Confirm how `env()` values
  are handled on first use.
- **Edge Function settings** (`verify_jwt`, `import_map`, `entrypoint`) live under
  `[functions.<name>]` and apply on `supabase functions deploy`. `--use-api`
  bundles on Supabase's side, with no Docker needed.
  [Deploy functions](https://supabase.com/docs/guides/functions/deploy)
- **Generating migrations needs shadow Postgres databases** locally, via Docker.
  A newer Docker-free runtime exists in the CLI source, but its docs aren't
  published and it is unverified. The cloud applies migrations but does not
  generate them.
- **`auto_expose_new_tables`** in `[api]` controls whether the local and shadow
  databases grant Data API access to new tables automatically. Set it to
  `false` to match new hosted projects. The CLI template notes the field is due
  to be removed on 2026-10-30; re-check then.

## Supabase Storage for image assets

Checked against the current docs on 2026-10-20 for the
[image implementation](images.md).

- **Private buckets check RLS on downloads as well as writes.** Download
  through the authenticated Storage API or a temporary signed URL. Public
  buckets bypass read access checks, so they do not fit project-private
  images. [Bucket access](https://supabase.com/docs/guides/storage/buckets/fundamentals),
  [Storage policies](https://supabase.com/docs/guides/storage/security/access-control)
- **Storage SQL records are metadata.** Upload, move, copy and delete objects
  through the Storage API. Deleting a metadata row in SQL does not delete
  the underlying object. Treat object upload and the project's database save
  as separate operations with explicit staging and retry handling.
  [Storage schema](https://supabase.com/docs/guides/storage/schema/design)
- **Standard uploads are recommended for files no larger than 6 MB.** The
  5 MiB image limit fits that method; larger uploads would need a
  separate reliability decision. Do not overwrite object paths that saved
  history still uses.
  [Standard uploads](https://supabase.com/docs/guides/storage/uploads/standard-uploads)
- **A bucket declaration needs a deployment step.** The existing CLI notes
  above apply: `config push` does not provision the bucket declared in
  `config.toml`. The image-storage task includes bucket provisioning and a
  self-host setup check.

## Staging account controls

Checked on 2026-11-12 against Supabase Auth documentation and the Auth server.

- Set global `auth.enable_signup = false` to block self-registration while
  existing users continue to sign in. Keep `auth.email.enable_signup = true`: it
  controls the email provider, so disabling it also disables password login.
  [General configuration](https://supabase.com/docs/guides/auth/general-configuration),
  [configuration clarification](https://github.com/supabase/supabase/issues/40582)
- Auth admin creation and email invitations remain available when public
  registration is closed. An application using admin invitations therefore
  needs its own restriction if only administrators may provision accounts.
  Create confirmed password users without requiring an invitation email.
  [Admin creation](https://supabase.com/docs/reference/javascript/auth-admin-createuser),
  [Auth invitation implementation](https://github.com/supabase/auth/blob/master/internal/api/invite.go)

## Supabase: environments and testing

- **Branching** (preview and persistent branches) needs the Pro plan and bills
  branch compute hourly outside the spend cap. CLI deploys (`link`, `db push`,
  `config push`, `functions deploy`) work on every plan.
  [Branching](https://supabase.com/docs/guides/deployment/branching),
  [managing environments](https://supabase.com/docs/guides/deployment/managing-environments)
- **Branches don't get `schemas/`**, only committed migrations. Seed runs once at
  branch creation. With the GitHub integration, `config.toml` applies to
  preview branches by default and to persistent ones only through a
  `[remotes.<name>]` block. Branches created from the CLI or dashboard don't get
  it automatically: run `config push --remote=<branch>`.
- **Free projects** pause after a week of inactivity, and a free account can
  have two active projects. [Pricing](https://supabase.com/pricing)

## Supabase: Realtime

Checked on 2026-09-26 against the docs' source in `supabase/supabase` and
Realtime's own source in `supabase/realtime`.

- **Broadcast from the database** is `realtime.send(payload, event, topic,
  private)`, which inserts into `realtime.messages`; Realtime streams the
  inserts to the topic's subscribers. A private message reaches only private
  channels and a public one only public channels, so the "Allow public access"
  setting does not affect private messages.
  [Broadcast](https://supabase.com/docs/guides/realtime/broadcast)
- **`realtime.send` never raises.** A failed insert becomes a
  `WarnSendingBroadcastMessage` warning and the caller's transaction carries
  on. It also adds a message `id` to the payload.
- **Messages go in daily partitions that only a connecting client creates.**
  When a client joins a channel, Realtime creates partitions from yesterday to
  three days ahead, and a janitor moves the window along while clients keep
  connecting. With no partition for today, `realtime.send` drops the message
  with that warning; nobody was listening anyway. A database test that counts
  queued messages needs today's partition.
  [WarnSendingBroadcastMessage](https://supabase.com/docs/guides/troubleshooting/realtime-warn-sending-broadcast-message)
- **Private channels are authorized by RLS on `realtime.messages`.** When a
  client joins, Realtime inserts a probe message on the topic, sets `role`,
  `request.jwt.claims` and `realtime.topic` as that client, checks whether it
  can select the probe, and rolls back. A select policy lets clients receive;
  an insert policy would let them send. The answer holds for the connection
  until the client sends a new token, so someone who loses access keeps
  receiving until their token expires.
  [Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization),
  [authorization.ex](https://github.com/supabase/realtime/blob/main/lib/realtime/tenants/authorization.ex)
- **Policies on `realtime.messages` are declared in `supabase/schemas/`**, and
  pg-delta generates them. The table's RLS is already on:
  `alter table realtime.messages enable row level security` fails with
  `must be owner of table messages` and aborts the migration.

## Supabase: search and embeddings

- **Hybrid search** runs full-text and pgvector searches separately and fuses
  them with Reciprocal Rank Fusion. The documented function caps results at 30.
  [Hybrid search](https://supabase.com/docs/guides/ai/hybrid-search)
- **Under RLS a full-text search cannot use its GIN index.** Postgres checks the
  policy before any condition of the query, except leakproof ones, and `@@` is
  not leakproof. So each search read every passage the person had.
  [Row security](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)
- **Automatic embeddings** use pgvector, pgmq, pg_net, pg_cron (hstore is
  optional), a queueing trigger, a cron job every 10 seconds and an `embed` Edge
  Function. The guide assumes an integer `id` key; adapt the payload for uuids.
  [Automatic embeddings](https://supabase.com/docs/guides/ai/automatic-embeddings)
- **pg_cron logs every run** in `cron.job_run_details` and never deletes a line,
  and the setting that turns this off needs a restart. Supabase's guide schedules a
  daily job that keeps seven days. A run that turns off its own job can be logged
  as failed ("job canceled"), so another job has to do that.
  [Cron](https://supabase.com/docs/guides/cron/quickstart),
  [pg_cron](https://github.com/citusdata/pg_cron)
- **One statement may run for two minutes** as `postgres`, also in a migration.
  [Timeouts](https://supabase.com/docs/guides/database/postgres/timeouts)
- **Functions the database calls** (from pg_cron) use `verify_jwt = false`
  plus a secret key checked in the function, with the key stored in Vault.
  [Function auth](https://supabase.com/docs/guides/functions/auth),
  [scheduling functions](https://supabase.com/docs/guides/functions/schedule-functions)
- **Built-in embeddings:** `Supabase.ai.Session('gte-small')`, 384 dimensions,
  English only, 512-token input, no API key, no extra cost. Normalized output
  makes inner product equal to cosine.
  [AI models](https://supabase.com/docs/guides/functions/ai-models),
  [semantic search example](https://supabase.com/docs/guides/functions/examples/semantic-search)
- **Hosted function limits:** 2 s CPU per request, 256 MB memory, 150 s wall
  clock on Free. [Limits](https://supabase.com/docs/guides/functions/limits)
  The CPU time is counted for a worker as a whole (`cpu_time_used` in its
  `shutdown` log). A worker can have several requests at once, and an idle one
  takes later requests for a minute or more. So a request can find most of it used, and be stopped with a 546 before
  it has done much. `beforeunload` comes a little before the limit, too late
  when the work under way takes longer than what is left.
- **Self-hosted Supabase (Docker)** is a different setup from running your own
  copy on Supabase Cloud, and elaborat.ing doesn't target it yet. There,
  functions default to 150 MB and 60 s with one global `verify_jwt` setting,
  gte-small downloads its model on first use, and nobody has checked that it
  fits in 150 MB.

## Supabase: auth

- **Passkeys** are an experimental first-factor sign-in ("the API may change
  without notice"), needing supabase-js 2.105.0 or later. A user must sign in
  another way before registering one. Changing the relying-party ID invalidates every
  passkey, so choose it before users enroll.
  [Passkeys](https://supabase.com/docs/guides/auth/passkeys)
- **Custom OAuth/OIDC providers:** any provider with an issuer URL, up to 3 on
  Free, set up in the dashboard or the Auth Admin API only.
  [Custom providers](https://supabase.com/docs/guides/auth/custom-oauth-providers)
- **Sign in with ChatGPT** on a website is a limited trial for selected
  partners, joined through OpenAI's interest form; each gets an issued client.
  Supabase's own announcement is about signing in to supabase.com.
  [OpenAI](https://developers.openai.com/siwc/website),
  [Blog](https://supabase.com/blog/sign-in-with-chatgpt-beta)
- **ChatGPT plan usage** lets an app send Responses API requests on the
  person's ChatGPT plan (Plus or Pro). Open-source apps run locally register
  themselves (`dynamic_agent_client`, a loopback `http://127.0.0.1:<port>/auth/callback`
  redirect, no secret); a hosted app needs OpenAI's approval first. Requests
  must set `store: false` and `stream: true`, and function tools go in a
  namespace; hosted MCP tools are not supported.
  [OpenAI](https://developers.openai.com/siwc/token-sharing-open-source)
- **There is no Sign in with Claude** for third-party apps, and Anthropic's terms
  don't allow apps to offer Claude.ai login.
  [Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)
- **Email:** the built-in sender is for testing only; production needs custom
  SMTP. [SMTP](https://supabase.com/docs/guides/auth/auth-smtp)
- **CAPTCHA:** hCaptcha or Cloudflare Turnstile, declared in `[auth.captcha]`.
  [CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha)
- **OAuth 2.1 server:** beta, all plans, no extra charge. OIDC ID tokens need
  asymmetric signing keys, and the MCP server helper (`withSupabase`) rejects
  legacy HS256 tokens. Client redirect URIs must match exactly. Supabase's
  BYO-MCP guide enables dynamic client registration.
  [Getting started](https://supabase.com/docs/guides/auth/oauth-server/getting-started),
  [MCP authentication](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication),
  [BYO MCP](https://supabase.com/docs/guides/ai-tools/byo-mcp)
- **UI Library blocks** install with the shadcn CLI from the `@supabase`
  registry (`components.json` maps it to `https://supabase.com/ui/r/{name}.json`).
  Checked 2026-09-26 with shadcn 4.21.0 on this repo: the CLI wrote
  `import { cn } from "cn"` in new primitives and added a `cn` npm package,
  and it replaced the pinned `@supabase/supabase-js` with a `^latest` range.
  Fix the imports to `@/lib/utils`, and restore `package.json` and `bun.lock`.
  It also writes an `.env.local` with empty `VITE_SUPABASE_*` entries.
  [Supabase UI Library](https://supabase.com/ui)
- **Redirect URLs** in `additional_redirect_urls` are matched as globs, so
  `https://elaborat.ing/**` allows any path on the site.
  [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls)

## Cloudflare

- **Workers with static assets** is Cloudflare's recommended home for new
  projects, over Pages. SPA fallback must be set explicitly with
  `not_found_handling = "single-page-application"`.
  [Pages](https://developers.cloudflare.com/pages/),
  [React + Vite on Workers](https://developers.cloudflare.com/workers/framework-guides/web-apps/react/)
- **`wrangler.jsonc`** is the recommended config file and should be treated as
  the source of truth. Custom domains are routes with `custom_domain = true`
  and need the domain's DNS on Cloudflare.
  [Configuration](https://developers.cloudflare.com/workers/wrangler/configuration/),
  [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- **Headers** come from `public/_headers` for static assets. Check after deploy
  that the SPA fallback page gets them too.
  [Headers](https://developers.cloudflare.com/workers/static-assets/headers/)
- **Workers Builds** deploys from GitHub on push, keeps its own token, and posts
  preview URLs on pull requests.
  [Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)
- **Static asset requests are free and unlimited.** Requests that run the
  Worker are billed; with `run_worker_first`, matching requests always run it,
  and on the free plan they get a 429 past its limit instead of the asset.
  [Billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
- **`run_worker_first` matches URL paths only** (globs, with `!` to exclude),
  never hosts, so one Worker's asset rules are the same on every domain it
  serves.
  [Assets binding](https://developers.cloudflare.com/workers/static-assets/binding/)

## MCP Apps hosts

OpenAI's Apps SDK documentation could not be reached when this section was
checked, so the ChatGPT entry rests on the spec and OpenAI's example code.
Re-check it against OpenAI's pages linked below.

- **A server declares a view's CSP as lists of origins.** `_meta.ui.csp` goes on
  the `ui://` resource's content in the `resources/read` result (the draft spec
  also reads it from the `resources/list` entry, and the content wins). The
  lists are `connectDomains` (`connect-src`), `resourceDomains` (`script-src`,
  `style-src`, `img-src`, `font-src`, `media-src`), `frameDomains`
  (`frame-src`) and `baseUriDomains` (`base-uri`). There is no field for CSP
  keywords, so a server cannot ask for `'unsafe-eval'`. Hosts must not allow
  undeclared origins, may restrict further, and tell the view what they
  approved in `HostCapabilities.sandbox.csp` when it initializes.
  [Spec, stable 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx),
  [draft](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/draft/apps.mdx)
- **The spec's default policy has no `'unsafe-eval'`.** Without `ui.csp`, a host
  must apply `default-src 'none'; script-src 'self' 'unsafe-inline';
  style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:;
  connect-src 'none'` (the draft adds `object-src 'none'`). That runs inline
  scripts, but not `eval` or `new Function`, which need `'unsafe-eval'`.
- **The default policy blocks font files.** It sets no `font-src`, which falls
  back to `default-src 'none'`, so `@font-face` URLs fail, `data:` ones
  included, and `resourceDomains` takes origins, not schemes. A `FontFace`
  made from an `ArrayBuffer` makes no request and loads (checked in Chromium
  and Firefox under the default policy, 2026-09-27). Hosts may pass their
  own fonts in `hostContext.styles`: `--font-sans` and `--font-mono` among
  `variables`, and `css.fonts` with `@font-face` or `@import` rules.
  [Spec, stable 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
- **A view can nest a `srcdoc` frame under the default policy.** The frame's
  document inherits the view's policy, so inline scripts run in it and `eval`
  does not, and `frame-src` (which falls back to `default-src 'none'`) does
  not stop it, since a `srcdoc` document is not fetched. With
  `sandbox="allow-scripts"` alone it is an opaque origin that cannot reach
  the view. Checked in Chromium and Firefox in the repository's stand-in host
  (`tests/browser/chat-card.spec.ts`), 2026-09-28; not yet checked in Claude
  or ChatGPT themselves.
- **A view can import ES modules from an origin it declares.** With the
  origin in `resourceDomains`, `import()` from the view's inline script, and
  from a nested `srcdoc` frame's (which inherits the policy), loads modules
  from there, and `FontFace` loads font files from there. Module scripts and
  fonts load in CORS mode from an opaque origin (the sandboxed frames send
  `Origin: null`), so the files need `Access-Control-Allow-Origin: *`. A
  blocked import rejects, which the view can catch. Checked in Chromium and
  Firefox in the repository's stand-in host (`tests/browser/chat-card.spec.ts`)
  with the policy the spec says hosts build from the declaration,
  2026-09-28; not yet checked in Claude or ChatGPT themselves.
- **The official SDK assumes views cannot use `eval`.** Its `App` class says
  views "typically run under a strict CSP without `unsafe-eval`", puts Zod in
  jitless mode by default for that reason, and offers `allowUnsafeEval` only
  for hosts known to permit it. The change that added it names VS Code as a
  host enforcing the default policy. The repository's example host allows
  `'unsafe-eval'`, but the repository has no supported host implementation.
  [`AppOptions`](https://github.com/modelcontextprotocol/ext-apps/blob/main/src/app.ts),
  [the change](https://github.com/modelcontextprotocol/ext-apps/commit/9d68315720d021c448f55b57eac1f4395b3472ad),
  [example host](https://github.com/modelcontextprotocol/ext-apps/blob/main/examples/basic-host/serve.ts)
- **Claude** renders each view in a sandboxed iframe (a native WebView on iOS
  and Android) from a `*.claudemcpcontent.com` origin, under "strict Content
  Security Policies". Views declare origins with `_meta.ui.csp`, except that
  `frameDomains` is restricted pending security review. By default the frame
  runs only inline scripts and scripts from its own origin, and
  `resourceDomains` adds origins to `script-src`. Anthropic's documentation
  never mentions `'unsafe-eval'`, so a view cannot count on `eval` or
  `new Function`.
  [Design guidelines](https://claude.com/docs/connectors/building/mcp-apps/design-guidelines),
  [quickstart](https://claude.com/docs/connectors/building/mcp-apps/quickstart),
  [theming](https://claude.com/docs/connectors/building/mcp-apps/transparent-theming),
  [interactive connectors](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude)
- **Claude stores a large tool result as a file.** Where Claude's code
  execution is on, a tool result of more than about 150,000 characters is
  written to its sandbox's files, and the view gets a pointer instead of the
  structured content, so it never shows. The page doesn't say whether `_meta`
  counts, so a show result keeps its `_meta` under `MAX_META_CHARS` (120,000)
  and the view fetches the drawings that didn't fit with `card_embed`. Claude
  Code has its own limit (25,000 tokens by default). (Checked 2026-10-15.)
  [Troubleshoot MCP Apps](https://claude.com/docs/connectors/building/mcp-apps/troubleshooting)
- **ChatGPT links a tool to its view with the standard `_meta.ui.resourceUri`**
  and the `ui/*` bridge; `_meta["openai/outputTemplate"]` is only a
  compatibility alias. OpenAI recommends putting the view on a separate render
  tool rather than on every data tool, since a view on every call re-renders
  too often. (Checked 2026-09-26.)
  [MCP Apps in ChatGPT](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt.md),
  [reference](https://developers.openai.com/plugins/reference.md)
- **ChatGPT** takes the standard `_meta.ui.csp`, which OpenAI's current
  examples declare. Its original Apps SDK format declared the same lists in
  `_meta["openai/widgetCSP"]` (`connect_domains`, `resource_domains`,
  `frame_domains`, and the OpenAI-only `redirect_domains`). Whether ChatGPT's
  frame allows `'unsafe-eval'` is unchecked.
  [OpenAI example](https://github.com/openai/openai-apps-sdk-examples/blob/main/cards_against_ai_server_node/src/server.ts),
  [field mapping](https://github.com/modelcontextprotocol/ext-apps/blob/main/docs/migrate_from_openai_apps.md),
  [MCP Apps in ChatGPT](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt/),
  [security and privacy](https://developers.openai.com/apps-sdk/guides/security-privacy)

- **A view calls the server's tools with `tools/call`** through the host,
  which proxies it when it lists `serverTools` in its capabilities. A tool's
  `_meta.ui.visibility` says who may call it (default `["model", "app"]`;
  hosts must refuse app calls to a tool without `"app"`). ChatGPT also reads
  its older `_meta["openai/widgetAccessible"]` and offers
  `window.openai.callTool`. `ui/update-model-context` gives the model context
  for its next turn without starting one; `ui/message` posts a user message
  and does start one. (Checked 2026-09-27.)
  [Spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx),
  [Apps SDK reference](https://developers.openai.com/apps-sdk/reference),
  [MCP Apps in ChatGPT](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt.md)
- **Data only for the view goes in the tool result's `_meta`.** The spec passes
  `content`, `structuredContent` and `_meta` to the view in
  `ui/notifications/tool-result` and says only `content` is for the model, but
  ChatGPT shows `structuredContent` to the model too and keeps `_meta` from it.
  ChatGPT dropped `_meta` from that notification until a fix in May 2026; it
  also hands it to the view as `window.openai.toolResponseMetadata`. Hosts cache
  a view by its `ui://` URI, so a changed view gets a new URI. (Checked
  2026-09-27.)
  [Spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx),
  [Apps SDK reference](https://developers.openai.com/apps-sdk/reference),
  [the `_meta` fix](https://community.openai.com/t/mcp-apps-ui-notifications-tool-result-missing-meta-in-chatgpt/1375226)

### Hosted checks on 2026-12-02

Claude Desktop for macOS with Fable 5.2 (Low) created a private test project
through the installed connector. Its completed Markdown note card showed its
headings and prose. Its D2 card showed three table boxes and two arrows for a
newly saved D2 file. The workbench had never opened that file, and the project
contained no generated D2 drawing companion. This host can draw that diagram
in the card. A separate saved note displayed all five of its drawing images.
The first tool response contained three SVGs and marked the remaining two
as deferred. Both deferred drawings appeared in the Claude card. Claude also
renamed a box and recolored another through `update_and_show`. The finished
card showed the new label and blue fill. The Projects panel displayed its
external-open fallback. The model separately called `get_file_preview` and
correctly identified three randomized features from a stored drawing PNG.
See [the preview observation](agent-visual-previews.md#remaining-client-and-transport-checks).

ChatGPT in Safari on macOS created a separate private project through its
installed connector. It saved a three-step signup drawing and a two-section
note. The note's headings and prose appeared inside the chat card. A second
note showed three drawings immediately and separate links for its two
deferred drawings. Both links became drawing images in the same card.
ChatGPT then added a fourth signup step with `draw` and updated the saved
diagram. A separate connector read confirmed the renamed first box and blue
fourth box in revision 7. ChatGPT appended the Rollout and Review sections to
the note in two calls. Both headings were present in the saved revision 9.

ChatGPT opened the project panel at each of two requested file URLs. Both
frames loaded the app and showed its own sign-in screen. The app checks the
panel pass after sign-in, so these observations establish frame loading.
Checking a second pass still requires a signed-in session inside the panel.

After the private ChatGPT connector refreshed its tools, ChatGPT also
identified the shape, color and position in a separate stored drawing
through `get_file_preview`. It inspected the returned image attachment on
its second call. See [the blind preview checks](agent-visual-previews.md#remaining-client-and-transport-checks).

On the connected iPhone, Claude 1.261123.51 opened the same synthetic
conversation. Its accessibility tree showed the signup drawing as an image
within the screen bounds. Three scrolls through the gallery exposed all five
drawings as on-screen images, including the two deferred by the first tool
response. A separate `show_file` request on this phone opened the original
D2 source as an on-screen diagram image. The card showed the SQL table's
`post_id`, `created_at` and `timestamp` labels. The project still had no
generated drawing companion. ChatGPT 1.2026.321 opened its own synthetic
conversation. On-device text recognition found the exact note path and its Rollout and Review
headings. These observations cover reopening saved conversations on a phone.
Both phone models also identified a fresh drawing from its stored preview.
See the [blind preview observations](agent-visual-previews.md#remaining-client-and-transport-checks).

After deployment, fresh Claude Desktop and ChatGPT Safari conversations each
created one five-section note. Both cards displayed the first and last
headings, and separate connector reads confirmed each save. The Claude
`create_and_show` card reported one partial input at 57 ms and settled at
913 ms. Two ChatGPT card instances reported on its one save. Both received
zero partials and settled at 294 and 295 ms. These production measurements
are scoped to the synthetic accounts and the corresponding save windows.

Both native iPhone apps also created a drawing, updated its color and label,
and wrote a note through their real connectors. Independent reads of each
project found the orange square, purple circle, connector and updated
label in the saved drawing. Each note contained a title and five sections,
including the requested closing heading. In these iPhone sessions two
ChatGPT `create_and_show` receipts recorded zero partials and settled at
58 and 1,078 ms. One Claude `create_and_show` receipt recorded zero
partials and settled at 72 ms. No `update_and_show` receipt appeared in
either interval. The saved drawing revisions independently confirm both
updates. A count of receipts does not identify which saved file a card
displayed.

## Browser isolation

- **Chrome's Site Isolation groups processes by site** (scheme plus registrable
  domain), not origin, so subdomains can share a process. Coverage is full on
  desktop Chrome and partial on Android. Google's guidance puts untrusted
  active content on a separate registrable domain.
  [Same-site and same-origin](https://web.dev/articles/same-site-same-origin),
  [securely hosting user data](https://web.dev/articles/securely-hosting-user-data)
- **Desktop Chrome puts a frame sandboxed without `allow-same-origin` in a
  process apart from its parent** (since 127.0.6483.0), `srcdoc` included,
  even when it is same-site; Chrome on Android does only when the parent uses
  its partial site isolation.
  [Process model and site isolation](https://chromium.googlesource.com/chromium/src/+/main/docs/process_model_and_site_isolation.md)
- **Firefox's site isolation (Fission) gives cross-site frames processes of
  their own**; a `srcdoc` frame belongs to its parent's site.
  [Site isolation in Firefox](https://blog.mozilla.org/security/2021/05/18/introducing-site-isolation-in-firefox/)
