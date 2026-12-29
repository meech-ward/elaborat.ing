// A test-only page: the real rendered editor over an in-memory document, the
// way the workbench will mount it, but with no storage. `window.renderedHarness`
// loads a note, reads back its source, delivers diagram and image pixels and
// sets the appearance; edits go through the frame's own UI.
import "../../../src/index.css"
import { StrictMode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react"
import { createRoot } from "react-dom/client"
import { AppearanceProvider, useAppearance } from "../../../src/features/appearance/index.ts"
import type { ColorScheme, ThemeName } from "../../../src/features/appearance/tokens.ts"
import type { DocumentSnapshot } from "../../../src/features/document/index.ts"
import { RenderedEditor } from "../../../src/features/rendered/index.ts"
import { createDocumentStore } from "../../../src/lib/documentStore.ts"
import type { DocumentEmbedHost } from '../../../src/features/rendered/documentEmbeds.ts'
import type { ImagePreview } from "../../../src/features/images/transport.ts"
import { LiveView } from "../../../src/features/collaboration/liveView.ts"
import { createTestTextStore, type TestTextStore } from "../../../src/features/collaboration/testTextStore.ts"
import type { TextChange } from "../../../shared/text-merge.ts"
import { useComponentEnvironment } from "../../../src/features/document/useComponentEnvironment.ts"

// `?sandbox=<origin>` loads the frame's page from that origin (tests/browser/sandbox-server.ts).
const sandboxOrigin = new URLSearchParams(location.search).get("sandbox")
const store = createDocumentStore("", "md")
let state = {
  snapshot: store.snapshot(),
  resources: undefined as Record<string, string> | undefined,
  resourcePaths: undefined as readonly string[] | undefined,
  resourcePathsLoading: false,
  images: undefined as Record<string, ImagePreview> | undefined,
  componentsEnabled: false,
  componentGeneration: 0,
  active: true,
  /** A live note: its text, which others change too, and what the view shows of it. */
  live: null as { store: TestTextStore; view: LiveView } | null,
}
let sourceAsked = 0
let beforeNextPatchPublish: (() => void) | undefined
let pending = false
let lastError: string | null = null
let imageOriginals: Record<string,ImagePreview> = {}
let imageOriginalReads = 0
let imageOriginalGate: Promise<void> = Promise.resolve()
const imageOriginalReleases = new Map<string,() => void>()
let appearance: { setTheme: (theme: ThemeName) => void; setScheme: (scheme: ColorScheme) => void } | null = null
const listeners = new Set<() => void>()
const publish = (next: Partial<typeof state>) => {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

// Deterministic module latency/failure without a timeout in the browser test.
let moduleSources: Record<string, string> = {};
let moduleReads = 0;
let componentPreparation = {catalog:[] as string[],pending:false,error:null as string | null,hasEnvironment:false,currentEnvironment:false};
let moduleGate: Promise<void> = Promise.resolve();
let releaseModules: (() => void) | undefined;
const loadModule = async (path: string) => {
  moduleReads++;
  const gate = moduleGate, sources = moduleSources;
  await gate;
  if (!(path in sources)) throw new Error(`Unavailable component ${path}`);
  return {text: sources[path], revision: sources[path]};
};

// Exercise the real frame broker on the hosted sandbox origin as well as
// offline srcdoc. Workbench journeys cover durable sessions and undo.
const embeddedStores = new Map<string, ReturnType<typeof createDocumentStore>>()
type EmbeddedView = Parameters<DocumentEmbedHost['attach']>[0] & {active?:boolean}
let embeddedViews: readonly EmbeddedView[] = []
const embeddedListeners = new Set<() => void>()
const publishEmbeds = () => { embeddedViews = [...embeddedViews]; for (const listener of embeddedListeners) listener() }
const ownerActivity = new Map<string,boolean>();
const embedHost: DocumentEmbedHost = {
  attach(request) {
    if (!embeddedStores.has(request.path)) {
      request.onState({error:`Missing document ${request.path}`, pending:false})
      return () => {}
    }
    const view: EmbeddedView = {...request,active:request.visible !== false && ownerActivity.get(request.ownerSession ?? '') !== false};
    embeddedViews = [...embeddedViews, view]
    publishEmbeds()
    request.onState({readOnly:false, pending:false})
    return () => { embeddedViews = embeddedViews.filter(entry => entry !== view); publishEmbeds() }
  },
  action() {},
  setActive(session,active) {
    ownerActivity.set(session,active);
    let changed = false;
    for (const view of embeddedViews) if (view.ownerSession === session) {
      const next = active && view.visible !== false;
      if (view.active !== next) {view.active=next;changed=true;}
    }
    if (changed) publishEmbeds();
  },
  setVisible(id,visible) {
    const view = embeddedViews.find(view => view.id === id);
    if (!view) return;
    view.visible = visible;
    view.active = visible && ownerActivity.get(view.ownerSession ?? '') !== false;
    publishEmbeds();
  },
}
const subscribeEmbeds = (listener: () => void) => { embeddedListeners.add(listener); return () => { embeddedListeners.delete(listener) } }
const embedSnapshot = () => embeddedViews

function EmbeddedEditors() {
  const views = useSyncExternalStore(subscribeEmbeds, embedSnapshot)
  return views.map(view => <EmbeddedEditor key={view.id} view={view} />)
}
function EmbeddedEditor({view}: {view: EmbeddedView}) {
    const {componentsEnabled, componentGeneration} = useSyncExternalStore(subscribe, () => state)
    const childStore = embeddedStores.get(view.path)!
    const snapshot = childStore.snapshot()
    const components = useComponentEnvironment(snapshot.text, componentsEnabled && snapshot.format === 'mdx', loadModule, componentGeneration, undefined, snapshot.docId)
    return <RenderedEditor active={view.active !== false} document={childStore.snapshot()} documentId={childStore.snapshot().docId}
      documentPath={view.path} externalFrame={view.frame} externalFrameScriptUrl={view.frameScriptUrl}
      embeddedAncestors={view.ancestors} documentEmbedHost={embedHost}
      componentEnvironment={components.environment} componentPending={components.pending} componentError={components.error}
      onContentHeight={height => view.onState({height})}
      onPatch={(revision, patches) => { childStore.applyPatches(revision,patches); publishEmbeds(); return true }}
      onError={error => { lastError = error; view.onState({error}) }} />
}

function AppearanceBridge() {
  const { setTheme, setScheme } = useAppearance()
  useEffect(() => {
    appearance = { setTheme, setScheme }
  }, [setTheme, setScheme])
  return null
}

const notLive = { subscribe: () => () => {}, snapshot: () => null }

function App() {
  const { snapshot: saved, live, resources, resourcePaths, resourcePathsLoading, images, componentsEnabled, componentGeneration, active } = useSyncExternalStore(subscribe, () => state)
  const liveState = useSyncExternalStore((live?.view ?? notLive).subscribe, (live?.view ?? notLive).snapshot)
  const snapshot: DocumentSnapshot = liveState?.document ?? saved
  const { docId } = saved
  const incoming = liveState?.incoming ?? null
  // Child layout effects have run here; passive effects for a new editor can still be pending.
  useLayoutEffect(() => {
    window.dispatchEvent(new Event("rendered-harness-document-mounted"))
  }, [docId])
  // A live note's view shows its text already: it typed it, or took it.
  const components = useComponentEnvironment(snapshot.text, componentsEnabled && snapshot.format === 'mdx', loadModule, componentGeneration, undefined, docId, live !== null)
  useEffect(() => {
    componentPreparation = {catalog:components.catalog?.map(component => component.name) ?? [],pending:Boolean(components.pending),error:components.error ?? null,
      hasEnvironment:components.environment !== undefined,currentEnvironment:components.environment?.source === snapshot.text};
  },[components,snapshot.text]);
  const incomingComponents = useComponentEnvironment(incoming?.document.text ?? "", componentsEnabled && incoming?.document.format === "mdx", loadModule, componentGeneration, undefined, docId)
  const [, setError] = useState<string | null>(null)
  return (
    <main style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <h1 className="sr-only">Rendered note</h1>
      <AppearanceBridge />
      <RenderedEditor
        key={docId}
        document={snapshot}
        active={active}
        documentId={docId}
        documentPath="root.mdx"
        documentEmbedHost={embedHost}
        resources={resources}
        allowedResourcePaths={Object.keys(resources ?? {})}
        availableResourcePaths={resourcePaths}
        resourcePathsLoading={resourcePathsLoading}
        imageResources={images}
        onReadImage={async key => {
          imageOriginalReads++;
          const image = imageOriginals[key];
          if (!image) throw new Error('The original image is unavailable.');
          const gate = imageOriginalGate;
          await gate;
          return image;
        }}
        componentEnvironment={components.environment}
        componentPending={components.pending}
        componentError={components.error}
        sandboxOrigin={sandboxOrigin}
        incoming={incoming}
        onIncoming={live ? (next) => live.view.taken(next) : undefined}
        incomingEnvironment={incomingComponents.environment}
        onShowSource={live ? () => { sourceAsked++ } : undefined}
        onHistory={live ? (direction) => live.store.history(direction) : undefined}
        onPatch={(revision, patches, options) => {
          try {
            if (live) {
              live.view.patch(revision, patches, options)
              return true
            }
            const next = store.applyPatches(revision, patches)
            const beforePublish = beforeNextPatchPublish
            if (beforePublish) {
              beforeNextPatchPublish = undefined
              queueMicrotask(() => {
                beforePublish()
                publish({ snapshot: store.snapshot() })
              })
            } else publish({ snapshot: next })
            return true
          } catch {
            return false
          }
        }}
        onPendingChange={(next) => {
          pending = next
        }}
        onError={(message) => {
          lastError = message
          setError(message)
          // A test can tell when the editor said what its projection gave.
          window.dispatchEvent(new CustomEvent("rendered-harness-error", { detail: message }))
        }}
      />
      <EmbeddedEditors />
    </main>
  )
}

const harness = {
  setActive: (active: boolean) => publish({active}),
  editEmbedded: (path: string, text: string) => {embeddedStores.get(path)!.setText(text);publishEmbeds();},
  componentPreparation: () => ({...componentPreparation,moduleReads}),
  prepareModules: (sources: Record<string, string>, blocked = true) => {
    moduleReads = 0;
    moduleSources = sources;
    moduleGate = blocked ? new Promise<void>(resolve => { releaseModules = resolve; }) : Promise.resolve();
    publish({componentsEnabled: true, componentGeneration: state.componentGeneration + 1});
  },
  releaseModules: () => releaseModules?.(),
  /** Open a note in a new editor, with the pixels its images have when it opens, if any. */
  load: (text: string, format: DocumentSnapshot["format"], images?: Record<string, ImagePreview>) => publish({ snapshot: store.replaceDocument(text, format), live: null, resources: undefined, images }),
  /** Open a live note, whose text others change too (`others`, `othersWrite`). */
  loadLive: (text: string, format: DocumentSnapshot["format"]) => {
    state.live?.view.dispose()
    const live = createTestTextStore(text, format)
    publish({ snapshot: store.replaceDocument(text, format), live: { store: live, view: new LiveView(live) }, resources: undefined, images: undefined })
  },
  others: (changes: readonly TextChange[]) => { state.live!.store.others(changes) },
  othersWrite: (text: string) => { state.live!.store.othersWrite(text) },
  /** The person's edit of a live note in its Source view. */
  sourceEdit: (changes: readonly TextChange[]) => { state.live!.store.edit(changes, { origin: "source" }) },
  /** The live text, and what the view shows of it. */
  liveText: () => state.live!.store.snapshot().text,
  liveShown: () => state.live!.view.snapshot(),
  sourceAsked: () => sourceAsked,
  /** The person's edit in the Source view: the same note, so the same editor and frame. */
  edit: (text: string) => publish({ snapshot: store.setText(text) }),
  beforeNextPatchPublish: (callback: () => void) => { beforeNextPatchPublish = callback },
  source: () => (state.live?.store ?? store).snapshot().text,
  state: () => ({ revision: (state.live?.view.snapshot().document ?? state.snapshot).revision, pending, error: lastError }),
  setResources: (resources: Record<string, string>) => publish({ resources }),
  /** The project files the note can show, as the workbench passes them. */
  setResourcePaths: (resourcePaths: readonly string[], resourcePathsLoading = false) => publish({ resourcePaths, resourcePathsLoading }),
  /** Image pixels by the key a note's image reference resolves to, as the workbench passes them. */
  setImages: (images: Record<string, ImagePreview>) => publish({ images }),
  setImageOriginals: (images: Record<string,ImagePreview>, resetReads = true) => {imageOriginals=images;if (resetReads) imageOriginalReads=0;},
  holdImageOriginals: (name: string) => {imageOriginalGate=new Promise<void>(resolve => {imageOriginalReleases.set(name,resolve);});},
  releaseImageOriginals: (name: string) => {imageOriginalReleases.get(name)?.();imageOriginalReleases.delete(name);},
  imageOriginalReads: () => imageOriginalReads,
  setEmbeddedDocuments: (documents: Record<string, string>) => {
    embeddedStores.clear()
    for (const [path,text] of Object.entries(documents)) embeddedStores.set(path,createDocumentStore(text,/\.mdx$/i.test(path) ? 'mdx' : 'md'))
  },
  appearance: (theme: ThemeName, scheme: ColorScheme) => {
    appearance?.setTheme(theme)
    appearance?.setScheme(scheme)
  },
}

declare global {
  interface Window {
    renderedHarness: typeof harness
  }
}
window.renderedHarness = harness

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppearanceProvider>
      <App />
    </AppearanceProvider>
  </StrictMode>,
)
