import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef } from "react"
import {
  AccessibilityInfo, Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { COMMENT_MAX_LENGTH, commentLength, type CommentSheetState } from "../../shared/commentContract"
import type { CommentInput } from "./commentSession"
import { Button, colors as defaultColors, fonts, useColors } from "./theme"

interface CommentSheetProps {
  state: CommentSheetState
  input: CommentInput
  onInput: (input: CommentInput) => void
  sending: boolean
  retryOnly: boolean
  error: string | null
  sentCount?: number
  onSend: (body: string) => void
  onClose: () => void
  onWeb: () => void
  onReveal: () => void
}

export function CommentSheet({
  state, input, onInput, sending, retryOnly, error, sentCount = 0, onSend, onClose, onWeb, onReveal,
}: CommentSheetProps) {
  const colors = useColors()
  const styles = useMemo(() => makeStyles(colors), [colors])
  const compose = state.mode === "compose"
  const draft = input.text
  const length = commentLength(draft)
  const composer = useRef<ComponentRef<typeof TextInput>>(null)
  const lastAck = useRef(sentCount)
  const [sheetTop, setSheetTop] = useState(0)
  const sheetRef = useRef<ComponentRef<typeof View>>(null)
  const window = useWindowDimensions()
  const [keyboardOpen, setKeyboardOpen] = useState(Keyboard.isVisible())
  const largeText = window.fontScale >= 1.5
  const compact = keyboardOpen && (window.width > window.height || largeText)
  const inlineActions = compact && window.width > window.height
  const contentWidth = 700 * Math.max(1, window.fontScale)
  const liveInput = useRef(input)
  const positionedInput = useRef("")
  const inputKey = `${state.scope}:${sentCount}`
  useLayoutEffect(() => { liveInput.current = input }, [input])
  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardOpen(true))
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardOpen(false))
    const hidden = Keyboard.addListener("keyboardDidHide", () => setKeyboardOpen(false))
    return () => { show.remove(); hide.remove(); hidden.remove() }
  }, [])
  function measureSheet() {
    // Only iOS has a page-sheet presentation gap. Android's changing keyboard
    // height must not become an additional offset.
    if (Platform.OS !== "ios") return
    sheetRef.current?.measureInWindow((_x, y, width, height) => {
      // A page sheet's local window may report y=0. Keyboard coordinates
      // still include the gap above its presented frame.
      const presentedTop = (window.height - height) / (width >= window.width - 1 ? 1 : 2)
      setSheetTop(Math.max(0, y, presentedTop))
    })
  }

  useEffect(() => {
    if (sentCount === lastAck.current) return
    lastAck.current = sentCount
    AccessibilityInfo.announceForAccessibility("Comment posted")
  }, [sentCount])

  function leave(action: () => void) {
    if (sending) return
    Keyboard.dismiss()
    action()
  }

  function focusNewComment() {
    if (!compose || !state.canWrite) return
    void AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
      if (!enabled) composer.current?.focus()
    })
  }

  const sendLabel = sending ? "Posting…" : retryOnly ? "Retry post" : compose ? "Post comment" : "Post reply"
  const sendButton = state.canWrite && <Button palette={colors} label={compact || largeText ? sending ? "Posting…" : retryOnly ? "Retry" : "Post" : sendLabel}
    accessibilityLabel={sendLabel} disabled={sending || !length.sendable}
    onPress={() => { Keyboard.dismiss(); setKeyboardOpen(false); onSend(liveInput.current.text) }} />

  return (
    <Modal visible presentationStyle="pageSheet" animationType="slide"
      allowSwipeDismissal={false} supportedOrientations={["portrait", "landscape"]}
      onShow={() => { measureSheet(); focusNewComment() }} onRequestClose={() => leave(onClose)}>
      <View ref={sheetRef} style={styles.safe} onLayout={measureSheet}>
      <KeyboardAvoidingView style={styles.safe} behavior="padding" keyboardVerticalOffset={sheetTop}>
        <SafeAreaView style={styles.safe} accessibilityViewIsModal onAccessibilityEscape={() => leave(onClose)}>
          <ScrollView style={[styles.scroll, { maxWidth: contentWidth }]} contentContainerStyle={[styles.content, compact && styles.compactContent]}
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            keyboardShouldPersistTaps="handled">
            <View style={styles.header}>
              {compact ? <Text numberOfLines={largeText ? 1 : 2} ellipsizeMode="tail" style={[styles.quotation, { flex: 1, flexShrink: 1 }]}>{state.quote || state.fileName}</Text>
                : <Text accessibilityRole="header" style={styles.title}>{compose ? "New comment" : "Comment thread"}</Text>}
              <Button palette={colors} variant="quiet" label="Done" disabled={sending} onPress={() => leave(onClose)} />
            </View>
            {!compact && <Text selectable style={styles.file}>{state.fileName}</Text>}
            {!compact && state.quote.length > 0 && (
              <View style={styles.quote}>
                <Text selectable style={styles.quotation}>{state.quote}</Text>
              </View>
            )}
            {!state.attached && <Text style={styles.detail}>This passage has changed. The thread is detached.</Text>}
            {!compact && state.canReveal && <View style={styles.actions}>
              <Button palette={colors} variant="secondary" label="Show in document" disabled={sending} onPress={() => leave(onReveal)} />
            </View>}
            {state.moreMessages && <Text style={styles.detail}>Open More actions to read the full discussion.</Text>}
            {state.messages.map(message => (
              <View key={message.id} style={styles.message}>
                <Text style={styles.author}>{message.author}</Text>
                <Text selectable style={styles.body}>{message.body}</Text>
              </View>
            ))}
          </ScrollView>
            {(state.canWrite || draft.length > 0) && <View style={[styles.composer, { paddingHorizontal: 20, maxWidth: contentWidth, maxHeight: inlineActions ? undefined : "45%" }]}>
              {!compact && <Text style={styles.author}>{compose ? "Comment" : "Reply"}</Text>}
              <View style={inlineActions ? styles.inputRow : undefined}>
              <TextInput key={inputKey} ref={composer} testID="comment-composer" accessibilityLabel={compose ? "Comment" : "Reply"}
                defaultValue={draft}
                onLayout={() => {
                  if (positionedInput.current === inputKey) return
                  positionedInput.current = inputKey
                  composer.current?.setSelection(input.selection.start, input.selection.end)
                }}
                onChangeText={text => {
                  const before = liveInput.current
                  const at = Math.max(0, before.selection.end + text.length - before.text.length)
                  const next = { text, selection: { start: at, end: at } }
                  liveInput.current = next; onInput(next)
                }}
                onSelectionChange={({ nativeEvent }) => {
                  const next = { text: liveInput.current.text, selection: nativeEvent.selection }
                  liveInput.current = next; onInput(next)
                }}
                editable={state.canWrite && !sending && !retryOnly} multiline scrollEnabled disableFullscreenUI
                placeholder={compose ? "Write a comment…" : "Write a reply…"} placeholderTextColor={colors.muted}
                selectionColor={colors.accent} style={[styles.input, inlineActions && styles.compactInput,
                  inlineActions && { maxHeight: Math.max(48, 21 * window.fontScale + 12) }]} />
                {inlineActions && <>{sendButton}<Button palette={colors} variant="quiet" label="More" accessibilityLabel="More actions" disabled={sending} onPress={() => leave(onWeb)} /></>}
              </View>
              {length.show && <Text style={length.over ? styles.error : styles.detail}>
                {length.count.toLocaleString()} / {COMMENT_MAX_LENGTH.toLocaleString()} characters
              </Text>}
            </View>}
            {!state.canWrite && <Text style={styles.detail}>{state.writeBlocked || "This thread is read-only."}</Text>}
            {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
          {!inlineActions && <View style={[styles.footer, { maxWidth: contentWidth }]}>
            {sendButton}
            <Button palette={colors} variant="quiet" label={largeText ? "More" : "More actions"} accessibilityLabel="More actions" disabled={sending} onPress={() => leave(onWeb)} />
          </View>}
        </SafeAreaView>
      </KeyboardAvoidingView>
      </View>
    </Modal>
  )
}

const makeStyles = (colors: typeof defaultColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  scroll: { flex: 1, width: "100%", maxWidth: 700, alignSelf: "center" },
  content: { width: "100%", paddingHorizontal: 20, paddingTop: 16, paddingBottom: 28, gap: 12 },
  compactContent: { paddingTop: 0, paddingBottom: 0 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  title: { color: colors.ink, fontSize: 27, fontWeight: "700", letterSpacing: -0.8, flexShrink: 1 },
  file: { color: colors.muted, fontFamily: fonts.mono, fontSize: 13 },
  quote: { backgroundColor: colors.surface, borderLeftColor: colors.accent, borderLeftWidth: 3, padding: 14 },
  quotation: { color: colors.ink, fontSize: 17 },
  detail: { color: colors.muted, fontSize: 15 },
  message: { gap: 5, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  author: { color: colors.ink, fontSize: 16, fontWeight: "600" },
  body: { color: colors.ink, fontSize: 17 },
  composer: { gap: 8, paddingTop: 4, width: "100%", maxWidth: 700, alignSelf: "center" },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingBottom: 8 },
  compactInput: { flex: 1, paddingVertical: 6 },
  input: { minHeight: 48, maxHeight: 190, flexShrink: 1, borderWidth: 1, borderColor: colors.line, borderRadius: 8,
    backgroundColor: colors.surface, color: colors.ink, textAlignVertical: "top", fontSize: 17, padding: 12 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  footer: { flexDirection: "row", flexWrap: "wrap", gap: 8, width: "100%", maxWidth: 700, alignSelf: "center",
    paddingHorizontal: 20, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  error: { color: colors.danger, fontSize: 15 },
})
