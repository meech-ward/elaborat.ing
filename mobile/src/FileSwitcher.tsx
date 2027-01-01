import { randomUUID } from "expo-crypto"
import { useEffect, useMemo, useState } from "react"
import { ActivityIndicator, Alert, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { chooseFileScript, fileQueryScript, fileStatusScript, readFileReport, type FileRow, type FileScope } from "./fileList"
import { Button, Chevron, colors, fonts } from "./theme"

type Page = {
  key: string; id: string; query: string; offset: number; rows: FileRow[]; total: number; waiting: boolean; failed: boolean
}

export function useFileSwitcher(origin: string, capability: string, currentUrl: string, inject: (script: string) => void) {
  const [scope, setScope] = useState<FileScope | null>(null)
  const [panel, setPanel] = useState<Page | null>(null)
  const available = !!scope && origin + scope.route === currentUrl
  const script = useMemo(() => fileStatusScript(origin, capability, Platform.OS === "ios"), [origin, capability])
  function reset() { setScope(null); setPanel(null) }
  function receive(url: string, raw: string) {
    const data = readFileReport(origin, capability, url, raw)
    if (!data) return false
    if (data.type === "project-status") return true
    if (data.type === "file-status") {
      setScope(data.scope)
      setPanel(previous => previous && data.scope?.key === previous.key ? previous : null)
    } else if (data.type === "file-missing") {
      if (data.key === scope?.key) Alert.alert("File unavailable", "The project's file list has changed. Open Files to choose again.")
    } else {
      const { key, id, page } = data
      setPanel(previous => {
        if (!previous || previous.key !== key || previous.id !== id) return previous
        return page ? { ...previous, ...page, waiting: false, failed: false } : null
      })
    }
    return true
  }
  function search(query: string, offset: number) {
    if (!available || !scope) return
    const { key } = scope
    const id = randomUUID()
    setPanel({ key, id, query, offset, rows: [], total: 0, waiting: true, failed: false })
    inject(fileQueryScript(origin, capability, key, id, query, offset))
  }
  useEffect(() => {
    if (!panel?.waiting) return
    const id = panel.id
    const timer = setTimeout(() => {
      setPanel(p => p?.id === id && p.waiting ? { ...p, waiting: false, failed: true } : p)
    }, 5000)
    return () => clearTimeout(timer)
  }, [panel])
  function choose(row: FileRow) {
    if (!available || !scope || panel?.key !== scope.key) return
    Keyboard.dismiss()
    setPanel(null)
    inject(chooseFileScript(origin, capability, scope.key, row.path))
  }
  return { available, script, receive, reset, search, choose, open: () => search("", 0),
    close: () => setPanel(null), page: available && scope?.key === panel?.key ? panel : null }
}

type Controller = ReturnType<typeof useFileSwitcher>
const fileLabels = { note: "Note", diagram: "Diagram", drawing: "Drawing", image: "Image", text: "Text" }

export function FileSwitcher({ controller, onManage }: { controller: Controller; onManage?: () => void }) {
  const { page } = controller
  return <Modal visible={!!page} presentationStyle="pageSheet" animationType="slide" onRequestClose={controller.close}
    supportedOrientations={["portrait", "landscape"]}>
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.panel}>
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.title}>Project files</Text>
          <Button variant="quiet" label="Done" onPress={controller.close} />
        </View>
        {page && <>
          {onManage && <Button variant="quiet" label="Manage files" onPress={() => { Keyboard.dismiss(); controller.close(); onManage() }} />}
          <TextInput accessibilityLabel="Filter project files" placeholder="Find a file by name or path" placeholderTextColor={colors.muted}
            autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" maxLength={200}
            value={page.query} onChangeText={query => controller.search(query, 0)} style={styles.search} />
          {page.waiting ? <ActivityIndicator style={styles.empty} accessibilityLabel="Loading project files" color={colors.accent} />
            : page.failed ? <View style={styles.empty}><Text style={styles.detail}>The file list did not respond.</Text>
              <Button variant="secondary" label="Try again" onPress={() => controller.search(page.query, page.offset)} /></View>
            : <FlatList data={page.rows} keyboardShouldPersistTaps="handled" keyExtractor={row => row.path}
              ListEmptyComponent={<Text style={styles.empty}>{page.query ? "No matching files." : "No files in this project."}</Text>}
              renderItem={({ item }) => {
                const split = item.path.lastIndexOf("/")
                return <Pressable accessibilityRole="button" accessibilityLabel={`Open ${item.path}`} onPress={() => controller.choose(item)}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                  <View style={styles.rowText}>
                    <Text style={styles.filename}>{item.path.slice(split + 1)}</Text>
                    <Text style={styles.detail}>{fileLabels[item.kind]}{split >= 0 ? " · " + item.path.slice(0, split) : ""}</Text>
                  </View>
                  <Chevron color={colors.muted} />
                </Pressable>
              }} />}
          {!page.waiting && !page.failed && (page.offset > 0 || page.rows.length < page.total) && <View style={styles.footer}>
            <Button variant="quiet" label="Previous" disabled={page.offset === 0} onPress={() => controller.search(page.query, Math.max(0, page.offset - 32))} />
            <Text style={styles.detail}>{page.offset + (page.rows.length ? 1 : 0)}–{page.offset + page.rows.length} of {page.total}</Text>
            <Button variant="quiet" label="Next" disabled={page.offset + page.rows.length >= page.total} onPress={() => controller.search(page.query, page.offset + page.rows.length)} />
          </View>}
        </>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.paper },
  panel: { flex: 1, width: "100%", maxWidth: 700, alignSelf: "center", paddingHorizontal: 20 },
  header: { minHeight: 66, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { color: colors.ink, fontSize: 27, fontWeight: "700", letterSpacing: -0.8, flexShrink: 1 },
  search: { minHeight: 46, backgroundColor: colors.surface, color: colors.ink, fontSize: 16, borderColor: colors.line, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, marginBottom: 12 },
  row: { minHeight: 62, paddingVertical: 10, paddingRight: 5, gap: 12, borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", alignItems: "center" },
  rowText: { flex: 1, gap: 3 },
  filename: { fontSize: 16, fontWeight: "600", color: colors.ink },
  detail: { color: colors.muted, fontFamily: fonts.mono, fontSize: 12 },
  pressed: { opacity: 0.6 },
  empty: { paddingVertical: 22, color: colors.muted, gap: 12, alignItems: "flex-start" },
  footer: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center" },
})
