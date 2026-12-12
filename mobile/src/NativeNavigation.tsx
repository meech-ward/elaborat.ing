import { requireNativeView } from "expo"
import { Platform, type NativeSyntheticEvent, type ViewProps } from "react-native"
import type { ChromeAction, ChromeInsets } from "../../shared/mobileChrome"
export type NavigationAction = { action: "home" | "search" | "tools" | "files" | "save" | "file"; id?: string }
type Props = ViewProps & {
  workspaceVisible: boolean; documentTitle: string; documentStatus: string; focused: boolean; canSwipeBack: boolean;
  immersive: boolean; barHidden: boolean;
  fileActions: ChromeAction[]; showSave: boolean; saveEnabled: boolean;
  filesAvailable: boolean;
  onAction(event: NativeSyntheticEvent<NavigationAction>): void;
  onInsets(event: NativeSyntheticEvent<ChromeInsets>): void;
}
export const NativeNavigation = Platform.OS === "ios" ? requireNativeView<Props>("WorkspaceNavigation") : null
