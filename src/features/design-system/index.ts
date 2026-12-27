// Public entry point for the design system: the product components built on
// the shadcn primitives in src/components/ui (they live in ./ui), and the
// style guide page that shows every one of them in the active palette.
//
// Each component group adds its exports inside its own block below, so
// groups built at the same time do not touch the same lines.

export { StyleGuidePage } from "./guide/StyleGuidePage"

// --- Controls (guide/ControlsSection.tsx) ---
export { ActionContextMenu, ActionMenu, type ActionMenuProps, type MenuChoice, type MenuEntry } from "./ui/ActionMenu"
export { ColorModeToggle, PaletteSelect } from "./ui/AppearanceControls"
export { Banner, BannerAction, Callout, type BannerTone } from "./ui/Banner"
export { ButtonShortcut } from "./ui/ButtonShortcut"
export { ConfirmActionHost, ConfirmDialog, confirmAction, type ConfirmRequest } from "./ui/ConfirmAction"
export { EmptyState } from "./ui/EmptyState"
export { Hint } from "./ui/Hint"
export { LoadingLine } from "./ui/LoadingLine"
export { PageLoading } from "./ui/PageLoading"
export { StartCard, StartCards } from "./ui/StartCard"
export { DirtyDot, StatusDot, type SaveStatus } from "./ui/StatusDot"
// --- end Controls ---

// --- Navigation (guide/NavigationSection.tsx) ---
export { IconRow, PersonRow, initialFor } from "./ui/AccountRows"
export { FloatingPanel, floatingPanelVariants, type FloatingPanelProps } from "./ui/FloatingPanel"
export { KindBadge, kindBadgeVariants, type FileKind } from "./ui/KindBadge"
export { PanelMessage, panelMessageVariants } from "./ui/PanelMessage"
export { PanelRow, panelRowVariants, type PanelRowProps, type PanelRowSize } from "./ui/PanelRow"
export { ProjectHeader } from "./ui/ProjectHeader"
export { SearchField, type SearchFieldProps } from "./ui/SearchField"
export { SearchHitRow } from "./ui/SearchHitRow"
export { SharpDiamond } from "./ui/SharpDiamond"
export { TreeFileRow, TreeFolderRow, TreeNameField, TreeRowMenu } from "./ui/TreeRows"
// --- end Navigation ---

// --- Editor chrome (guide/EditorChromeSection.tsx) ---
export { EditorHeader, editorHeaderVariants } from "./ui/EditorHeader"
export { EditorTab, EditorTabGhost } from "./ui/EditorTab"
export { IconButton, RoundIconButton } from "./ui/IconButton"
export { NoteProse } from "./ui/NoteProse"
export { PhoneHeader } from "./ui/PhoneHeader"
export { SaveButton } from "./ui/SaveButton"
export { commandShortcut, commentsShortcut, isApplePlatform, viewShortcut, type Shortcut } from "./ui/shortcuts"
export { SourceLines, type SourcePart, type SourceTone } from "./ui/SourceLines"
export { SplitPanes } from "./ui/SplitPanes"
export { TabLine, type TabLineDrag, type TabLineItem } from "./ui/TabLine"
export { ViewSwitch } from "./ui/ViewSwitch"
export { EDITOR_VIEWS, viewLabel, type EditorView, type ViewNames } from "./ui/views"
// --- end Editor chrome ---

// --- Canvas (guide/CanvasSection.tsx) ---
export {
  CanvasIsland,
  MoreTools,
  ToolButton,
  ToolGroup,
  ZoomControl,
  canvasIslandVariants,
  canvasTools,
  islandTools,
  toolButtonVariants,
  toolEntries,
  type CanvasTool,
  type IslandSize,
} from "./ui/CanvasIsland"
export { QuickOpen, type QuickOpenCommand, type QuickOpenFile, type QuickOpenMode, type QuickOpenProps } from "./ui/QuickOpen"
export { quickOpenMatches, type QuickOpenMatch } from "./ui/quickOpenMatch"
// --- end Canvas ---

// --- Chat card (guide/ChatCardSection.tsx) ---
export { EmbedBox } from "./ui/EmbedBox"
// --- end Chat card ---

// --- Pages outside a project (guide/HomeSection.tsx) ---
export { AccountPill } from "./ui/AccountPill"
export { AppBar, BrandMark } from "./ui/AppBar"
export { NewProjectCard, ProjectCard, ProjectGrid } from "./ui/ProjectCard"
export { ScreenPreview } from "./ui/ScreenPreview"
export { ScaleToFit } from "./ui/ScaleToFit"
// --- end Pages outside a project ---

// --- Comments (guide/CommentsSection.tsx) ---
export { AskAgentBadge, AskAgentSwitch } from "./ui/AskAgent"
export { CommentComposer } from "./ui/CommentComposer"
export {
  CommentActionButton,
  CommentHighlight,
  CommentMarker,
  CommentsButton,
  DetachedBadge,
  commentHighlightVariants,
  commentMarkerVariants,
} from "./ui/CommentMarker"
export {
  CommentsPanel,
  CommentsSheet,
  type CommentsBodyProps,
  type CommentsPanelProps,
  type CommentsSheetProps,
  type CommentsStatus,
} from "./ui/CommentsPanel"
export { commentHighlightClass, OUTSIDE_CHANGE, OUTSIDE_CHANGE_MS } from "./ui/commentHighlightClass"
export { COMMENT_MAX_LENGTH, absoluteTime, commentLength, relativeTime, type CommentLength } from "./ui/commentText"
export {
  CommentAnchorLine,
  CommentAttachPrompt,
  CommentDraft,
  CommentItem,
  CommentThread,
  DeleteCommentDialog,
  anchorSummary,
  type CommentThreadProps,
} from "./ui/CommentThread"
export { FOLDED_LINES, FoldedText } from "./ui/FoldedText"
export {
  CommentsSizeContext,
  type CommentAnchorView,
  type CommentAuthor,
  type CommentEntry,
  type CommentResolution,
  type CommentsSize,
} from "./ui/commentTypes"
// --- end Comments ---

// --- Agent changes (guide/AgentChangesSection.tsx) ---
export { AgentChangeRow, type AgentChangeAction, type AgentChangeRowProps } from "./ui/AgentChangeRow"
export { AgentChangesButton, CountBadge } from "./ui/AgentChangesButton"
// The diff editor itself (TextDiff) stays out: DiffBlock imports it when a diff shows.
export { DiffBlock, type DiffBlockProps } from "./ui/DiffBlock"
// --- end Agent changes ---

// --- Assistant (guide/AssistantSection.tsx) ---
export { AssistantButton } from "./ui/AssistantButton"
export {
  AssistantPanel,
  AssistantSheet,
  CHATGPT_USAGE_URL,
  ChatGPTPlanLabel,
  type AssistantBodyProps,
  type AssistantEntry,
  type AssistantModel,
  type AssistantPanelProps,
  type AssistantSheetProps,
  type AssistantStatus,
} from "./ui/AssistantPanel"
export { ChatGPTButton, chatGptButtonVariants, type ChatGPTButtonProps } from "./ui/ChatGPTButton"
export { ChatGPTMark } from "./ui/ChatGPTMark"
// --- end Assistant ---
