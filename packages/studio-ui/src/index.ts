/**
 * @matrix-os/studio-ui: the Matrix Studio design system.
 * Tokens: design/figma-tokens.json -> src/styles/tokens.css (import "@matrix-os/studio-ui/styles.css").
 * Components follow Figma 03 Component library (3030:3); each export names its Figma node.
 * Living reference: "@matrix-os/studio-ui/gallery" (rendered by the host app at /gallery.html).
 */
export { cx } from "./lib/cx";
export { Icon, GlyphIcon, SwarmIcon, RabbitsIcon, STROKE, type Glyph, type GlyphProps } from "./foundations/icons";

export { StatusGlyph, Spinner, Dot, STATUS_LABEL, type AgentStatus, type DotTone } from "./components/status";
export { Button, IconButton, type ButtonVariant, type ButtonSize } from "./components/button";
export { Kbd, Pill, type PillTone } from "./components/badges";
export { Input, Textarea, SearchField, Switch, Checkbox, Select, SegmentedControl, PageTabs, Field, type SelectOption } from "./components/form";
export { Popover, Menu, MenuItem, MenuLabel, MenuSeparator, FLOAT_SURFACE, type PopoverSide } from "./components/popover";
export { Dialog, ConfirmDialog, Toast, EmptyState, ErrorBanner, InfoTip, Tooltip, type ToastKind } from "./components/feedback";
export {
  AgentMark,
  ComputerMark,
  MachineChip,
  Avatar,
  COMPUTER_COLORS,
  COMPUTER_EMOJI,
  type AgentKind,
  type ComputerColor,
  type ComputerIdentity,
  type MachineState,
} from "./components/identity";
export { AntigravityLogo } from "./components/antigravity-logo";
export { BrandLogo, BRAND_LOGOS, isBrandName, type BrandName } from "./components/brand-logo";
export { MemberTile, AVATAR_COLORS, avatarColorFor, type AvatarColor } from "./components/member-tile";
export { FilterChip, InboxRow, inboxRowBorder, type InboxRowTone } from "./components/activity";
export { Mascot3D, MASCOTS_3D, mascotFor, type Mascot3DName } from "./components/mascot";
export { RabbitAvatar, RABBIT_HEADS, isRabbitFur, NeedMeter, needTone, type RabbitFur } from "./components/rabbit";
export { SectionHeader, LetterTile, ProjectRow, SessionRow, SidebarItem, SettingsNavItem, PaletteRow, ROW_STATE } from "./components/rows";
export { RailButton, Tab, TabComputerChip, StatusBarItem, PaneHeader, type TabBadge, type StatusTone } from "./components/chrome";
export { SettingsCard, SettingsRow, TemplateCard, TerminalCard, StatTile } from "./components/cards";
export { QuotaBar, quotaTone, ChoiceTile, Swatch, RadioRow, type QuotaTone } from "./components/settings";
export { TrendChart, SegmentBar, CapBar, niceTicks, type ChartSeries, type BarSegment } from "./components/charts";
export { MessageUser, MessageAssistant, WorkLog, ToolCallRow, DiffCard, Approval, ModelTrigger, Composer, ComposerContext, type ComposerState, type DiffLine, type ToolCallState } from "./components/chat";
export { AttachmentChip, type AttachmentState } from "./components/attachment";
export { ModelMenu, type ModelGroup, type ModelRoute } from "./components/model-menu";
export { IntegrationChip, Step, EvidenceChip, PermissionRow, AppRow, type IntegrationState, type StepState } from "./components/store";
export { NavRow, Overline, IconSegmented, FileListHeader, FileRow, ViaChip, ChipButton, DocThumb, FileCard, OutlineRow, type FileColumn } from "./components/files";
export { VirtualList, useVirtualRows, VIRTUAL_THRESHOLD } from "./components/virtual-list";
export { rowOffsets, visibleRange, type VirtualRange } from "./lib/virtual";
