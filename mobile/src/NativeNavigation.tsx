import { requireNativeView } from "expo"
import { Platform, type NativeSyntheticEvent, type ViewProps } from "react-native"
import type { ProjectEntryKind } from "../../shared/projectBrowser"
import type { ChromeAction, ChromeInsets } from "../../shared/mobileChrome"
export type NavigationAction = { action: "home" | "projects" | "project" | "folder" | "openFile" | "projectSearch" | "moreFiles" | "searchProjects" | "category" | "createProject" | "manageProjects" | "openLink" | "reload" | "shareLink" | "copyLink" | "openBrowser" | "search" | "tools" | "files" | "save" | "file"; id?: string }
  | { action: "createEntry"; kind: ProjectEntryKind; key: string; folder: string; name: string }
type Props = ViewProps & {
  projectVisible: boolean;
  project: { projectId: string; createKey: string; title: string; folder: string; query: string; rows: import("../../shared/projectBrowser").ProjectRow[]; total: number; busy: boolean; error: string | null };
  library: { account: boolean; query: string; category: string; categories: { id: string; name: string }[] };
  workspaceVisible: boolean; documentTitle: string; documentStatus: string; focused: boolean; canSwipeBack: boolean;
  immersive: boolean; barHidden: boolean;
  fileActions: ChromeAction[]; showSave: boolean; saveEnabled: boolean;
  filesAvailable: boolean; canInsert: boolean; canShareLink: boolean; canvas: boolean;
  onAction(event: NativeSyntheticEvent<NavigationAction>): void;
  onInsets(event: NativeSyntheticEvent<ChromeInsets>): void;
}
export const NativeNavigation = Platform.OS === "ios" ? requireNativeView<Props>("WorkspaceNavigation") : null
