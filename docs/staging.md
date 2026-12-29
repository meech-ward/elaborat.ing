# Staging

Staging has its own backend and public address:

| Environment | App | Supabase |
| --- | --- | --- |
| Production | https://elaborat.ing | `njxjkmtvconypwujbiur` |
| Staging | https://staging.elaborat.ing | `diehkqivgxcqhhexzcwa` |

`elaborating-staging` is in the Free **DevRel** organization, not DevRel Pro.
It uses the repository's migrations and private image bucket. Accounts and
documents are separate from production. Public signup is disabled. An
administrator creates staging accounts in Supabase with an email and password.

The original https://elaborating-staging.sam-da1.workers.dev address remains
available for existing browser-local drafts and pending suggestions. The new
domain has its own browser storage, so sign in there to open saved projects.
Save or export unsaved work on the original address before switching. Both
addresses use the same staging backend and account restrictions.

## Accounts

In the [staging Supabase project](https://supabase.com/dashboard/project/diehkqivgxcqhhexzcwa/auth/users),
open **Authentication > Users > Add user > Create new user**. Set an email and
password and confirm the email when creating the account. Existing users can
continue signing in with their password. Account creation through the app,
including project invitations to people without an account, is disabled.
Sharing with existing staging accounts still works.

The staging Auth overlay sets global `auth.enable_signup = false` while
keeping `auth.email.enabled = true`, which keeps the email sign-in
provider available. The share function receives
`ELABORATING_ALLOW_NEW_USER_INVITATIONS=false`. The public
`VITE_SIGNUPS_DISABLED=1` build setting removes registration prompts and shows
an administrator message at `/sign-up`; Supabase enforces the restriction even
for direct API requests. These settings are reapplied on deployment.

## Local testing

```bash
bun install --frozen-lockfile
bun run dev:staging
```

Open http://localhost:5174. This uses the public connection in
`env/staging/.env.staging`. The launcher prevents inherited root dotenv values
from selecting the production backend and writes builds to `dist-staging/`.
`bun run build:staging` and `bun run preview:staging` test the built site.

The ordinary `bun run dev` command uses root `.env.local` on port 5173.
This workspace's ignored `.env.local` is connected to production as requested,
so that local app can open your existing work. Saves there affect your real
documents. Both local servers can run together on their different ports.

A signed-in project owner, editor or commenter can propose changes to a
saved note. The staging database keeps those proposals across devices. An
owner or editor can accept them into the saved note. In the signed-out
workspace, suggestions and decisions stay on the device.

## GitHub deployment

A push to `staging` starts CI. Desktop and phone browser tests, the database
upgrade tests, function checks, bundle budgets and applicable native builds
must pass. CI then deploys the commit if it is still the staging branch tip. Backend deployment applies committed migrations, configures
the private image bucket and staging Auth, then publishes a separate Worker.
There is no automatic merge or promotion to `main`. Merge a reviewed change
into `main` when ready to use the existing production release process.

The GitHub `staging` environment permits deployments from the `staging`
branch only. Its public variables are:

- `STAGING_SUPABASE_PROJECT_ID`
- `STAGING_SUPABASE_PUBLISHABLE_KEY`
- `STAGING_APP_ORIGIN`

Its secrets are:

- `STAGING_SUPABASE_ACCESS_TOKEN`: a personal access token scoped to this
  staging project.
- `STAGING_SUPABASE_DB_PASSWORD`: the staging database password.
- `STAGING_SUPABASE_SECRET_KEY`: the staging secret API key used for Vault
  workers and bucket provisioning.

The workflow reuses the repository's Cloudflare account and Workers deployment
token. `wrangler.jsonc` explicitly selects a separate Worker, output directory
and the single `staging.elaborat.ing` custom-domain route for `--env staging`.
The legacy Workers address is retained; deployment preview URLs are disabled.
The GitHub `STAGING_APP_ORIGIN` variable must be `https://staging.elaborat.ing`,
matching the committed public config and Supabase callback URLs.

Create the Supabase access token in
[account token settings](https://supabase.com/dashboard/account/tokens), limited
to project `diehkqivgxcqhhexzcwa`. It needs Edge Functions and Edge Function
Secrets read/write, Connection Pooling read, Project Settings and Auth Config
read/write, Add-ons read, and read access to Database Config, Database, SSL
Enforcement, Network Restrictions, Data API Config, Realtime Config and Storage
Config. Store its value directly as `STAGING_SUPABASE_ACCESS_TOKEN` in the
[GitHub staging environment](https://github.com/meech-ward/elaborat.ing/settings/environments).
No token belongs in a dotenv file or a commit. The combined staging token is
scoped to one disposable environment; production retains its separate tokens.

For a manual deployment from an authenticated shell, supply the same six
`STAGING_*` values through the process environment and run
`bun run deploy:staging`. The helper rejects missing credentials, production
targets and destinations that differ from committed staging configuration
before any hosted writes. It never runs `supabase link`.

## Current limits

Staging tests browser notes, drawings, MDX, comments, files, images, search and live editing.
The staging deployment includes the live-notes function. After the Worker
ships it initializes the staging live switch if missing. It preserves an
existing off switch or owner list. See [live notes](live-notes.md) for the
switch and for testing a shared project with two staging accounts.
It uses the supported inline component preview frame rather than the production
sandbox domain. MCP, chat cards, agent callbacks and event webhook delivery are
not deployed here yet.

Production SMTP, social sign-in and passkeys are not configured in staging.
Create confirmed password accounts manually. Magic links and password reset
depend on Supabase's [default sender restrictions](https://supabase.com/docs/guides/auth/auth-smtp).
Use password sign-in for this testing environment. The website remains
publicly viewable, including its browser-only local workspace; hosted accounts
are restricted to administrator-created users.

Free projects can [pause when inactive](https://supabase.com/docs/guides/platform/free-project-pausing). Resume the staging project from its
[Supabase dashboard](https://supabase.com/dashboard/project/diehkqivgxcqhhexzcwa)
if it has paused. Staging data is independent and is not copied or promoted to
production during a code release.
