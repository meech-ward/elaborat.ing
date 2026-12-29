import * as Clipboard from "expo-clipboard"
import * as WebBrowser from "expo-web-browser"
import { useEffect, useRef, useState } from "react"
import {
  AccessibilityInfo, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable,
  ScrollView, Share, StyleSheet, Text, TextInput, View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { classifyLink, shareableWorkbenchLink, workbenchLink } from "./links"
import { Button, Chevron, colors, fonts } from "./theme"

interface WorkspaceControlsProps {
  hideBar?: boolean
  toolsRequest?: number
  currentUrl: string
  workspaceOrigin: string
  canGoBack: boolean
  canGoForward: boolean
  onBack: () => void
  onForward: () => void
  onReload: () => void
  onOpenLink: (url: string) => void
  onFindFile?: () => void
  onEditSource?: () => void
  onProjects?: () => void
}

function Direction({ back = false, enabled, onPress }: { back?: boolean; enabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={back ? "Go back" : "Go forward"}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      onPress={onPress}
      style={({ pressed }) => [styles.direction, !enabled && styles.disabled, pressed && styles.pressed]}
    >
      <Chevron back={back} color={colors.ink} />
    </Pressable>
  )
}

export function WorkspaceControls(props: WorkspaceControlsProps) {
  const { currentUrl, workspaceOrigin } = props
  const [visible, setVisible] = useState(false)
  const [keyboardUp, setKeyboardUp] = useState(() => Keyboard.isVisible())
  const [input, setInput] = useState("")
  const [error, setError] = useState("")
  const [feedback, setFeedback] = useState("")
  const [actionError, setActionError] = useState(false)
  const afterDismiss = useRef<(() => void) | undefined>(undefined)
  const generation = useRef(0)
  const insets = useSafeAreaInsets()
  const shareUrl = shareableWorkbenchLink(currentUrl, workspaceOrigin)

  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardUp(true))
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardUp(false))
    return () => { show.remove(); hide.remove() }
  }, [])

  const [lastToolsRequest, setLastToolsRequest] = useState(props.toolsRequest)
  if (props.toolsRequest !== lastToolsRequest) {
    setLastToolsRequest(props.toolsRequest)
    if (props.toolsRequest) setVisible(true)
  }

  function showTools() {
    setError("")
    setFeedback("")
    setInput("")
    setVisible(true)
  }

  function closeTools(next?: () => void) {
    generation.current++
    Keyboard.dismiss()
    // Present any navigation confirmation after iOS releases the modal presenter.
    if (Platform.OS === "ios") afterDismiss.current = next
    setVisible(false)
    if (Platform.OS !== "ios") next?.()
  }

  function openInput() {
    const entered = input.trim()
    const url = workbenchLink(entered, workspaceOrigin) ?? entered
    if (classifyLink(url, workspaceOrigin) !== "workbench") {
      setError(`Enter a link to ${workspaceOrigin} or an elaborating:// project or shared file.`)
      return
    }
    closeTools(() => props.onOpenLink(url))
  }

  async function handleCurrentLink(action: "copy" | "share" | "browser") {
    if (!shareUrl) return
    const start = generation.current
    setFeedback("")
    try {
      if (action === "copy") {
        const copied = await Clipboard.setStringAsync(shareUrl)
        if (!copied) throw new Error("Clipboard unavailable")
        if (start === generation.current) {
          setFeedback("Link copied")
          setActionError(false)
          if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility("Link copied")
        }
      } else if (action === "share") {
        await Share.share(Platform.OS === "ios" ? { url: shareUrl } : { message: shareUrl })
      } else {
        await WebBrowser.openBrowserAsync(shareUrl)
      }
    } catch {
      if (start !== generation.current) return
      setActionError(true)
      setFeedback({ copy: "Couldn’t copy this link.", share: "Couldn’t open the share sheet.", browser: "Couldn’t open this link." }[action])
    }
  }

  return (
    <>
      {!props.hideBar && !keyboardUp && (
        <View style={styles.bar}>
          <Direction back enabled={props.canGoBack} onPress={props.onBack} />
          <Direction enabled={props.canGoForward} onPress={props.onForward} />
          <View style={styles.flex} />
          {props.onEditSource && (
            <Pressable accessibilityRole="button" accessibilityLabel="Open native source editor" onPress={props.onEditSource}
              style={({ pressed }) => [styles.launcher, pressed && styles.pressed]}>
              <Text style={styles.launcherLabel}>Source</Text>
            </Pressable>
          )}
          {props.onFindFile && (
            <Pressable accessibilityRole="button" accessibilityLabel="Find a file" onPress={props.onFindFile}
              style={({ pressed }) => [styles.launcher, pressed && styles.pressed]}>
              <View style={styles.folder}><View style={styles.folderTab} /></View>
              <Text style={styles.launcherLabel}>Files</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" accessibilityLabel="Open workspace tools" onPress={showTools}
            style={({ pressed }) => [styles.launcher, pressed && styles.pressed]}>
            <View style={styles.dots}><View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} /></View>
            <Text style={styles.launcherLabel}>Tools</Text>
          </Pressable>
        </View>
      )}
      <Modal transparent visible={visible} animationType="fade" onRequestClose={() => closeTools()}
        supportedOrientations={["portrait", "landscape"]}
        onDismiss={() => {
          const next = afterDismiss.current
          afterDismiss.current = undefined
          next?.()
        }}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.backdrop}>
          <Pressable accessible={false} importantForAccessibility="no" onPress={() => closeTools()} style={StyleSheet.absoluteFill} />
          <View accessibilityViewIsModal style={[
            styles.sheet,
            { marginTop: insets.top + 8, paddingBottom: Math.max(insets.bottom, 12), paddingLeft: Math.max(insets.left, 20), paddingRight: Math.max(insets.right, 20) },
          ]}>
            <View style={styles.header}>
              <Text style={styles.title} accessibilityRole="header">Workspace tools</Text>
              <Button variant="quiet" label="Done" onPress={() => closeTools()} />
            </View>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.sheetBody}>
              {shareUrl && (
                <View style={styles.section}>
                  <Text style={styles.sectionHeading}>Current link</Text>
                  <Text style={styles.address} selectable numberOfLines={3}>{shareUrl}</Text>
                  <View style={styles.actions}>
                    <Button label="Share" onPress={() => void handleCurrentLink("share")} />
                    <Button label="Copy" variant="secondary" onPress={() => void handleCurrentLink("copy")} />
                    <Button label="Open in browser" variant="secondary" onPress={() => void handleCurrentLink("browser")} />
                  </View>
                  {!!feedback && <Text accessibilityRole={actionError ? "alert" : undefined} accessibilityLiveRegion="polite"
                    style={actionError ? styles.error : styles.status}>{feedback}</Text>}
                </View>
              )}
              <View style={styles.section}>
                <Text style={styles.sectionHeading}>Open a workspace link</Text>
                <TextInput accessibilityLabel="Workspace link" autoCapitalize="none" autoCorrect={false} keyboardType="url"
                  returnKeyType="go" onSubmitEditing={openInput} placeholder={`${workspaceOrigin}/…`}
                  placeholderTextColor={colors.muted} underlineColorAndroid="transparent" style={styles.input}
                  value={input} onChangeText={value => { setInput(value); setError("") }} />
                {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
                <View style={styles.actions}><Button label="Open link" disabled={!input.trim()} onPress={openInput} /></View>
              </View>
              <View style={styles.actions}>
                {props.onProjects && <Button variant="secondary" label="Projects" onPress={() => closeTools(props.onProjects)} />}
                <Button variant="secondary" label="Reload workspace" onPress={() => closeTools(props.onReload)} />
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  bar: { minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, backgroundColor: colors.paper, borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth },
  direction: { width: 48, minHeight: 44, alignItems: "center", justifyContent: "center" },
  disabled: { opacity: 0.3 },
  pressed: { opacity: 0.65 },
  flex: { flex: 1 },
  launcher: { minHeight: 44, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 7, paddingHorizontal: 12 },
  launcherLabel: { fontSize: 14, color: colors.accent, fontWeight: "600" },
  folder: { width: 15, height: 10, marginTop: 3, borderWidth: 1.5, borderColor: colors.accent, borderRadius: 2 },
  folderTab: { position: "absolute", top: -4, left: -1.5, width: 8, height: 4, borderWidth: 1.5, borderBottomWidth: 0, borderColor: colors.accent, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  dots: { flexDirection: "row", gap: 2.5 },
  dot: { width: 3.5, height: 3.5, borderRadius: 2, backgroundColor: colors.accent },
  backdrop: { flex: 1, justifyContent: "flex-end", alignItems: "center", backgroundColor: "rgba(12, 26, 19, 0.40)" },
  sheet: { flexShrink: 1, maxWidth: 620, width: "100%", backgroundColor: colors.paper, borderTopRightRadius: 18, borderTopLeftRadius: 18, paddingTop: 8 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 54 },
  title: { fontSize: 21, fontWeight: "700", letterSpacing: -0.6, color: colors.ink, flexShrink: 1 },
  sheetBody: { gap: 18, paddingTop: 6, paddingBottom: 8 },
  section: { gap: 9, paddingBottom: 18, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  sectionHeading: { fontSize: 16, fontWeight: "600", color: colors.ink },
  address: { color: colors.muted, fontSize: 13, fontFamily: fonts.mono },
  input: { color: colors.ink, fontSize: 16, borderWidth: 1, borderColor: colors.line, borderRadius: 7, backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 10, minHeight: 46 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  status: { color: colors.accent, fontSize: 14 },
  error: { color: colors.danger, fontSize: 14 },
})
