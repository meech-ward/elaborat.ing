# Project categories

Design and implementation of personal organization of projects. Categories
can be inside each other.

## Behavior

- Home shows the top-level categories as cards, such as **Videos**, plus
  **All projects** and **Uncategorized**. With no categories yet, the project
  grid remains available beside **New category**.
- A category can hold other categories, up to five levels: Videos, Shorts,
  Supabase, then a project. Its page shows the categories directly inside it,
  then its own projects, with links back up above its name. The address holds
  only the category's id, so reload, browser Back and a later move keep it
  working. Invitations remain independent; archived projects have their own
  subsection.
- A card counts the categories directly inside and the different projects at
  every level. A project is listed only where it was placed. Uncategorized
  holds projects in no active category at any level.
- **New category** on a category's page creates inside it. **Move category**
  puts one, with everything in it, inside another or at the top level.
- A project may belong to several categories. **Categories…** on its menu
  changes those choices; **Add projects** inside a category selects readable
  projects without downloading their files.
- Categories are personal. Owners, editors, commenters and viewers can
  organize the projects they can read, including archived projects. These
  choices do not change another person's home page or project access.
- A project created on a category's page joins that category. A category holds
  only projects the server has, so the project is sent there and added before
  it opens, which needs a connection. If it cannot be added, the project is kept
  under Uncategorized and the page says why. Projects created anywhere else
  start Uncategorized and can then be added to categories. Importing remains a
  global action outside a specific category.
- Categories can be created, renamed, moved, archived and restored. Archiving
  keeps the assignments and every project. An assignment to an archived
  category does not exclude a project from Uncategorized. Restoring brings
  those assignments back.
- Archiving a category archives the active ones inside it at the same moment,
  and restoring it brings back exactly those. One archived by itself before
  stays archived. Until the outermost archived category is restored, what is
  inside it cannot be renamed, moved, restored or assigned, so a restore never
  finds a name taken inside.
- The chat panel can browse the same categories; management remains on the
  full site, following the existing project-menu policy.
- Changes require a connection. The last successful account-scoped category
  snapshot is cached separately for offline browsing. Counts and project
  cards use the projects available in the current library, including the
  projects on this device when offline. Storage failure does not undo a
  successful server change.

## Data and access

Two new tables hold categories and their project associations. Category ids
are stable, client-chosen UUIDs. Names are trimmed and normalized, at most
160 characters, and unique ignoring case among the active categories in the
same place. Limits allow 128 active categories, 1,000 including archived ones,
at most five levels, archived ones included, and 10,000 included project
assignments in each category.

`parent_id` is null at the top. Its foreign key includes the owner, so a
category is only ever inside one of the same person's. Category writes by one
person run one after another, because each first locks that person's change
counter. Two crossing moves therefore cannot make a loop: the second checks
the tree the first one left.

Only the owning account can read a category or change it. Association reads
also check current project access, so pending invitations and revoked access
expose no project ids or counts. Writes use the repository's existing private
checked function and public invoker wrapper pattern, with explicit grants,
RLS and pgTAP coverage. No category operation raises a project content
revision, changes its timestamps, moves its files or grants membership.

`list_project_categories` returns categories, including archived ones, with
their `parent_id` and readable `project_ids`. Separate RPCs create, rename,
move, archive/restore and change membership. `set_project_categories` replaces
a project's active category assignments in one transaction after validating the
whole request. Archived assignments remain. Repeating an unchanged mutation
does not raise the category revision. There is no permanent category deletion
API.

`project_ids` holds direct assignments only, and clients add up what is inside.
An app from before nesting sends back every category it sees a project in, so a
list that repeated projects upwards would turn into real assignments.

The browser keeps this metadata outside the legacy project IndexedDB rows.
Those rows are validated strictly by already-open older clients; organization
does not require changing their storage contract or file sync ledger. Each
category RPC binds its session to the intended account with the SDK's
[request header modifier](https://supabase.com/docs/reference/javascript/using-modifiers-setheader),
so a queued request cannot use a later account's session. Tokens stay in memory. Cache keys
include both the backend and account, and account deletion removes the cache.

An app from before nesting shows one flat list and can change neither the
place of a category nor what it does not show. A restore from one brings back
only the category it names, because it never learns what else came back, and
saving a project's categories without those would take the project out of
them. This app and the agent tool ask for the rest with `with_contents`.

The saved browser copy has a version in its key. The version from before
nesting is read when there is nothing newer and is never written, because two
versions sharing one key answer each other's changes without end.

Agents receive matching category tools. Existing project read/save responses
and portable project exports retain their current contracts; personal
organization is separate from project contents.

## Future shared groups

These categories do not create organizations or inherited permissions. A
later shared-group feature needs explicit membership, invitations and rules
for each project owner's authority. A personal category may contain projects
its owner can only view, so sharing it must never grant access to those
projects automatically. Stable category ids and separate associations leave
room for that design without changing project files.

## Verification

1. Generate the migration from the declared schema with the pinned CLI.
   Run pgTAP on a throwaway local stack for account isolation, role access,
   pending/revoked visibility, archive/restore, atomic changes, stable retries,
   limits and unchanged project revisions.
2. Validate RPC responses, cached data, account switching, stale async work,
   connection errors and unavailable browser storage with focused tests.
3. Exercise category browsing, assignment, rename, archive/restore, Back and
   reload, offline browsing, phone layouts, keyboard controls and accessibility
   in Chromium and Firefox. Preserve the no-category home, invitations,
   existing project actions and chat-panel restrictions.
4. Run build, typecheck, lint, unit and Edge Function tests, card freshness and
   the first-paint bundle checks. Wait for CI and automatic deployment, then
   verify the hosted category flow without touching existing user projects.

## Implementation checks

The implementation passed 949 database tests on a clean throwaway stack,
including 114 category cases, with no schema regeneration drift or advisor
warnings. The application passed 1,428 unit tests and 100 relevant browser
journeys across Chromium and Firefox, including the 24 category journeys.
All 188 MCP tests passed. Production builds, typecheck, lint, card freshness
and first-paint bundle budgets passed. Hosted verification follows the
automatic deployment gate.

Categories inside categories passed 1,505 database tests on a clean throwaway
stack, with no schema regeneration drift or new advisor findings. Two
connections moving two categories into each other at the same time ran 200
rounds: one move won every time and the other was refused. Without the lock on
the change counter the same script fails. The 27 category journeys passed in
Chromium and Firefox, two of them also as an iPhone and an Android phone, with
211 MCP tests.
