import { DynamicColorIOS, Platform, Pressable, StyleSheet, Text, View, type ColorValue } from "react-native"

function tone(light: string, dark: string): ColorValue {
  return Platform.OS === "ios" ? DynamicColorIOS({ light, dark }) : light
}

export const colors = {
  paper: tone("#F6F8F4", "#131815"),
  surface: tone("#FFFFFF", "#1D2520"),
  ink: tone("#131A16", "#EFF6F0"),
  muted: tone("#536059", "#ACBCB2"),
  line: tone("#CBD4CD", "#47574D"),
  accent: tone("#086740", "#86DCAB"),
  danger: tone("#A13524", "#FFACA0"),
  green: "#3ECF8E",
}

export const fonts = {
  mono: Platform.select({ ios: "Menlo", default: "monospace" }),
}

export function Button({ label, onPress, variant = "primary", disabled = false }: {
  label: string
  onPress: () => void
  variant?: "primary" | "secondary" | "quiet"
  disabled?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.button, s[variant], pressed && s.pressed, disabled && s.disabled,
      ]}
    >
      <Text style={[s.buttonLabel, variant === "primary" && s.primaryLabel]}>{label}</Text>
    </Pressable>
  )
}

export function Chevron({ back = false, color = colors.accent }: { back?: boolean; color?: ColorValue }) {
  return <View style={[s.chevron, { borderColor: color, transform: [{ rotate: back ? "-135deg" : "45deg" }] }]} />
}

export function Brand() {
  return (
    <View accessible accessibilityLabel="elaborat.ing" style={s.brand}>
      <View style={s.brandBlock}><View style={s.brandDiamond} /></View>
      <Text style={s.brandName}>elaborat<Text style={s.brandSuffix}>.ing</Text></Text>
    </View>
  )
}

const s = StyleSheet.create({
  button: { minHeight: 44, paddingHorizontal: 17, paddingVertical: 11, alignItems: "center", justifyContent: "center", borderWidth: 1, borderRadius: 7 },
  primary: { backgroundColor: colors.accent, borderColor: colors.accent },
  secondary: { backgroundColor: colors.surface, borderColor: colors.line },
  quiet: { borderColor: "transparent" },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.5 },
  buttonLabel: { color: colors.accent, fontSize: 15, fontWeight: "600", flexShrink: 1 },
  primaryLabel: { color: colors.surface },
  chevron: { width: 8, height: 8, borderTopWidth: 1.7, borderRightWidth: 1.7 },
  brand: { flexDirection: "row", alignItems: "center", gap: 9, flexShrink: 1 },
  brandBlock: { width: 26, height: 26, alignItems: "center", justifyContent: "center", borderRadius: 5, backgroundColor: "#131413" },
  brandDiamond: { width: 12, height: 12, transform: [{ rotate: "45deg" }], borderColor: colors.green, borderWidth: 1.8 },
  brandName: { color: colors.ink, fontWeight: "700", fontSize: 20, letterSpacing: -0.85, flexShrink: 1 },
  brandSuffix: { color: colors.accent },
})
