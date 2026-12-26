# Product

elaborat.ing is a documents-and-diagrams workspace for people who like Markdown,
and for the AI agents they work with. It is open source (MIT). This page
describes what it is being built to do; see the [roadmap](roadmap.md) for
what exists so far. When it launches, anyone will be able to run their own copy
on a free Supabase project, or sign up on the hosted instance at
https://elaborat.ing.

## Who it is for

Developer first, friendly for everyone.

- **Code surfaces are developer-grade and never dumbed down.** Source editing
  uses Monaco. D2 diagram code and MDX components get full editor support.
  Limiting these is frustrating, so we don't.
- **Everything else works for non-developers.** The rendered document, drawings,
  sharing and comments must be usable by someone who has never seen Markdown.
  A developer should be able to share a project with a coworker who isn't one,
  or ask them for one.
- **What the person expects to see decides a close call.** When a choice
  trades what they see against download size or effort, they win: someone who
  asks an agent for a diagram expects to see it in the chat, so the chat card
  lays out D2 diagrams itself, though that downloads about 6 MB the first time.
- **Load what is needed and show it as soon as it is ready.** The shell paints
  first, then requested content and each ready asset should appear without
  waiting for unrelated files or offline preparation. Heavy editors and
  engines load for the view or action that needs them. Requested project files
  open ahead of offline preparation, and visible previews publish each ready
  asset. The contracts and measured limits are in
  [Progressive loading](progressive-loading.md). App pages render in the browser; stored drawing previews prepare
  independently in the background. `bun run check:bundle` checks initial download size, not useful
  content readiness.

## What it does

- **Notes** in Markdown and MDX, with a source view (Monaco) and an editable
  rendered view. Rendered edits are precise source edits, never a second
  document model.
- **Custom MDX components** that anyone, or any agent, can write inside a
  project, with docs and an agent skill for building them. They run isolated
  (see [architecture](architecture.md#component-isolation)).
- **Embedded documents** in MDX notes, with collapsible Markdown or MDX child
  files that stay editable inline and share their draft and undo history with
  normal tabs. See [embedded documents](embedded-documents.md).
- **Images** as private project files, reusable in notes and copied into
  drawings, with offline access and portable exports. Import URLs explicitly;
  documents retain their network isolation. See [image support](images.md).
- **Drawings** as native Excalidraw canvases, embeddable in notes, exportable
  to PNG and SVG.
- **Diagrams** written in D2 code, laid out automatically into an editable
  native canvas. Manual canvas edits survive regeneration.
- **Projects** that hold files and folders. Each user has their own projects,
  invisible to everyone else unless shared.
- **Personal project categories**, such as Video scripts or Work, which can
  hold other categories, with a category overview and filters. A project can be
  in several categories;
  project sharing stays independent. See [project categories](project-categories.md).
- **No lock-in.** Any project downloads as a .zip of its files, exactly as
  saved, and a .zip or a folder imports as a new project.
- **Document exports**, generated in the browser from a note with its embedded
  documents, images and drawings: [Notion ZIP](notion-export.md) or
  [Google Docs DOCX](google-docs-export.md). Unlisted note readers can export
  the shared content without signing in.
- **Offline drafts.** Edits live in the browser until saved. Saves are
  revision-checked, and conflicts are recovered visibly, never overwritten.
  Typing in one note together is [being built](live-notes.md) and not in the
  editor yet.
- **Search** across every project a user can read, keyword and semantic
  (hybrid search).
- **An assistant on your own ChatGPT plan** (local runs for now). It writes
  notes, drawings and diagrams in the open project, and shows each change in
  the file for you to save or discard. The app pays for no inference; the
  assistant uses the person's own ChatGPT plan (Plus or Pro).
- **Agents over MCP.** A user connects Claude, ChatGPT or any MCP client to
  their account with OAuth. The agent then works on their documents and
  diagrams as them, in the same back-and-forth a person would have with a
  collaborator.

## Agents

- **Access is the user's own.** An agent acts as the signed-in user, limited by
  the same database rules.
- **Agents can do everything except permanently delete.** Agents archive and
  unarchive. Only a person, signed in to the app, can permanently delete.
  This is enforced in the database, not only by leaving out a tool.
- **Risky tools ask first.** Sharing and archiving are marked destructive with
  the standard MCP annotation, so clients confirm with the user.
- **A drawing first.** Asked to draw, sketch or diagram something, an agent
  makes an Excalidraw drawing. It writes D2 only when the person asks for D2,
  or for a diagram that has to be laid out from code: database tables and
  their relationships, a sequence diagram, or a graph of dozens of connected
  parts. The tool descriptions and the plugin's skills teach this.
- **Agents can show, not just tell.** Inside Claude or ChatGPT (MCP Apps), an
  agent can display a read-only rendered document with its drawings, or a
  single drawing, with a link to open it in the app. It can also show a
  rendered preview of a component it is drafting, before saving it.
- **Agents can inspect drawings.** Committed
  Excalidraw and D2 snapshots prepare a private PNG in the background.
  An explicit visual read returns that exact current image to the model, or
  says it is preparing, without request-time browser work. Crops use the
  stored image's resolution. Native rendering, background storage and delivery
  are locally verified, and hosted saves prepare and replace stored PNGs.
  Host-specific MCP image delivery checks remain separate. See the
  [scope](agent-visual-previews.md). Full note/MDX capture is separate.
- **Users can see and revoke connected agents.**

## Sharing and comments

- **Project invitations** share the whole project. References between notes,
  drawings and diagrams live inside a project.
- **Unlisted file links** let anyone with the link read one saved file and
  the embedded content needed to render it, without an account. Owners can
  replace or disable links. Posting to the link's separate discussion asks
  the visitor to sign in, without granting project membership. Private project
  comments stay private. Owners and their agents can review link threads in
  the project, including retired links. Agent answers to link feedback stay
  private to the owner. A link opens with the reading settings its owner chose,
  and each reader can change them for themselves. See
  [unlisted file sharing](file-sharing.md).
- **Roles:** viewer (the default), commenter, editor, plus the owner. The
  owner can hand the project to a member who has accepted it, whatever their
  role: that person becomes the owner, with permanent delete, and the old
  owner stays on as an editor. Only people do this, never agents.
- **Editing is one person at a time.** Two editors cannot silently overwrite
  each other: the second save gets a conflict and recovery. Before sharing as
  editor, the app warns that real-time co-editing is not supported.
  Real-time co-editing is a possible future feature, and nothing should block it.
- **Project sharing is an invitation.** Nothing appears in someone's account until
  they accept, and only they can accept, never their agent. Anyone can leave a
  project shared with them.
- **Invites by email**, including people without an account yet.
- **Comments** on a whole document, a section (heading), a text selection, or a
  drawing element. Comments stay attached as the document changes, and show as
  detached, with their original quote, if their text is gone. Viewers can read
  comments; commenters, editors and the owner can write them.
- **Ask an agent** about any open project thread, whoever started it, with an
  optional private instruction. Each person's request goes only to their own
  agents. Owners can also ask about link feedback without posting the agent's
  answer publicly.

## Accounts

- **Sign-in:** email and password, magic link, one-time code, passkeys, GitHub,
  Google, and phone codes. "Sign in with ChatGPT" gets added once OpenAI gives
  elaborat.ing a client (a limited trial for selected partners). There is no
  "Sign in with Claude" for other apps. Connecting an agent, and using your
  ChatGPT plan for the assistant, are separate from signing in, and work with
  any sign-in method.
- **Hosted limits are generous and exist only to stop abuse.** Nobody should
  notice them in normal use.

## Self-hosting

"Self-hosting" here means running your own copy on your own Supabase Cloud
project: create a free project, apply this repo's Supabase configuration, and
deploy the static frontend anywhere. The hosted instance is the same code with
a custom domain. Self-hosted Supabase (running Supabase itself in Docker) isn't
a target yet.
