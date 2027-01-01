import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LIVE_ACTION, nativeChrome, useNativeFileHeader } from "./nativeChrome";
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
import { useModule } from "@/lib/moduleLoader";
import { liveUi } from "./liveUi";
import type { LiveHeaderNote, LiveOpen } from "@/features/collaboration/ui/header";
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
  live = null,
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
  /** A live note: its header also shows who is here, what changed and how the text is saved. */
  live?: LiveHeaderNote | null;
  /** Whether the file runs under the phone's controls, leaving no room for its name. */
  fillsScreen?: boolean;
  statusDetail?: string | null;
  canInsert?: boolean;
  /** The placeholder keeps Back available while the editor loads its actions. */
  loading?: boolean;
}) {
  const { storedStatus, accessNotice, retrySync, manageAccess, syncDetail } = useFileStatus(path);
  const status = loading ? "Loading…" : suppliedStatus ?? (storedStatus === "Conflict" ? storedStatus : save ? "Unsaved" : storedStatus);
  const showHistory = useFileHistory();
  const LiveUi = useModule(liveUi, live !== null).module;
  const [liveOpen, setLiveOpen] = useState<LiveOpen>(null);
  const liveProps = live && { note: live, saves: save !== null, open: liveOpen, setOpen: setLiveOpen };
  const fileActions: MenuEntry[] = [
    ...actions,
    ...(showHistory ? [{ id: "versions", label: "Version history", onSelect: () => showHistory(path) }] : []),
    // The phone app draws this header itself, and has no place in it for the state.
    ...(live && LiveUi && nativeChrome() ? [{ id: LIVE_ACTION, label: "Saving and updates", onSelect: () => setLiveOpen(live.live.shown ? "menu" : "changes") }] : []),
  ];
  useFileActions(path, fileActions);
  const comments = useRef<HTMLDivElement>(null);
  const native = useNativeFileHeader({ path, active, view, save, status, statusDetail: statusDetail ?? accessNotice ?? syncDetail,
    showHistory: showHistory ?? undefined,
    canInsert, loading, filesDestination: Boolean(navigation), actions: fileActions,
    retrySync, manageAccess: manageAccess && supportsFileSharing(path) ? () => manageAccess(path) : undefined,
    comments: accessNotice ? undefined : () => comments.current?.querySelector<HTMLButtonElement>("[data-comments-toggle]")?.click() });
  const [openRows, setOpenRows] = useState<readonly MenuEntry[] | null>(null);
  const desktop = useDesktopFrame();
  const share = useCompactShare();
  const { installed, focus } = useWorkbenchPresentation();
  const headerElement = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = headerElement.current;
    if (!installed || !active || !element) return;
    const report = () => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) window.dispatchEvent(new CustomEvent("elaborating:header-size:v1", { detail: { path, height } }));
    };
    const observer = new ResizeObserver(report);
    observer.observe(element); report();
    return () => observer.disconnect();
  }, [installed, active, path, native, desktop]);
  const viewControls = installed && view && <div className="wb-view-controls" hidden={focus}>
    <ViewSwitch floating aria-label={view.label} views={view.views} names={view.names} value={view.value} onValueChange={view.onChange} />
  </div>;
  if (native) return (
    <>
      <div hidden ref={comments}><CommentsToggle size="touch" /></div>
      {viewControls}
      {active && LiveUi && liveProps && <LiveUi.NativeControls {...liveProps} />}
    </>
  );
  if (desktop)
    return (
      <TablineActions active={active}>
        {LiveUi && liveProps && <LiveUi.LineControls {...liveProps} />}
        {view && (
          <span className="contents" onPointerEnter={view.preload} onFocus={view.preload}>
            <ViewSwitch aria-label={view.label} views={view.views} names={view.names} value={view.value} onValueChange={view.onChange} />
          </span>
        )}
        {/* It goes once everything is saved, so the keyboard stays where the person is writing. */}
        {save && <SaveButton disabled={save.disabled} onMouseDown={(event) => event.preventDefault()} onClick={save.onSave} className={LiveUi ? "@max-[740px]/header:[&>span]:hidden" : undefined} />}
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
      icon: entry.value === "source" ? <Code aria-hidden /> : <Eye aria-hidden />,
      keyShortcuts: viewShortcut(entry.digit, apple).aria,
    })),
    onValueChange: (next) => view.onChange(next as EditorView),
  };
  // When the note becomes live some actions disappear and others arrive.
  // Keep each row under the same finger until the menu closes. Always use
  // current permissions and handlers, disabling any action that went away.
  const hostedNote = showHistory && view?.names === "note";
  const phoneActions = [
    ...(installed ? [{ label: "Manage files", onSelect: () => window.dispatchEvent(new Event("elaborating:show-files:v1")) }] : []),
    ...fileActions, ...(share ? [{ label: "Share file", onSelect: share }] : []), { label: "Full screen", onSelect: () => window.dispatchEvent(new Event("elaborating:toggle-focus:v1")) }];
  const same = (row: MenuEntry) => (entry: MenuEntry) => (entry.id ?? entry.label) === (row.id ?? row.label);
  const rows = openRows ? [
    ...openRows.map((row) => phoneActions.find(same(row)) ?? { ...row, disabled: true, onSelect: () => {} }),
    ...phoneActions.filter((entry) => !openRows.some(same(entry))),
  ] : phoneActions;
  return (
    <><PhoneHeader ref={headerElement}
      back={navigation}
      title={LiveUi && liveProps?.note.live.shown ? <LiveUi.PhoneTitle {...liveProps} /> : !fillsScreen && (
        // Reserve the live title's height before its controls arrive.
        <div className={hostedNote ? "flex min-h-11 min-w-0 flex-1 flex-col justify-center text-center" : "min-w-0 flex-1 text-center"}>
          <p className="truncate text-xs leading-tight font-medium" title={path}>{path.split("/").at(-1)}</p>
          <p role="status" className="truncate text-[11px] leading-tight text-muted-foreground">{status}</p>
        </div>
      )}
    >
      {LiveUi && liveProps && <LiveUi.PhoneControls {...liveProps} />}
      <CommentsToggle size="touch" />
      {import.meta.env.VITE_CHATGPT_PLAN && <AssistantToggle size="touch" />}
      <ActionMenu
        onOpenChange={(open) => setOpenRows(open && hostedNote ? phoneActions : null)}
        entries={rows}
        choice={choice}
        heading={installed ? <><div>{path}</div><div className="font-normal text-muted-foreground" role="status">{status}</div></> : undefined}
        status={!installed && fillsScreen ? status : undefined}
        // The phone header stays above the scrolling note. Keep viewport
        // resizing, but avoid a WebKit resize loop as menu items arrive.
        contentProps={{ align: "end", "aria-label": "File actions", positionMethod: "fixed", disableAnchorTracking: true }}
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
