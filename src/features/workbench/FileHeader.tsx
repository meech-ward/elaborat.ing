import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useNativeFileHeader } from "./nativeChrome";
import { MoreHorizontal, Save } from "lucide-react";
import {
  ActionMenu,
  PhoneHeader,
  RoundIconButton,
  SaveButton,
  ViewSwitch,
  isApplePlatform,
  viewLabel,
  viewShortcut,
  EDITOR_VIEWS,
  type EditorView,
  type MenuChoice,
  type MenuEntry,
  type ViewNames,
} from "@/features/design-system";
import { CommentsToggle } from "@/features/comments";
import { AssistantToggle } from "@/features/assistant";
import { TablineActions, useDesktopFrame, useFileActions } from "./tabline";
import { useFileStatus } from "./fileStatus";
import { useFileHistory } from "../file-history/context";
import { useWorkbenchPresentation } from "./WorkbenchPresentation";
import { supportsFileSharing } from "../file-sharing/ownerEligibility";

export type FileHeaderView = {
  value: EditorView;
  views: readonly EditorView[];
  /** A note's view names (Source, Split, Rendered) or a canvas's (Code, Split, Canvas). */
  names: ViewNames;
  /** The switch's accessible name, such as "Drawing view". */
  label: string;
  onChange: (view: EditorView) => void;
  /** Starts loading the views' code when the pointer or the keyboard reaches the switch. */
  preload?: () => void;
};

/**
 * One open file's header, the same for notes, drawings and diagrams. On a
 * desktop its view switch and Save go to the editor's top line while it is
 * the active file, and its actions to its tab's menu. On a phone they float
 * over the file, as C5 draws them: Back at the top left; the comments, "..."
 * and Save at the top right, with the views (Source and Rendered, or Code
 * and Canvas) as a choice at the top of "..." above the actions. Save shows
 * only while there is something to save. Between them are the file's name and
 * where its latest version is, as nothing else on a phone says; not over a
 * canvas or an image, which fill the screen.
 */
export function FileHeader({
  path,
  active,
  navigation,
  view,
  save,
  actions,
  status: suppliedStatus,
  statusDetail,
  canInsert = false,
  loading = false,
  fillsScreen = false,
}: {
  path: string;
  active: boolean;
  /** The phone's Back button, while this is the active file on a phone. */
  navigation?: ReactNode;
  view?: FileHeaderView;
  /** Save, while there are unsaved edits (null otherwise). */
  save: { disabled: boolean; onSave: () => void } | null;
  actions: readonly MenuEntry[];
  /** What only the open editor knows, such as a save that failed; otherwise the project's own record is shown. */
  status?: string;
  /** Whether the file runs under the phone's controls, leaving no room for its name. */
  fillsScreen?: boolean;
  statusDetail?: string | null;
  canInsert?: boolean;
  /** The placeholder keeps Back available while the editor loads its actions. */
  loading?: boolean;
}) {
  const { storedStatus, accessNotice, retrySync, manageAccess, syncDetail } = useFileStatus(path);
  const status = loading ? "Loading…" : suppliedStatus ?? (save ? "Unsaved" : storedStatus);
  const showHistory = useFileHistory();
  const fileActions = showHistory ? [...actions, { id: "versions", label: "Version history", onSelect: () => showHistory(path) }] : actions;
  useFileActions(path, fileActions);
  const comments = useRef<HTMLDivElement>(null);
  const viewChanged = useRef(false);
  const native = useNativeFileHeader({ path, active, view, save, status, statusDetail: statusDetail ?? accessNotice ?? syncDetail,
    showHistory: showHistory ?? undefined,
    canInsert, loading, filesDestination: Boolean(navigation), actions: fileActions,
    retrySync, manageAccess: manageAccess && supportsFileSharing(path) ? () => manageAccess(path) : undefined,
    comments: accessNotice ? undefined : () => comments.current?.querySelector<HTMLButtonElement>("[data-comments-toggle]")?.click() });
  const desktop = useDesktopFrame();
  const headerElement = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = headerElement.current;
    if (!active || !element) return;
    const report = () => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) window.dispatchEvent(new CustomEvent("elaborating:header-size:v1", { detail: { path, height } }));
    };
    const observer = new ResizeObserver(report);
    observer.observe(element); report();
    return () => observer.disconnect();
  }, [active, path, native, desktop]);
  const { focus } = useWorkbenchPresentation();
  const viewControls = view && <div className="wb-view-controls" hidden={focus}>
    <ViewSwitch floating aria-label={view.label} views={view.views} names={view.names} value={view.value} onValueChange={view.onChange} />
  </div>;
  if (native) return <><div hidden ref={comments}><CommentsToggle size="touch" /></div>{viewControls}</>;
  if (desktop)
    return (
      <TablineActions active={active}>
        {view && (
          <span className="contents" onPointerEnter={view.preload} onFocus={view.preload}>
            <ViewSwitch aria-label={view.label} views={view.views} names={view.names} value={view.value} onValueChange={view.onChange} />
          </span>
        )}
        {save && <SaveButton disabled={save.disabled} onClick={save.onSave} />}
      </TablineActions>
    );
  if (!navigation) return null;
  const apple = isApplePlatform();
  const choice: MenuChoice | undefined = view && {
    label: "View",
    value: view.value,
    options: EDITOR_VIEWS.filter((entry) => view.views.includes(entry.value)).map((entry) => ({
      value: entry.value,
      label: viewLabel(entry.value, view.names),
      keyShortcuts: viewShortcut(entry.digit, apple).aria,
    })),
    onValueChange: (next) => { viewChanged.current = true; view.onChange(next as EditorView); },
  };
  return (
    <><PhoneHeader ref={headerElement} back={navigation} title={fillsScreen ? undefined :
      <div className="min-w-0 flex-1 text-center leading-tight">
        <div className="truncate text-xs font-medium" title={path}>{path.split("/").at(-1)}</div>
        <div className="truncate text-[calc(10px*var(--native-text-scale,1))] text-muted-foreground" role="status">{status}</div>
      </div>}>
      <CommentsToggle size="touch" />
      {import.meta.env.VITE_CHATGPT_PLAN && <AssistantToggle size="touch" />}
      <ActionMenu
        onOpenChange={open => { if (open) viewChanged.current = false; }}
        heading={<><div>{path}</div><div className="font-normal text-muted-foreground" role="status">{status}</div></>}
        entries={[{ label: "Manage files", onSelect: () => window.dispatchEvent(new Event("elaborating:show-files:v1")) }, ...fileActions, { label: "Full screen", onSelect: () => window.dispatchEvent(new Event("elaborating:toggle-focus:v1")) }]}
        choice={choice}
        contentProps={{ align: "end", "aria-label": "File actions", finalFocus: () => !viewChanged.current }}
        trigger={
          <RoundIconButton label="File actions" disabled={loading}>
            <MoreHorizontal />
          </RoundIconButton>
        }
      />
      {save && (
        <RoundIconButton label="Save" dirty disabled={save.disabled} onMouseDown={event => event.preventDefault()} onClick={save.onSave}>
          <Save />
        </RoundIconButton>
      )}
    </PhoneHeader>{viewControls}</>
  );
}
