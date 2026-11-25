import { useEffect, useRef, useState, type ComponentRef } from "react"
import {
  AccessibilityInfo, Alert, Dimensions, Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, View,
} from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { COMMENT_MAX_LENGTH, commentLength, type CommentSheetState } from "../../shared/commentContract"
import { Button, colors, fonts } from "./theme"

interface CommentSheetProps {
  state: CommentSheetState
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
  state, sending, retryOnly, error, sentCount = 0, onSend, onClose, onWeb, onReveal,
}: CommentSheetProps) {
  const compose = state.mode === "compose"
  const [input, setInput] = useState({ text: "", sentCount })
  // A changed acknowledgement clears exactly the draft that was sent. An
  // error or an incoming comment leaves the current input intact.
  const draft = input.sentCount === sentCount ? input.text : ""
  const length = commentLength(draft)
  const composer = useRef<ComponentRef<typeof TextInput>>(null)
  const lastAck = useRef(sentCount)
  const [sheetTop, setSheetTop] = useState(0)

  useEffect(() => {
    if (sentCount === lastAck.current) return
    lastAck.current = sentCount
    AccessibilityInfo.announceForAccessibility("Comment posted")
  }, [sentCount])

  function leave(action: () => void) {
    if (sending) return
    if (draft.length === 0) {
      action()
      return
    }
    Alert.alert("Discard your draft?", retryOnly ? "Posting has not been confirmed." : "Your text has not been posted.", [
      { text: "Keep writing", style: "cancel" },
      { text: "Discard draft", style: "destructive", onPress: action },
    ])
  }

  function focusNewComment() {
    if (!compose || !state.canWrite) return
    void AccessibilityInfo.isScreenReaderEnabled().then(enabled => {
      if (!enabled) composer.current?.focus()
    })
  }

  return (
    <Modal visible presentationStyle="pageSheet" animationType="slide"
      allowSwipeDismissal={false} supportedOrientations={["portrait", "landscape"]}
      onShow={focusNewComment} onRequestClose={() => leave(onClose)}>
      <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={sheetTop} onLayout={({ nativeEvent }) => {
          // The keyboard is screen-relative and a page sheet starts below the status bar.
          setSheetTop(Math.max(0, Dimensions.get("screen").height - nativeEvent.layout.height))
        }}>
        <SafeAreaView style={styles.safe} accessibilityViewIsModal onAccessibilityEscape={() => leave(onClose)}>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content}
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            keyboardShouldPersistTaps="handled">
            <View style={styles.header}>
              <Text accessibilityRole="header" style={styles.title}>{compose ? "New comment" : "Comment thread"}</Text>
              <Button variant="quiet" label="Done" disabled={sending} onPress={() => leave(onClose)} />
            </View>
            <Text selectable style={styles.file}>{state.fileName}</Text>
            {state.quote.length > 0 && (
              <View style={styles.quote}>
                <Text selectable style={styles.quotation}>{state.quote}</Text>
              </View>
            )}
            {!state.attached && <Text style={styles.detail}>This passage has changed. The thread is detached.</Text>}
            {state.canReveal && <View style={styles.actions}>
              <Button variant="secondary" label="Show in document" disabled={sending} onPress={() => leave(onReveal)} />
            </View>}
            {state.moreMessages && <Text style={styles.detail}>Open More actions to read the full discussion.</Text>}
            {state.messages.map(message => (
              <View key={message.id} style={styles.message}>
                <Text style={styles.author}>{message.author}</Text>
                <Text selectable style={styles.body}>{message.body}</Text>
              </View>
            ))}
            {(state.canWrite || draft.length > 0) && <View style={styles.composer}>
              <Text style={styles.author}>{compose ? "Comment" : "Reply"}</Text>
              <TextInput ref={composer} accessibilityLabel={compose ? "Comment" : "Reply"}
                value={draft} onChangeText={text => setInput({ text, sentCount })}
                editable={state.canWrite && !sending && !retryOnly} multiline scrollEnabled
                placeholder={compose ? "Write a comment…" : "Write a reply…"} placeholderTextColor={colors.muted}
                selectionColor={colors.accent} style={styles.input} />
              {length.show && <Text style={length.over ? styles.error : styles.detail}>
                {length.count.toLocaleString()} / {COMMENT_MAX_LENGTH.toLocaleString()} characters
              </Text>}
            </View>}
            {!state.canWrite && <Text style={styles.detail}>{state.writeBlocked || "This thread is read-only."}</Text>}
            {!!error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
          </ScrollView>
          <View style={styles.footer}>
            {state.canWrite && <Button label={sending ? "Posting…" : retryOnly ? "Retry post" : compose ? "Post comment" : "Post reply"}
              disabled={sending || !length.sendable} onPress={() => { Keyboard.dismiss(); onSend(draft) }} />}
            <Button variant="quiet" label="More actions" disabled={sending} onPress={() => leave(onWeb)} />
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  scroll: { flex: 1, width: "100%", maxWidth: 700, alignSelf: "center" },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 28, gap: 12 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  title: { color: colors.ink, fontSize: 27, fontWeight: "700", letterSpacing: -0.8, flexShrink: 1 },
  file: { color: colors.muted, fontFamily: fonts.mono, fontSize: 13 },
  quote: { backgroundColor: colors.surface, borderLeftColor: colors.accent, borderLeftWidth: 3, padding: 14 },
  quotation: { color: colors.ink, fontSize: 17 },
  detail: { color: colors.muted, fontSize: 15 },
  message: { gap: 5, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  author: { color: colors.ink, fontSize: 16, fontWeight: "600" },
  body: { color: colors.ink, fontSize: 17 },
  composer: { gap: 8, paddingTop: 4 },
  input: { minHeight: 94, maxHeight: 190, borderWidth: 1, borderColor: colors.line, borderRadius: 8,
    backgroundColor: colors.surface, color: colors.ink, textAlignVertical: "top", fontSize: 17, padding: 12 },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  footer: { flexDirection: "row", flexWrap: "wrap", gap: 8, width: "100%", maxWidth: 700, alignSelf: "center",
    paddingHorizontal: 20, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  error: { color: colors.danger, fontSize: 15 },
})
