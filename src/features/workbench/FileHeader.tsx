import { useRef, type ReactNode } from "react";
import { useNativeFileHeader } from "./nativeChrome";
import { Code, Eye, MoreHorizontal, Save } from "lucide-react";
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
import { TablineActions, useCompactShare, useDesktopFrame, useFileActions } from "./tabline";
import { useFileStatus } from "./fileStatus";
import { useFileHistory } from "../file-history/context";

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
  status: ownStatus,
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
}) {
  const { storedStatus } = useFileStatus(path);
  const showHistory = useFileHistory();
  const fileActions = showHistory ? [...actions, { label: "Version history", onSelect: () => showHistory(path) }] : actions;
  useFileActions(path, fileActions);
  const comments = useRef<HTMLDivElement>(null);
  const native = useNativeFileHeader({ path, active, view, save, actions: fileActions,
    comments: () => comments.current?.querySelector<HTMLButtonElement>("[data-comments-toggle]")?.click() });
  const desktop = useDesktopFrame();
  const share = useCompactShare();
  if (native) return <div hidden ref={comments}><CommentsToggle size="touch" /></div>;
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
  const status = ownStatus ?? (storedStatus === "Conflict" ? storedStatus : save ? "Unsaved" : storedStatus);
  const choice: MenuChoice | undefined = view && {
    label: "View",
    value: view.value,
    options: EDITOR_VIEWS.filter((entry) => view.views.includes(entry.value)).map((entry) => ({
      value: entry.value,
      label: viewLabel(entry.value, view.names),
      icon: entry.value === "source" ? <Code aria-hidden /> : <Eye aria-hidden />,
      keyShortcuts: viewShortcut(entry.digit, apple).aria,
    })),
    onValueChange: (next) => view.onChange(next as EditorView),
  };
  return (
    <PhoneHeader
      back={navigation}
      title={!fillsScreen && (
        <div className="min-w-0 flex-1 text-center">
          <p className="truncate text-xs leading-tight font-medium" title={path}>{path.split("/").at(-1)}</p>
          <p role="status" className="truncate text-[11px] leading-tight text-muted-foreground">{status}</p>
        </div>
      )}
    >
      <CommentsToggle size="touch" />
      {import.meta.env.VITE_CHATGPT_PLAN && <AssistantToggle size="touch" />}
      <ActionMenu
        entries={[...fileActions, ...(share ? [{ label: "Share file", onSelect: share }] : []), { label: "Full screen", onSelect: () => window.dispatchEvent(new Event("elaborating:toggle-focus:v1")) }]}
        choice={choice}
        status={fillsScreen ? status : undefined}
        contentProps={{ align: "end", "aria-label": "File actions" }}
        trigger={
          <RoundIconButton label="File actions">
            <MoreHorizontal />
          </RoundIconButton>
        }
      />
      {save && (
        <RoundIconButton label="Save" dirty disabled={save.disabled} onClick={save.onSave}>
          <Save />
        </RoundIconButton>
      )}
    </PhoneHeader>
  );
}
