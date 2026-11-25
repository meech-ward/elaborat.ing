import { randomUUID } from "expo-crypto"
import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { ActivityIndicator, FlatList, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native"
import { LIBRARY_PAGE_SIZE, type LibraryPage, type LibraryRow } from "../../shared/libraryContract"
import { libraryInstallScript } from "./libraryBridge"
import { createLibrarySession } from "./librarySession"
import { Button, Chevron, colors, fonts } from "./theme"

export function useLibrary(origin: string, capability: string, currentUrl: string, inject: (js: string) => void) {
  const session = useMemo(() => createLibrarySession(origin, capability, inject, randomUUID), [origin, capability, inject])
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  const script = useMemo(() => Platform.OS === "ios" ? libraryInstallScript(origin, capability) : "", [origin, capability])
  useEffect(() => () => session.reset(), [session])
  const available = Platform.OS === "ios" && !!view.page && currentUrl === origin + "/"
  return { ...session, ...view, available, visible: available && !view.hidden, script }
}

type Controller = ReturnType<typeof useLibrary>
function ProjectRow({ row, disabled, open }: { row: LibraryRow; disabled: boolean; open: () => void }) {
  const labels = [row.archived && "Archived", row.role, row.status].filter(Boolean).join(" · ")
  return <Pressable accessibilityRole="button" accessibilityLabel={`${row.title}, ${labels}`}
    accessibilityState={{ disabled: disabled || !row.available }} disabled={disabled || !row.available} onPress={open}
    style={({ pressed }) => [s.row, pressed && s.pressed]}>
    <View style={s.rowText}>
      <Text style={s.project}>{row.title}</Text>
      <Text style={s.detail}>{labels}</Text>
    </View>
    {row.available && <Chevron />}
  </Pressable>
}

function Home({ controller, page }: { controller: Controller; page: LibraryPage }) {
  const [query, setQuery] = useState(page.query)
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState("")
  const inputLocked = controller.busy || controller.uncertain
  const full = () => { Keyboard.dismiss(); controller.fullLibrary() }
  const search = (value: string, offset = 0) => {
    setQuery(value)
    controller.action(page.scope, { action: "search", query: value, offset })
  }
  const create = () => {
    Keyboard.dismiss()
    controller.action(page.scope, { action: "create", title })
  }
  const failure = controller.error ?? page.error
  const account = page.kind === "account"
  return <View style={s.screen} accessibilityViewIsModal>
    <View style={s.panel}>
      <View style={s.header}>
        <Text accessibilityRole="header" style={s.title}>Projects</Text>
        <Button label="Full library" variant="quiet" onPress={full} />
      </View>
      {failure && <View style={s.notice}>
        <Text accessibilityRole="alert" style={s.error}>{failure}</Text>
        {controller.uncertain && <Button label="Check request" variant="secondary" onPress={controller.retry} />}
      </View>}
      {account ? <>
        {page.offline && <Text style={s.noticeText}>Offline. Changes stay on this iPhone until they sync.</Text>}
        {(page.invitations > 0 || page.deleted > 0) && <View style={s.notice}>
          {page.invitations > 0 && <Button label={`Review invitations (${page.invitations})`} variant="secondary" onPress={full} />}
          {page.deleted > 0 && <Button label={`Review deleted projects (${page.deleted})`} variant="secondary" onPress={full} />}
        </View>}
        <View style={s.actions}>
          <TextInput accessibilityLabel="Search projects" placeholder="Search projects" placeholderTextColor={colors.muted}
            editable={!inputLocked} autoCorrect={false} autoCapitalize="none" clearButtonMode="while-editing" maxLength={200}
            returnKeyType="search" value={query} onChangeText={value => search(value)} style={[s.input, s.search]} />
          {!creating && <Button label="New project" onPress={() => { Keyboard.dismiss(); setCreating(true) }} disabled={inputLocked} />}
        </View>
        {creating && <View style={s.create}>
          <TextInput accessibilityLabel="Project title" autoFocus placeholder="Project title" placeholderTextColor={colors.muted}
            editable={!inputLocked} value={title} onChangeText={setTitle} onSubmitEditing={create} returnKeyType="done"
            style={s.input} />
          <View style={s.actions}>
            <Button label="Create project" onPress={create} disabled={inputLocked || Array.from(title).length > 160} />
            <Button label="Cancel" variant="quiet" disabled={inputLocked} onPress={() => { Keyboard.dismiss(); setCreating(false); setTitle("") }} />
          </View>
          {Array.from(title).length > 160 && <Text style={s.error}>Use a title with up to 160 characters.</Text>}
        </View>}
        {!page.loaded || page.query !== query ? <ActivityIndicator style={s.loading} color={colors.accent} accessibilityLabel="Loading projects" /> :
          <FlatList keyboardShouldPersistTaps="handled" data={page.rows} keyExtractor={row => row.id}
            renderItem={({ item }) => <ProjectRow row={item} disabled={inputLocked} open={() => {
              Keyboard.dismiss()
              controller.action(page.scope, { action: "open", projectId: item.id })
            }} />}
            ListEmptyComponent={<Text style={s.noticeText}>{query ? "No matching projects." : "No projects yet."}</Text>}
            ListFooterComponent={page.total > LIBRARY_PAGE_SIZE ? <View style={s.paging}>
              <Button label="Previous" variant="quiet" disabled={page.offset === 0 || inputLocked} onPress={() => search(query, page.offset - LIBRARY_PAGE_SIZE)} />
              <Text style={s.detail}>{page.offset + 1}–{page.offset + page.rows.length} of {page.total}</Text>
              <Button label="Next" variant="quiet" disabled={page.offset + page.rows.length >= page.total || inputLocked} onPress={() => search(query, page.offset + LIBRARY_PAGE_SIZE)} />
            </View> : undefined} />}
      </> : <View style={s.guest}>
        <Text accessibilityRole="header" style={s.project}>On this iPhone</Text>
        <Text style={s.noticeText}>Start a local project, or sign in to open your projects across devices.</Text>
        <Button label="Start writing" disabled={inputLocked} onPress={() => controller.action(page.scope, { action: "local" })} />
        <View style={s.actions}>
          <Button label="Sign in" variant="secondary" disabled={inputLocked} onPress={() => controller.action(page.scope, { action: "sign-in" })} />
          <Button label="Create account" variant="quiet" disabled={inputLocked} onPress={() => controller.action(page.scope, { action: "sign-up" })} />
        </View>
      </View>}
    </View>
  </View>
}

export function LibraryScreen({ controller }: { controller: Controller }) {
  return controller.visible && controller.page ? <Home key={controller.page.scope} controller={controller} page={controller.page} /> : null
}

const s = StyleSheet.create({
  screen: { ...StyleSheet.absoluteFill, backgroundColor: colors.paper },
  panel: { flex: 1, width: "100%", maxWidth: 700, alignSelf: "center", paddingHorizontal: 18 },
  header: { minHeight: 68, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { color: colors.ink, fontSize: 29, fontWeight: "700", letterSpacing: -0.8, flexShrink: 1 },
  guest: { paddingVertical: 20, alignItems: "flex-start", gap: 14 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", marginVertical: 4 },
  input: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, color: colors.ink, fontSize: 17 },
  search: { minWidth: 130, flex: 1 },
  create: { marginVertical: 10, gap: 4 },
  loading: { padding: 28 },
  notice: { paddingVertical: 6, gap: 8, alignItems: "flex-start" },
  noticeText: { color: colors.muted, fontSize: 16, marginVertical: 8 },
  error: { color: colors.danger, fontSize: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 66, paddingVertical: 12, paddingRight: 5, borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
  rowText: { flex: 1, gap: 3 },
  project: { color: colors.ink, fontSize: 18, fontWeight: "600" },
  detail: { color: colors.muted, fontFamily: fonts.mono, fontSize: 13 },
  pressed: { opacity: 0.65 },
  paging: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "space-between", alignItems: "center", marginVertical: 12 },
})
