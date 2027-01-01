import { workspaceLinkAction } from "./src/workspaceLinkAction"
import { projectDestination } from "./src/projectBrowserSession"
import { useProjectBrowser } from "./src/projectBrowser"
import Constants from "expo-constants"
import { NativeNavigation, type NavigationAction } from "./src/NativeNavigation"
import { canvasBackScript, chromeInstallScript, chromeCommandScript, exitFocusScript, readChromeReport } from "./src/chromeBridge"
import type { ChromeInsets, ChromeState } from "../shared/mobileChrome"
import { setImmersive, useAndroidGeometry } from "./src/immersive"
import { randomUUID } from "expo-crypto"
import { clearInitialURL, getLinkingURL } from "expo-linking"
import * as Browser from "expo-web-browser"
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { ActivityIndicator, Alert, Appearance, AppState, BackHandler, KeyboardAvoidingView, Linking, Platform, StatusBar, StyleSheet, Text, useColorScheme, useWindowDimensions, View } from "react-native"
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context"
import { WebView } from "react-native-webview"
import * as z from "zod/mini"
import { createDownloads } from "./src/downloads"
import { FileSwitcher, useFileSwitcher } from "./src/FileSwitcher"
import { listenForWorkspaceLinks } from "./src/incomingLinks"
import { classifyLink, shareableWorkbenchLink, workbenchLink } from "./src/links"
import { historyBackScript, historyScript, navigationScript, oauthReturn, type NavigationIntent } from "./src/navigation"
import { WorkspaceControls } from "./src/WorkspaceControls"
import { Brand, Button, colors } from "./src/theme"
import { CommentSheet } from "./src/CommentSheet"
import { commentInstallScript } from "./src/commentBridge"
import { createCommentSession } from "./src/commentSession"
import { useLibrary, LibraryScreen } from "./src/LibraryScreen"
import { createSourceSession } from "./src/sourceSession"
import { sourceInstallScript } from "./src/sourceBridge"
import { forgetSourceAccount, sourceRecovery } from "./src/sourceRecovery"
import { SourceEditorSheet } from "./src/SourceEditorSheet"
import { appearanceScript, cleanupAcknowledgment, cleanupScript, forgottenPartition, lifecycleScript, reducedTransparencyScript } from "./src/lifecycle"
import { useReducedTransparency } from "./src/useReducedTransparency"

const origin: string = Constants.expoConfig?.extra?.workspaceOrigin ?? "https://elaborat.ing"
const authOrigin: string = Constants.expoConfig?.extra?.authOrigin ?? ""
const historyReport = z.object({ type: z.literal("history"), capability: z.string(), path: z.string(), back: z.boolean(), forward: z.boolean(), backPath: z.optional(z.nullable(z.string())) })
const appearanceReport = z.object({ type: z.literal("appearance"), capability: z.string(), mode: z.enum(["light", "dark", "system"]) })

function Workspace() {
  const scheme = useColorScheme()
  const reducedTransparency = useReducedTransparency()
  const browser = useRef<WebView<object>>(null)
  const [initialUrl, setInitialUrl] = useState<string | null>(null)
  const [currentUrl, setCurrentUrl] = useState(origin + "/")
  const [failed, setFailed] = useState(false)
  const [chrome, setChrome] = useState<ChromeState | null>(null)
  const [canvasOverlay, setCanvasOverlay] = useState(false)
  const [focused, setFocused] = useState(false)
  const [barHidden, setBarHidden] = useState(false)
  const safe = useSafeAreaInsets()
  const { fontScale } = useWindowDimensions()
  const androidGeometry = useAndroidGeometry()
  const [chromeInsets, setChromeInsets] = useState<ChromeInsets>({ top: 0, bottom: 0, left: 0, right: 0 })
  const [toolsRequest, setToolsRequest] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)
  const [nativeHistory, setNativeHistory] = useState({ back: false, forward: false })
  const [pageHistory, setPageHistory] = useState<{ back: boolean; forward: boolean; backPath: string | null }>({ back: false, forward: false, backPath: null })
  const [capability] = useState(randomUUID)
  const ready = useRef(false)
  const firstPageLoaded = useRef(false)
  const openingUrl = useRef<string | null>(null)
  const viewGeneration = useRef(0)
  const pending = useRef<NavigationIntent | null>(null)
  const afterEditor = useRef<NavigationIntent | null>(null)
  const authenticating = useRef(false)
  const authLinkDelivered = useRef(false)
  const browserCallback = useRef<string | null>(null)
  const source = useMemo(() => initialUrl ? { uri: initialUrl } : undefined, [initialUrl])
  const geometry = useMemo(() => ({ ...(NativeNavigation ? chromeInsets : androidGeometry ?? { ...safe, safe }), textScale: fontScale }), [chromeInsets, safe, androidGeometry, fontScale])
  const installChrome = chromeInstallScript(origin, capability, geometry, Boolean(NativeNavigation)) + reducedTransparencyScript(origin, reducedTransparency)
  // WKWebView replaces its message handler when either user script prop
  // changes. Keep the bootstrap stable while UIKit animates its insets.
  // Send current geometry after load and through the live bridge below.
  const [initialChrome] = useState(installChrome)
  const bootstrapChrome = NativeNavigation ? initialChrome : installChrome
  const inject = useCallback((script: string) => browser.current?.injectJavaScript(script), [])
  useEffect(() => {
    if (ready.current) inject(installChrome)
  }, [installChrome, inject])
  const switcher = useFileSwitcher(origin, capability, currentUrl, inject)
  const project = useProjectBrowser(origin, capability, inject)
  const projectRoute = projectDestination(new URL(currentUrl).pathname)
  const projectVisible = !!projectRoute
  const documentVisible = !!projectRoute?.document
  function visit(path: string) {
    project.visit(path)
    setCurrentUrl(origin + path)
  }
  const library = useLibrary(origin, capability, currentUrl, inject)
  // Both native editors dispatch only from user or lifecycle events.
  // eslint-disable-next-line react-hooks/refs
  const editing = useMemo(() => createSourceSession(origin, capability, inject, randomUUID, sourceRecovery), [capability, inject])
  const editorView = useSyncExternalStore(editing.subscribe, editing.snapshot)
  const editorOpen = Boolean(editorView.editor || editorView.opening)
  useEffect(() => () => editing.dispose(), [editing])
  // The controller sends to the WebView only when the user acts on a comment.
  // eslint-disable-next-line react-hooks/refs
  const comments = useMemo(() => createCommentSession(origin, capability, inject, randomUUID), [capability, inject])
  const commentView = useSyncExternalStore(comments.subscribe, comments.snapshot)
  const sheet = commentView.sheet
  const immersive = !failed && (!projectVisible || documentVisible) && !library.visible && !sheet && !editorOpen && (focused || canvasOverlay || chrome?.surface === "canvas")
  useEffect(() => {
    void setImmersive(immersive).catch(() => { /* System bars remain available if the OS refuses. */ })
    return () => { void setImmersive(false).catch(() => { /* The OS retains control of system bars. */ }) }
  }, [immersive])
  const iosScript = Platform.OS === "ios"
    ? sourceInstallScript(origin, capability) + library.script + appearanceScript(origin, capability) + cleanupScript(origin, capability)
    : ""
  useEffect(() => () => comments.reset(), [comments])
  // The adapter stores this callback and invokes it only in response to a file transfer.
  // eslint-disable-next-line react-hooks/refs
  const downloads = useMemo(() => createDownloads(origin, capability, inject, text => Alert.alert("File export", text)), [capability, inject])
  useEffect(() => () => downloads.reset(), [downloads])

  const navigate = useCallback((intent: NavigationIntent) => {
    if (intent.action === "open" && classifyLink(intent.url, origin) !== "workbench") return
    if (comments.snapshot().sheet || editing.snapshot().editor || editing.snapshot().opening) {
      if (!afterEditor.current) Alert.alert("Link received", "The link will open when you close the editor or discussion.")
      afterEditor.current = intent
      return
    }
    if (ready.current) inject(navigationScript(origin, intent))
    else pending.current = intent
  }, [comments, editing, inject])
  useEffect(() => {
    if (sheet || editorOpen || !afterEditor.current || failed) return
    const intent = afterEditor.current
    afterEditor.current = null
    navigate(intent)
  }, [sheet, editorOpen, failed, navigate])

  useEffect(() => {
    let wasActive = AppState.currentState === "active"
    const changes = AppState.addEventListener("change", state => {
      const active = state === "active"
      if (wasActive === active) return
      wasActive = active
      if (!active) editing.flush()
      if (ready.current) inject(lifecycleScript(origin, active))
    })
    return () => changes.remove()
  }, [editing, inject])

  useEffect(() => listenForWorkspaceLinks(origin, {
    subscribe: receive => {
      const subscription = Linking.addEventListener("url", event => receive(event.url))
      return () => subscription.remove()
    },
    getInitial: () => Linking.getInitialURL(),
    getRetained: () => Platform.OS === "ios" ? getLinkingURL() : null,
    clearRetained: clearInitialURL,
  }, url => {
    openingUrl.current = url
    setInitialUrl(url)
  }, url => {
    // The browser and Linking may both deliver this authentication callback.
    if (new URL(url).pathname === "/sign-in") {
      if (browserCallback.current === url) { browserCallback.current = null; return }
      if (authenticating.current) {
        if (authLinkDelivered.current) return
        authLinkDelivered.current = true
      }
    }
    if (firstPageLoaded.current) { navigate({ action: "open", url }); return }
    if (openingUrl.current === url) return
    // Replace the first WebView if a different link arrives while it loads.
    openingUrl.current = url
    setFailed(false)
    setInitialUrl(url)
    setReloadKey(++viewGeneration.current)
  }), [navigate])

  const hasPreviousEntry = nativeHistory.back || pageHistory.back
  const back = hasPreviousEntry || currentUrl !== origin + "/"
  const forward = nativeHistory.forward || pageHistory.forward
  // UIKit owns Projects -> project/folders -> document. Presentation changes
  // inside a document do not create destinations or competing WebKit gestures.
  const canGestureBack = !failed && !focused && !canvasOverlay && !editorOpen && !sheet &&
    (chrome ? !chrome.dirty : currentUrl === origin + "/search")
  const goBack = useCallback(() => {
    if (NativeNavigation && projectRoute) navigate({ action: "open", url: origin + (documentVisible ? "/projects/" + projectRoute.projectId : "/") })
    // A direct link may have no Files entry. Use the same command as the
    // document's own arrow. Opening Files withdraws the editor's commands,
    // so the next press can leave the project through the usual draft guard.
    else if (Platform.OS === "android" && documentVisible && chrome?.filesDestination
      && (!hasPreviousEntry || pageHistory.backPath === "/")) {
      inject(chromeCommandScript(origin, chrome.scope, "files"))
    } else if (Platform.OS === "android" && !nativeHistory.back && pageHistory.back && pageHistory.backPath !== null) {
      // An external link can push a router entry while WebView still reports canGoBack=false.
      inject(historyBackScript(origin, new URL(currentUrl).pathname))
    } else if (hasPreviousEntry) browser.current?.goBack()
    else navigate({ action: "open", url: origin + "/", replace: Platform.OS === "android" })
  }, [chrome, currentUrl, documentVisible, hasPreviousEntry, inject, nativeHistory.back, navigate, pageHistory, projectRoute])
  useEffect(() => {
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canvasOverlay) { inject(canvasBackScript(origin)); return true }
      if (focused) { inject(exitFocusScript(origin)); return true }
      if (back) goBack()
      return back
    })
    return () => handler.remove()
  }, [back, focused, canvasOverlay, goBack, inject])

  async function openExternal(url: string) {
    if (classifyLink(url, origin) !== "external") return
    try {
      const callback = oauthReturn(url, authOrigin, origin)
      if (callback) {
        if (authenticating.current) return
        authenticating.current = true
        browserCallback.current = null
        authLinkDelivered.current = false
        try {
          const result = await Browser.openAuthSessionAsync(url, callback, { preferUniversalLinks: true })
          if (result.type === "success" && !authLinkDelivered.current) {
            const target = workbenchLink(result.url, origin)
            if (target && new URL(target).pathname === "/sign-in") {
              browserCallback.current = target
              navigate({ action: "open", url: target })
            }
          }
        } finally { authenticating.current = false }
      } else if (/^https?:/i.test(url)) await Browser.openBrowserAsync(url)
      else await Linking.openURL(url)
    } catch { Alert.alert("Couldn’t open the link", "Try opening the link again.") }
  }

  function retry() {
    const intent = pending.current
    pending.current = null
    ready.current = false
    setFailed(false)
    const lastWorkspace = firstPageLoaded.current ? currentUrl : initialUrl ?? currentUrl
    setInitialUrl(intent?.action === "open" ? intent.url : lastWorkspace)
    setReloadKey(++viewGeneration.current)
  }

  function loadFailed() {
    if (reloadKey !== viewGeneration.current) return
    ready.current = false
    setChrome(null)
    setFocused(false)
    setBarHidden(false)
    setCanvasOverlay(false)
    switcher.reset()
    editing.disconnect()
    library.reset()
    project.reset()
    comments.reset()
    setFailed(true)
  }

  const nativeAction = (event: NavigationAction) => {
    if (event.action === "home") goBack()
    else if (event.action === "project" && projectRoute) navigate({ action: "open", url: origin + "/projects/" + projectRoute.projectId })
    else if (event.action === "projects") {
      if (library.available && library.hidden) library.open()
      else navigate({ action: "open", url: origin + "/" })
    }
    else if (event.action === "createEntry") project.create(event.key, event.folder, event.kind, event.name)
    else if (event.action === "folder") project.search(event.id ?? "", "")
    else if (event.action === "openFile" && event.id) project.choose(event.id)
    else if (event.action === "projectSearch") project.search(project.folder, event.id ?? "")
    else if (event.action === "moreFiles") project.more()
    else if ((event.action === "searchProjects" || event.action === "category") && library.page) library.action(library.page.scope, {
      action: "search", query: event.action === "searchProjects" ? event.id ?? "" : library.page.query,
      offset: 0, category: event.action === "category" ? event.id || null : library.page.category ?? null,
    })
    else if (event.action === "createProject" && library.page) library.action(library.page.scope, { action: "create", title: event.id ?? "" })
    else if (event.action === "manageProjects") library.fullLibrary()
    else if (event.action === "shareLink" || event.action === "copyLink" || event.action === "openBrowser") {
      const link = shareableWorkbenchLink(currentUrl, origin)
      if (link) void workspaceLinkAction(event.action, link).catch(() => Alert.alert("Link unavailable", "Try the link action again."))
    }
    else if (event.action === "reload") navigate({ action: "reload" })
    else if (event.action === "openLink") {
      const target = workbenchLink(event.id?.trim() ?? "", origin)
      if (target) navigate({ action: "open", url: target })
      else Alert.alert("Invalid workspace link", "Enter a link to this workspace.")
    }
    else if (event.action === "files") switcher.open()
    else if (event.action === "search") navigate({ action: "open", url: origin + "/search" })
    else if (event.action === "tools") setToolsRequest(value => value + 1)
    else if (chrome && (event.action === "save" || event.action === "file")) inject(chromeCommandScript(origin, chrome.scope, event.action === "save" ? "save" : event.id ?? ""))
  }
  const workbench = <>
      {failed ? (
        <View style={styles.recovery}>
          <Brand />
          <Text accessibilityRole="header" style={styles.heading}>Workspace unavailable</Text>
          <Text style={styles.body}>Check your connection and try opening the workspace again.</Text>
          <Button label="Try again" onPress={retry} />
        </View>
      ) : source ? (
        <View style={styles.web}>
          <View style={styles.web} accessibilityElementsHidden={library.visible} importantForAccessibility={library.visible ? "no-hide-descendants" : "auto"}>
            <WebView<object>
              hideKeyboardAccessoryView={Boolean(chrome?.sourceInput)}
              ref={browser} key={reloadKey} source={source}
              // UIKit's scroll-edge material samples the native scroll-view
              // background. Transparent defaults leave a pale blur in Dark mode.
              style={[styles.web, Platform.OS === "ios" && styles.webSurface]} applicationNameForUserAgent="ElaboratingMobile/1"
              contentInsetAdjustmentBehavior="never" automaticallyAdjustContentInsets={false}
              limitsNavigationsToAppBoundDomains allowsInlineMediaPlayback allowsBackForwardNavigationGestures={!NativeNavigation}
              allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
              mixedContentMode="never" thirdPartyCookiesEnabled={false} geolocationEnabled={false}
              // Handle every scheme here. The library launches unmatched schemes itself.
              originWhitelist={["*"]}
              onShouldStartLoadWithRequest={request => {
                if (request.isTopFrame === false) return true
                const destination = classifyLink(request.url, origin)
                if (destination === "external") void openExternal(request.url)
                return destination === "workbench"
              }}
              onOpenWindow={({ nativeEvent: { targetUrl } }) => {
                if (classifyLink(targetUrl, origin) === "workbench") navigate({ action: "open", url: targetUrl })
                else void openExternal(targetUrl)
              }}
              injectedJavaScriptBeforeContentLoaded={bootstrapChrome}
              injectedJavaScriptForMainFrameOnly
              injectedJavaScript={bootstrapChrome + historyScript(origin, capability) + downloads.script + switcher.script + commentInstallScript(origin, capability) + iosScript}
              onLoadStart={({ nativeEvent }) => {
                if (reloadKey !== viewGeneration.current) return
                // Android also emits this event for pushState/replaceState.
                // Those settled history updates keep the same document and
                // bridge; clearing readiness would strand the next deep link.
                if (Platform.OS === "android" && !nativeEvent.loading) return
                ready.current = false
                setCanvasOverlay(false)
                setChrome(null)
                setFocused(false)
                setBarHidden(false)
                downloads.reset()
                switcher.reset()
                library.reset()
                project.reset()
                editing.disconnect()
                comments.reset()
                setPageHistory({ back: false, forward: false, backPath: null })
              }}
              onLoad={({nativeEvent}) => {
                if (reloadKey !== viewGeneration.current || classifyLink(nativeEvent.url, origin) !== "workbench") return
                firstPageLoaded.current = true
                openingUrl.current = null
                ready.current = true
                if (NativeNavigation) inject(installChrome)
                const intent = pending.current
                pending.current = null
                if (intent) navigate(intent)
              }}
              onNavigationStateChange={state => {
                if (reloadKey !== viewGeneration.current || classifyLink(state.url, origin) !== "workbench") return
                visit(new URL(state.url).pathname)
                setNativeHistory({ back: state.canGoBack, forward: state.canGoForward })
              }}
              onMessage={({ nativeEvent: { url, data } }) => {
                if (reloadKey !== viewGeneration.current || classifyLink(url, origin) !== "workbench") return
                if (data.startsWith('{"type":"chrome-')) {
                  const report = readChromeReport(origin, capability, url, data)
                  if (report?.type === "chrome-overlay") setCanvasOverlay(report.open)
                  if (report?.type === "chrome-state") setChrome(report.state)
                  if (report?.type === "chrome-focus") setFocused(report.focused)
                  if (report?.type === "chrome-scroll") setBarHidden(report.hidden)
                  return
                }
                if (data.startsWith('{"type":"comment-') && comments.receive(url, data)) return
                if (Platform.OS === "ios" && data.startsWith('{"type":"source-') && editing.receive(url, data)) return
                if (Platform.OS === "ios" && data.startsWith('{"type":"library-') && library.receive(url, data)) return
                if (data.startsWith('{"type":"file-') || data.startsWith('{"type":"project-')) {
                  if (NativeNavigation && project.receive(url, data) && data.startsWith('{"type":"project-')) return
                  if (switcher.receive(url, data)) return
                }
                if (data.length < 16384) {
                  try {
                    const raw: unknown = JSON.parse(data)
                    if (Platform.OS === "ios" && data.startsWith('{"type":"forget-account"')) {
                      const partition = forgottenPartition(raw, capability)
                      if (partition) {
                        forgetSourceAccount(origin, partition)
                        inject(cleanupAcknowledgment(origin, partition))
                      }
                      return
                    }
                    if (Platform.OS === "ios" && data.startsWith('{"type":"appearance"')) {
                      const style = appearanceReport.safeParse(raw)
                      if (style.success && style.data.capability === capability) {
                        Appearance.setColorScheme(style.data.mode === "system" ? "auto" : style.data.mode)
                      }
                      return
                    }
                    const message = historyReport.safeParse(raw)
                    if (message.success) {
                      const state = message.data
                      if (state.capability === capability && state.path.startsWith("/") && !state.path.startsWith("//")) {
                        visit(state.path)
                        setPageHistory({ back: state.back, forward: state.forward, backPath: state.backPath ?? null })
                      }
                      return
                    }
                  } catch { return }
                }
                downloads.receive(url, data)
              }}
              onError={loadFailed}
              onContentProcessDidTerminate={loadFailed}
              onRenderProcessGone={loadFailed}
              startInLoadingState
              renderLoading={() => <View style={styles.loading}><ActivityIndicator color={colors.accent} accessibilityLabel="Opening workspace" /></View>}
            />
          </View>
        </View>
      ) : <View style={styles.loading}><ActivityIndicator accessibilityLabel="Opening workspace" /></View>}
  </>
  return (
    <View style={styles.screen}>
      <StatusBar hidden={immersive} barStyle={scheme === "dark" ? "light-content" : "dark-content"} />
      {failed ? workbench : NativeNavigation ? <NativeNavigation style={styles.web}
        projectVisible={projectVisible}
        project={{ projectId: projectRoute?.projectId ?? "", title: project.title, folder: project.folder, query: project.query,
          createKey: project.scope?.canCreate ? project.scope.key : "",
          rows: project.page.rows, total: project.page.total, busy: project.busy || project.loading, error: project.error }}
        library={{ account: library.page?.kind === "account", query: library.page?.query ?? "", category: library.page?.category ?? "", categories: library.page?.categories ?? [] }}
        workspaceVisible={!library.visible && (projectVisible ? documentVisible : currentUrl !== origin + "/" || library.hidden)}
        documentTitle={chrome?.title ?? (currentUrl.endsWith("/sign-in") ? "Sign in" : currentUrl.endsWith("/search") ? "Search" : "elaborat.ing")}
        documentStatus={chrome?.status ?? ""}
        canvas={chrome?.surface === "canvas"}
        focused={focused || canvasOverlay} immersive={immersive} barHidden={barHidden} canSwipeBack={projectVisible && !documentVisible || canGestureBack}
        canShareLink={Boolean(shareableWorkbenchLink(currentUrl, origin))} canInsert={Boolean(chrome?.canInsert)} fileActions={chrome?.actions ?? []} filesAvailable={switcher.available} showSave={Boolean(chrome?.dirty)} saveEnabled={Boolean(chrome?.saveEnabled)}
        onAction={({ nativeEvent }) => nativeAction(nativeEvent)}
        onInsets={({ nativeEvent }) => setChromeInsets(nativeEvent)}>
        <View collapsable={false} style={styles.nativeScreen}>
          <View style={[styles.web, { marginTop: chromeInsets.top, marginBottom: chromeInsets.bottom,
            marginLeft: chromeInsets.left, marginRight: chromeInsets.right }]}>
            {library.page ? <LibraryScreen controller={{ ...library, visible: true }} /> : <View style={styles.loading}><ActivityIndicator accessibilityLabel="Loading projects" /></View>}
          </View>
        </View>
        <View collapsable={false} style={styles.nativeScreen}>{workbench}</View>
      </NativeNavigation> : <KeyboardAvoidingView style={styles.web} behavior="height">{workbench}</KeyboardAvoidingView>}
      {!failed && <WorkspaceControls hideBar={Boolean(NativeNavigation) || Boolean(chrome) || immersive} toolsRequest={toolsRequest} workspaceOrigin={origin} currentUrl={currentUrl} canGoBack={back} canGoForward={forward}
        onEditSource={Platform.OS === "ios" && editorView.available ? editing.openInline : undefined}
        onProjects={library.visible ? undefined : () => {
          if (library.available && currentUrl === origin + "/") library.open()
          else navigate({ action: "open", url: origin + "/" })
        }}
        onFindFile={switcher.available ? switcher.open : undefined}
        onBack={goBack} onForward={() => browser.current?.goForward()}
        onReload={() => navigate({ action: "reload" })} onOpenLink={url => navigate({ action: "open", url })} />}
      {!failed && <FileSwitcher controller={switcher} onManage={chrome ? () => inject(chromeCommandScript(origin, chrome.scope, "files")) : undefined} />}
      {!failed && Platform.OS === "ios" && <SourceEditorSheet session={editing} view={editorView} />}
      {!failed && sheet && <CommentSheet key={sheet.scope} state={sheet} input={commentView.input} onInput={input => comments.edit(sheet.scope, input)} sending={commentView.sending}
        error={commentView.error} sentCount={commentView.sentCount} retryOnly={commentView.retryOnly}
        onSend={body => comments.send(sheet.scope, body)} onClose={() => comments.leave(sheet.scope, "close")}
        onReveal={() => comments.leave(sheet.scope, "reveal")} onWeb={() => comments.leave(sheet.scope, "web")} />}
    </View>
  )
}

export default function App() {
  return <SafeAreaProvider><Workspace /></SafeAreaProvider>
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  web: { flex: 1 },
  webSurface: { backgroundColor: colors.paper },
  nativeScreen: { ...StyleSheet.absoluteFill, backgroundColor: colors.paper },
  loading: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: colors.paper },
  recovery: { flex: 1, justifyContent: "center", alignItems: "flex-start", alignSelf: "center", maxWidth: 480, padding: 28, gap: 16 },
  heading: { color: colors.ink, fontSize: 26, fontWeight: "700" },
  body: { color: colors.muted, fontSize: 17, lineHeight: 24 },
})
