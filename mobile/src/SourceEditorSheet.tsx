import { useEffect, useRef, useState, type ComponentRef, type RefObject } from "react"
import {
  ActivityIndicator, Alert, Keyboard, Modal, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import * as Clipboard from "expo-clipboard"
import type { SourceSession, SourceView } from "./sourceSession"
import { Button, colors, fonts } from "./theme"

type Props = { session: SourceSession; view: SourceView }

/** UIKit owns the live input, selection, dictation and marked text. Only explicit replacements remount it. */
type SourceField = ComponentRef<typeof TextInput>
function SourceInput({ session, view, editor, input, onEnd }: Props & {
  editor: NonNullable<SourceView["editor"]>; input: RefObject<SourceField | null>; onEnd: () => void
}) {
  const [initial] = useState(() => ({ text: editor.text, selection: editor.selection }))
  useEffect(() => {
    input.current?.setSelection(initial.selection.start, initial.selection.end)
  }, [initial, input])
  const editable = !!view.available?.editable && editor.remoteText === null && !view.queued && (!view.busy || view.busy === "patch")
  return <TextInput ref={input} defaultValue={initial.text} multiline scrollEnabled
    accessibilityLabel="Source text" editable={editable}
    autoCapitalize="none" autoCorrect={false} spellCheck={false} smartInsertDelete={false}
    keyboardType="default" textAlignVertical="top" style={styles.input}
    onChangeText={text => session.edit(editor.scope, editor.generation, text)}
    onEndEditing={({ nativeEvent }) => { session.edit(editor.scope, editor.generation, nativeEvent.text); onEnd() }}
    onSelectionChange={({ nativeEvent }) => session.select(editor.scope, editor.generation, nativeEvent.selection)} />
}

function Tool({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.tool, (pressed || disabled) && styles.dim]}>
    <Text style={styles.toolText}>{label}</Text>
  </Pressable>
}

export function SourceEditorSheet({ session, view }: Props) {
  if (!view.opening && !view.editor) return null
  return <OpenSourceSheet key={view.available?.scope} session={session} view={view} />
}

function OpenSourceSheet({ session, view }: Props) {
  const { editor, available } = view
  const [showRemote, setShowRemote] = useState(false)
  const [keyboard, setKeyboard] = useState(0)
  const frame = useRef<ComponentRef<typeof View>>(null)
  const field = useRef<SourceField>(null)
  const afterEditing = useRef<(() => void) | null>(null)
  // Resigning focus lets UIKit finish composed text before a save or navigation.
  const finishEditing = (action: () => void) => {
    if (field.current?.isFocused()) {
      afterEditing.current = action
      field.current.blur()
    } else action()
  }
  const endEditing = () => {
    const action = afterEditing.current
    afterEditing.current = null
    action?.()
  }
  const bounds = useRef({ top: 0, height: 0 })
  useEffect(() => {
    const changed = Keyboard.addListener("keyboardWillChangeFrame", event => {
      Keyboard.scheduleLayoutAnimation(event)
      const bottom = bounds.current.top + bounds.current.height
      setKeyboard(Math.max(0, Math.min(bounds.current.height, bottom - event.endCoordinates.screenY)))
    })
    const hidden = Keyboard.addListener("keyboardWillHide", () => setKeyboard(0))
    return () => { changed.remove(); hidden.remove() }
  }, [])
  const conflict = editor?.remoteText != null
  const locked = !!view.queued || !!view.retryable || (!!view.busy && view.busy !== "patch")
  const close = () => finishEditing(() => {
    if (view.journalError) { Alert.alert("Draft recovery unavailable", "Copy your text or retry saving before closing."); return }
    if (view.opening || view.retryable || conflict || (!available?.editable && view.error)) session.dismiss()
    else session.act("close")
  })
  const openTools = () => finishEditing(() => {
    Alert.alert("Source tools", undefined, [
      { text: "Undo", onPress: () => session.act("undo") },
      { text: "Redo", onPress: () => session.act("redo") },
      { text: "Suggestions", onPress: () => session.act("complete") },
      { text: "Full source editor", onPress: () => session.act("advanced") },
      { text: "Cancel", style: "cancel" },
    ])
  })
  const copy = async () => {
    if (!editor) return
    try { await Clipboard.setStringAsync(editor.text); Alert.alert("Draft copied") }
    catch { Alert.alert("Couldn’t copy draft", "Select the source text to copy it.") }
  }
  const choose = (useDraft: boolean) => Alert.alert(
    useDraft ? "Apply your recovered draft?" : "Use the file version?",
    useDraft ? "This will replace the current source with your draft." : "This will discard the unconfirmed text on this iPhone.",
    [{ text: "Cancel", style: "cancel" }, { text: useDraft ? "Apply draft" : "Use file version", style: "destructive",
      onPress: () => { setShowRemote(false); session.resolve(useDraft) } }])
  let status = editor?.dirty ? "Draft on this device" : "Saved file"
  if (view.busy === "patch") status = "Keeping draft…"
  if (view.busy === "save") status = "Saving…"
  if (!available?.editable && editor) status = "Read only"

  // Keep the workbench attached to its UIWindow while the opaque editor covers
  // it. WebKit otherwise suspends the document that commits each native edit.
  return <Modal visible transparent animationType="slide" presentationStyle="overFullScreen" onRequestClose={close}
    supportedOrientations={["portrait", "landscape"]}>
    <View ref={frame} style={styles.screen} onLayout={({ nativeEvent }) => {
      const height = nativeEvent.layout.height
      frame.current?.measureInWindow((_x, top) => { bounds.current = { top, height } })
    }}>
      <SafeAreaView style={[styles.safe, keyboard > 0 && { marginBottom: keyboard }]} edges={keyboard > 0 ? ["top", "left", "right"] : undefined}
        accessibilityViewIsModal onAccessibilityEscape={close}>
        <View style={styles.heading}>
          <View style={styles.identity}>
            <Text style={styles.title} accessibilityRole="header" numberOfLines={2}>{available?.path.split("/").at(-1) ?? "Source"}</Text>
            <Text style={styles.subtitle}>{status}</Text>
          </View>
          <Tool label="Done" onPress={close} disabled={!!view.queued} />
        </View>
        {view.opening && !editor && !view.error && <View style={styles.loading}><ActivityIndicator accessibilityLabel="Opening source" /></View>}
        {view.journalError && <Text accessibilityRole="alert" style={styles.error}>This iPhone could not keep a recovery copy. Keep the editor open until your draft is confirmed.</Text>}
        {view.error && <View style={styles.notice}>
          <Text accessibilityRole="alert" style={styles.error}>{view.error}</Text>
          {view.retryable && <Tool label="Retry" onPress={session.retry} />}
          {editor && <Tool label="Copy draft" onPress={() => void copy()} />}
        </View>}
        {conflict && <View style={styles.conflict}>
          <Text accessibilityRole="header" style={styles.conflictTitle}>The file changed while you were editing.</Text>
          <Text style={styles.subtitle}>Compare both versions before choosing which source to keep.</Text>
          <View style={styles.tools}>
            <Tool label={showRemote ? "Show my draft" : "Show file version"} onPress={() => setShowRemote(!showRemote)} />
            <Tool label="Copy draft" onPress={() => void copy()} />
          </View>
        </View>}
        {editor && (conflict && showRemote ? <ScrollView style={styles.input}><Text selectable style={styles.source}>{editor.remoteText}</Text></ScrollView>
          : <SourceInput key={editor.scope + ":" + editor.generation} editor={editor} view={view} session={session}
              input={field} onEnd={endEditing} />)}
        {view.completions && <ScrollView style={styles.suggestions} keyboardShouldPersistTaps="handled">
          {view.completions.length === 0 && <Text style={styles.hint}>No suggestions at the cursor.</Text>}
          {view.completions.map((item, i) => <Pressable key={i} onPress={() => session.insert(item)} accessibilityRole="button"
            accessibilityLabel={item.label} style={styles.suggestion}>
            <Text style={styles.suggestionName}>{item.label}</Text><Text style={styles.subtitle}>{item.detail}</Text>
          </Pressable>)}
        </ScrollView>}
        {editor && <View style={styles.actions}>{conflict ? <>
          <Tool label="Use file version" onPress={() => choose(false)} />
          <Button label="Apply my draft" disabled={!available?.editable} onPress={() => choose(true)} />
        </> : <>
          <Tool label="Source tools" onPress={openTools} disabled={locked} />
          <Button label="Save" disabled={locked || !available?.editable || (!editor.dirty && view.busy !== "patch")}
            onPress={() => finishEditing(() => session.act("save"))} />
        </>}</View>}
      </SafeAreaView>
    </View>
  </Modal>
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.paper },
  safe: { flex: 1, width: "100%", maxWidth: 1000, alignSelf: "center" },
  heading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 8, gap: 12 },
  identity: { flex: 1 }, title: { color: colors.ink, fontSize: 20, fontWeight: "700" },
  subtitle: { color: colors.muted, fontSize: 14 },
  input: { flex: 1, backgroundColor: colors.surface, color: colors.ink, fontSize: 16, fontFamily: fonts.mono, padding: 14 },
  source: { color: colors.ink, fontSize: 16, fontFamily: fonts.mono },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 12, paddingVertical: 6 },
  tools: { flexDirection: "row", flexWrap: "wrap", gap: 8 }, tool: { minHeight: 44, paddingHorizontal: 8, justifyContent: "center" },
  toolText: { color: colors.accent, fontSize: 16, fontWeight: "600" }, dim: { opacity: 0.45 },
  loading: { flex: 1, justifyContent: "center" }, notice: { paddingHorizontal: 16, gap: 4 },
  error: { color: colors.danger, paddingHorizontal: 4, fontSize: 15 }, conflict: { paddingHorizontal: 16, gap: 6 },
  conflictTitle: { fontSize: 16, color: colors.ink, fontWeight: "600" },
  suggestions: { maxHeight: 160, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  suggestion: { minHeight: 48, justifyContent: "center", paddingHorizontal: 16, paddingVertical: 5 }, suggestionName: { color: colors.ink, fontWeight: "600" },
  hint: { color: colors.muted, padding: 12 },
})
