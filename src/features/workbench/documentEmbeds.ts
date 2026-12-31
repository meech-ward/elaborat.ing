import { isDocumentPath } from "../document/documentPaths";
import { MAX_DOCUMENT_EMBED_DEPTH, type DocumentEmbedHost, type DocumentEmbedState } from "../rendered/documentEmbeds";
import type { OpenTab, TabFile } from "./tabs";

export interface EmbeddedDocumentView {
  id: string;
  owner: string;
  ownerSession?: string;
  visible?: boolean;
  active?: boolean;
  path: string;
  ancestors: readonly string[];
  frame: Window;
  frameScriptUrl?: string;
  onState: (state: DocumentEmbedState) => void;
}

export interface EmbeddedDocumentSession {
  save: () => Promise<boolean>;
  run: () => void;
  /** The buffer now; `pending` is true from the moment a rendered edit starts. */
  sourceSnapshot?: () => {text: string; pending: boolean};
  /** While its text is live: whether something typed here is not on the server. */
  live?: () => { unsaved: boolean };
  exportSnapshot?: (signal?: AbortSignal) => Promise<import('../rendered/protocol').StaticIsland[]> | null;
}

type PooledFile = TabFile & { generation?: number; replacementEpoch: number };
interface EmbedSnapshot {
  files: readonly PooledFile[];
  views: readonly EmbeddedDocumentView[];
}

const LET_GO_AFTER_MS = 2_000;

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * The trusted project's registry. A path has one editing session even when it
 * appears in several frames or opens as a tab. Only expanded, source-declared
 * references reach attach; no file contents or storage API enter an iframe.
 */
export class DocumentEmbedSessions {
  private files = new Map<string, PooledFile>();
  private views = new Map<string, EmbeddedDocumentView>();
  private hosts = new Map<string, DocumentEmbedHost>();
  private activeRenderers = new Map<string, boolean>();
  private visibleTabs = new Map<string, OpenTab>();
  private states = new Map<string, DocumentEmbedState>();
  private sessions = new Map<string, EmbeddedDocumentSession>();
  private loading = new Map<string, Promise<void>>();
  private epochs = new Map<string, number>();
  private listeners = new Set<() => void>();
  private stateListeners = new Set<() => void>();
  private current: EmbedSnapshot = { files: [], views: [] };

  constructor(
    private readonly read: (path: string) => Promise<TabFile>,
    private open: (path: string) => void = () => {},
  ) {}

  setOpen(open: (path: string) => void): void { this.open = open; }

  snapshot = (): EmbedSnapshot => this.current;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private changed(): void {
    this.current = { files: [...this.files.values()], views: [...this.views.values()] };
    for (const listener of this.listeners) listener();
    this.statesChanged();
  }

  /**
   * Called when a file's published state, or which views embed which file,
   * changes. Read what you need with `dirty` or `descendantsDirty` through
   * useSyncExternalStore, so only a change in that answer renders again: the
   * files and views snapshot stays the same, and nothing that renders it does.
   */
  subscribeStates = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };
  private statesChanged(): void {
    for (const listener of this.stateListeners) listener();
  }

  /** Open tabs join the pool without replacing an existing draft or history. */
  retainTabs(tabs: readonly OpenTab[]): void {
    let changed = false;
    const visible = new Map<string, OpenTab>();
    for (const tab of tabs) {
      if (!isDocumentPath(tab.path)) continue;
      visible.set(tab.path, tab);
      const existing = this.files.get(tab.path);
      const previous = this.visibleTabs.get(tab.path);
      // Opening a normal tab joins the live session. Explicit generation
      // transitions are document replacements (an assistant edit or a move's
      // rewritten source), even if a newly opened tab reuses an old number.
      const replacement = existing && tab.generation !== undefined &&
        (!previous || previous.generation !== tab.generation);
      if (existing && !replacement) continue;
      this.files.set(tab.path, { ...tab, replacementEpoch: existing ? existing.replacementEpoch + 1 : 0 });
      if (existing) this.states.delete(tab.path);
      changed = true;
    }
    this.visibleTabs = visible;
    if (changed) this.changed();
  }

  host(owner: string): DocumentEmbedHost {
    let host = this.hosts.get(owner);
    if (host) return host;
    host = {
      attach: request => {
        const visible = request.visible !== false;
        const ownerActive = request.ownerSession === undefined || this.activeRenderers.get(`${owner}\0${request.ownerSession}`) !== false;
        const view: EmbeddedDocumentView = { ...request, owner, visible, active: visible && ownerActive };
        if (!isDocumentPath(request.path)
          || request.ancestors.length < 2 || request.ancestors.length > MAX_DOCUMENT_EMBED_DEPTH
          || request.ancestors.at(-2) !== owner || request.ancestors.at(-1) !== request.path
          || new Set(request.ancestors).size !== request.ancestors.length) {
          request.onState({ error: "Choose a Markdown or MDX document in this project without a circular reference.", pending: false });
          return () => {};
        }
        if (this.views.size >= 64) {
          request.onState({ error: "Too many embedded documents are open. Remove another reference or reopen the project before opening this one.", pending: false });
          return () => {};
        }
        if (this.views.has(request.id)) {
          request.onState({ error: "This embedded document is already attached.", pending: false });
          return () => {};
        }
        this.views.set(request.id, view);
        const state = this.states.get(request.path);
        request.onState(state ?? { pending: !this.files.has(request.path), error: null });
        this.changed();
        void this.load(request.path);
        return () => {
          if (this.views.get(request.id) !== view) return;
          this.views.delete(request.id);
          this.changed();
          this.letGo(request.path);
        };
      },
      setActive: (session, active) => {
        const key = `${owner}\0${session}`;
        if (this.activeRenderers.get(key) === active) return;
        this.activeRenderers.set(key, active);
        let changed = false;
        for (const view of this.views.values()) {
          if (view.owner !== owner || view.ownerSession !== session) continue;
          const next = active && view.visible !== false;
          if (view.active !== next) {view.active = next;changed = true;}
        }
        if (changed) this.changed();
      },
      setVisible: (id, visible) => {
        const view = this.views.get(id);
        if (!view || view.owner !== owner) return;
        const active = visible && (view.ownerSession === undefined || this.activeRenderers.get(`${owner}\0${view.ownerSession}`) !== false);
        if (view.visible === visible && view.active === active) return;
        view.visible = visible;
        view.active = active;
        this.changed();
      },
      action: (id, action) => {
        const view = this.views.get(id);
        if (!view || view.owner !== owner) return;
        if (action === "open") this.open(view.path);
        else if (action === "run") this.sessions.get(view.path)?.run();
        else void this.saveTree(view.path).then(failures => {
          if (failures.length) view.onState({ error: failures.join(" "), pending: false });
        });
      },
    };
    this.hosts.set(owner, host);
    return host;
  }

  private async load(path: string): Promise<void> {
    if (this.files.has(path)) return;
    const pending = this.loading.get(path);
    if (pending) return pending;
    const epoch = this.epochs.get(path) ?? 0;
    const load = (async () => {
      try {
        if (this.files.size >= 128) throw new Error("Too many documents are open. Close and reopen the project before expanding more.");
        const file = await this.read(path);
        // A tab may have opened while the read was in flight. Its canonical
        // session, including unsaved edits, wins over this initial copy.
        if ((this.epochs.get(path) ?? 0) === epoch && !this.files.has(path)) {
          this.files.set(path, { ...file, replacementEpoch: 0 });
          this.changed();
        }
      } catch (error) {
        if ((this.epochs.get(path) ?? 0) === epoch) this.publish(path, { error: `Cannot open ${path}: ${message(error)}`, pending: false });
      }
    })();
    this.loading.set(path, load);
    try { await load; } finally { this.loading.delete(path); }
  }

  register(path: string, session: EmbeddedDocumentSession): () => void {
    this.sessions.set(path, session);
    return () => { if (this.sessions.get(path) === session) this.sessions.delete(path); };
  }

  /**
   * A live note that nothing shows any more is left, with what was typed in it
   * on its way: it does not have to stay open to keep it. A view that comes
   * right back, as when its frame is drawn again, finds it as it was.
   */
  private letGo(path: string): void {
    const unseen = () => !this.isEmbedded(path) && !this.visibleTabs.has(path) && this.sessions.get(path)?.live !== undefined;
    if (unseen()) setTimeout(() => { if (unseen()) this.forget(path); }, LET_GO_AFTER_MS);
  }

  /** Capture live editor buffers together, including collapsed retained notes. */
  exportSources(): Map<string, string> {
    const sources = new Map<string, string>();
    for (const [path, session] of this.sessions) {
      const snapshot = session.sourceSnapshot?.();
      if (!snapshot) continue;
      if (snapshot.pending) throw new Error(`${path} has an edit in progress. Finish that edit before exporting.`);
      sources.set(path, snapshot.text);
    }
    return sources;
  }

  exportSnapshot(path: string, source: string, signal?: AbortSignal): Promise<import('../rendered/protocol').StaticIsland[]> | null {
    const session = this.sessions.get(path);
    const snapshot = session?.sourceSnapshot?.();
    if (!snapshot || snapshot.pending || snapshot.text !== source) return null;
    return session?.exportSnapshot?.(signal) ?? null;
  }

  publish(path: string, state: DocumentEmbedState): void {
    const previous = this.states.get(path);
    if (previous && JSON.stringify(previous) === JSON.stringify(state)) return;
    this.states.set(path, state);
    for (const view of this.views.values()) if (view.path === path) view.onState(state);
    this.statesChanged();
  }

  /** Unsaved, or an edit or save under way, including an edit just begun that its published state does not show yet. */
  private busy(path: string): boolean {
    const state = this.states.get(path);
    const session = this.sessions.get(path);
    return Boolean(state?.dirty || state?.pending || session?.sourceSnapshot?.().pending || session?.live?.().unsaved);
  }

  replacementEpoch(path: string): number { return this.files.get(path)?.replacementEpoch ?? 0; }

  /** A newly opened tab takes the live session's status, never its stale initial read. */
  dirty(path: string): boolean | undefined {
    const state = this.states.get(path);
    return state ? Boolean(state.dirty || state.pending || this.descendantsDirty(path)) : undefined;
  }

  isEmbedded(path: string): boolean {
    return [...this.views.values()].some(view => view.path === path);
  }

  /** A normal tab can close while its shared embedded draft remains open. */
  forget(path: string): void {
    this.epochs.set(path, (this.epochs.get(path) ?? 0) + 1);
    this.files.delete(path);
    this.states.delete(path);
    for (const view of this.views.values()) {
      if (view.path === path) view.onState({ error: `${path} is not in this project.`, pending: false, readOnly: true });
    }
    this.changed();
  }

  /** Its saved copy was moved or deleted elsewhere: its session goes on as a file not saved yet. */
  becomeUnsaved(path: string): void {
    const file = this.files.get(path);
    if (!file) return;
    this.files.set(path, { ...file, revision: null, savedContent: null });
    this.changed();
  }

  /** Clean sessions whose files moved or disappeared stop serving stale bytes. */
  reconcilePaths(paths: readonly string[]): void {
    const available = new Set(paths);
    for (const file of this.files.values()) {
      if (file.revision !== null && !available.has(file.path) && !this.busy(file.path)) this.forget(file.path);
    }
  }

  /** Files without tabs still participate in move, delete and leave guards. */
  operationTabs(tabs: readonly OpenTab[]): OpenTab[] {
    const paths = new Set(tabs.map(tab => tab.path));
    return [...tabs, ...this.current.files.filter(file => !paths.has(file.path)).map(file => ({ ...file, dirty: Boolean(this.states.get(file.path)?.dirty) }))];
  }

  descendantsDirty(path: string): boolean {
    const visited = new Set([path]);
    const visit = (current: string): boolean => {
      for (const view of this.views.values()) {
        if (view.owner !== current || visited.has(view.path)) continue;
        visited.add(view.path);
        const state = this.states.get(view.path);
        if (state?.dirty || state?.pending || visit(view.path)) return true;
      }
      return false;
    };
    return visit(path);
  }

  /** Children before their parents, including a document only once across shared views. */
  treePaths(path: string, includeRoot = true): string[] {
    const ordered: string[] = [];
    const visited = new Set<string>();
    const visit = (current: string) => {
      if (visited.has(current)) return;
      visited.add(current);
      for (const view of this.views.values()) if (view.owner === current) visit(view.path);
      if (current !== path || includeRoot) ordered.push(current);
    };
    visit(path);
    return ordered;
  }

  /** Save each loaded descendant once, then its parent, through normal saves. */
  async saveTree(path: string, includeRoot = true): Promise<string[]> {
    const failures: string[] = [];
    for (const current of this.treePaths(path, includeRoot)) {
      // A save of a live note also makes a version of what has arrived already.
      if (!this.busy(current) && !this.sessions.get(current)?.live) continue;
      try {
        const session = this.sessions.get(current);
        if (!session || !await session.save()) failures.push(`Could not save ${current}. Open it separately to review its changes.`);
      } catch (error) { failures.push(`Could not save ${current}: ${message(error)}`); }
    }
    return failures;
  }
}
