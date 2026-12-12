import { randomUUID } from "expo-crypto"
import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { ActivityIndicator, FlatList, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, ScrollView } from "react-native"
import { type LibraryPage, type LibraryRow } from "../../shared/libraryContract"
import { libraryInstallScript } from "./libraryBridge"
import { createLibrarySession } from "./librarySession"
import { appendLibraryPage } from "./libraryPages"
import { Brand, Button, Chevron, colors, fonts } from "./theme"

export function useLibrary(origin: string, capability: string, currentUrl: string, inject: (js: string) => void) {
  const session = useMemo(() => createLibrarySession(origin, capability, inject, randomUUID), [origin, capability, inject])
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  const script = useMemo(() => Platform.OS === "ios" ? libraryInstallScript(origin, capability) : "", [origin, capability])
  useEffect(() => () => session.reset(), [session])
  const available = Platform.OS === "ios" && view.active && !!view.page && currentUrl === origin + "/"
  return { ...session, ...view, available, visible: available && !view.hidden, script }
}

type Controller = ReturnType<typeof useLibrary>
function ProjectRow({ row, disabled, open }: { row: LibraryRow; disabled: boolean; open: () => void }) {
  const labels = [row.archived && "Archived", ...(row.categories ?? []), row.status].filter(Boolean).join(" · ")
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
  const [category, setCategory] = useState<string | null>(page.category ?? null)
  const [pages, setPages] = useState(() => appendLibraryPage(null, page))
  const [requestedOffset, setRequestedOffset] = useState(0)
  if (pages.page !== page) setPages(appendLibraryPage(pages, page))
  if (category && page.categories && !page.categories.some(item => item.id === category)) setCategory(null)
  const inputLocked = !controller.active || controller.busy || controller.uncertain
  const full = () => { Keyboard.dismiss(); controller.fullLibrary() }
  const search = (value: string, offset = 0, nextCategory = category) => {
    setQuery(value)
    setCategory(nextCategory)
    setRequestedOffset(offset)
    controller.action(page.scope, { action: "search", query: value, offset, category: nextCategory })
  }
  const create = () => {
    Keyboard.dismiss()
    controller.action(page.scope, { action: "create", title })
  }
  const failure = controller.error ?? page.error
  const account = page.kind === "account"
  return <View style={s.screen} accessibilityViewIsModal>
    <View style={s.panel}>
      {account && <View style={s.header}>
        <Text accessibilityRole="header" style={s.title}>Projects</Text>
        <Button label="Manage" variant="quiet" onPress={full} />
      </View>}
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
        {!!page.categories?.length && <View><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.categories}>
          {[{ id: "", name: "All projects" }, ...page.categories].map(item => <Pressable key={item.id} accessibilityRole="button"
            accessibilityState={{ selected: (category ?? "") === item.id }} onPress={() => search(query, 0, item.id || null)}
            style={[s.category, (category ?? "") === item.id && s.categorySelected]}>
            <Text style={s.categoryText}>{item.name}</Text>
          </Pressable>)}
        </ScrollView></View>}
        {!page.loaded || page.query !== query || (page.category ?? null) !== category ? <ActivityIndicator style={s.loading} color={colors.accent} accessibilityLabel="Loading projects" /> :
          <FlatList keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" data={pages.rows} keyExtractor={row => row.id}
            contentContainerStyle={{ paddingRight: 12, paddingBottom: 24 }} scrollIndicatorInsets={{ right: -6 }}
            onEndReachedThreshold={0.4} onEndReached={() => {
              const next = page.offset + page.rows.length
              if (!inputLocked && next < page.total && next !== requestedOffset) search(query, next)
            }}
            renderItem={({ item }) => <ProjectRow row={item} disabled={inputLocked} open={() => {
              Keyboard.dismiss()
              controller.action(page.scope, { action: "open", projectId: item.id })
            }} />}
            ListEmptyComponent={<Text style={s.noticeText}>{query ? "No matching projects." : "No projects yet."}</Text>}
            ListFooterComponent={requestedOffset > page.offset ? failure ? <Button label="Retry loading projects" variant="quiet" onPress={() => search(query, requestedOffset)} /> : <ActivityIndicator color={colors.accent} accessibilityLabel="Loading more projects" style={s.loading} /> : undefined} />}
      </> : <ScrollView contentContainerStyle={s.guest} keyboardShouldPersistTaps="handled">
        <Brand />
        <View style={s.welcomeCard} accessible accessibilityLabel="Notes, drawings and diagrams, together in your projects">
          <Text style={s.eyebrow}>YOUR NEXT IDEA</Text>
          <Text style={s.sampleTitle}>Give it room to grow.</Text>
          <View style={s.sampleLine} /><View style={[s.sampleLine, { width: "72%" }]} />
          <View style={s.sampleDiagram}><View style={s.sampleNode} /><View style={s.sampleConnector} /><View style={s.sampleNode} /></View>
          <Text style={s.detail}>Notes · Drawings · Diagrams</Text>
        </View>
        <Text accessibilityRole="header" style={s.welcomeTitle}>Make space for your ideas.</Text>
        <Text style={s.welcomeBody}>Write, draw and diagram in one place. Pick up your projects on any device.</Text>
        <View style={s.welcomeActions}>
          <Button label="Sign in" disabled={inputLocked} onPress={() => controller.action(page.scope, { action: "sign-in" })} />
          <Button label="Start writing" variant="secondary" disabled={inputLocked} onPress={() => controller.action(page.scope, { action: "local" })} />
          <Button label="Create account" variant="quiet" disabled={inputLocked} onPress={() => controller.action(page.scope, { action: "sign-up" })} />
        </View>
        <Text style={s.detail}>Try it without an account. Your work stays on this iPhone until you sign up.</Text>
      </ScrollView>}
    </View>
  </View>
}

export function LibraryScreen({ controller }: { controller: Controller }) {
  return controller.visible && controller.page ? <Home key={controller.page.identity ?? controller.page.scope} controller={controller} page={controller.page} /> : null
}

const s = StyleSheet.create({
  screen: { ...StyleSheet.absoluteFill, backgroundColor: colors.paper },
  panel: { flex: 1, width: "100%", maxWidth: 700, alignSelf: "center", paddingHorizontal: 18 },
  header: { minHeight: 54, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { color: colors.ink, fontSize: 29, fontWeight: "700", letterSpacing: -0.8, flexShrink: 1 },
  guest: { flexGrow: 1, paddingVertical: 24, paddingHorizontal: 6, justifyContent: "center", gap: 20 },
  welcomeTitle: { color: colors.ink, fontSize: 32, lineHeight: 37, fontWeight: "700", letterSpacing: -1 },
  welcomeBody: { color: colors.muted, fontSize: 17, lineHeight: 25 },
  welcomeActions: { gap: 10 },
  welcomeCard: { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, borderRadius: 16, backgroundColor: colors.surface, padding: 22, gap: 12 },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "700", letterSpacing: 1.5 },
  sampleTitle: { color: colors.ink, fontSize: 21, fontWeight: "600", letterSpacing: -0.4 },
  sampleLine: { height: 5, borderRadius: 3, backgroundColor: colors.line, width: "90%" },
  sampleDiagram: { flexDirection: "row", alignItems: "center", paddingVertical: 10 },
  sampleNode: { width: 62, height: 32, borderColor: colors.accent, borderWidth: 1.5, borderRadius: 8 },
  sampleConnector: { width: 36, height: 1.5, backgroundColor: colors.accent },
  categories: { gap: 8, paddingVertical: 10, paddingRight: 12 },
  category: { minHeight: 44, paddingHorizontal: 14, justifyContent: "center", borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  categorySelected: { backgroundColor: colors.surface, borderColor: colors.accent },
  categoryText: { color: colors.ink, fontSize: 15 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center", marginVertical: 4 },
  input: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 8, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, color: colors.ink, fontSize: 17 },
  search: { minWidth: 130, flex: 1 },
  create: { marginVertical: 10, gap: 4 },
  loading: { padding: 28 },
  notice: { paddingVertical: 6, gap: 8, alignItems: "flex-start" },
  noticeText: { color: colors.muted, fontSize: 16, marginVertical: 8 },
  error: { color: colors.danger, fontSize: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 66, paddingVertical: 12, paddingRight: 8, borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
  rowText: { flex: 1, gap: 3 },
  project: { color: colors.ink, fontSize: 18, fontWeight: "600" },
  detail: { color: colors.muted, fontFamily: fonts.mono, fontSize: 13 },
  pressed: { opacity: 0.65 },
})
