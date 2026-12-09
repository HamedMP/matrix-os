# @matrix-os/studio-ui

The Matrix Studio design system: Figma tokens (Light and Dark) and the component library, built fresh from the Studio Figma page (`USFVlYYFZ3WKJBAzFZSceC`, page `3026:2`). It does not use `packages/ui`, `shell/` or `desktop/`.

- Tokens: **02 Foundations** `3055:16774` (+ section 89 computer colours).
- Components: **03 Component library** `3030:3`. Every export names its Figma node in its doc comment.
- Living reference: the gallery (`@matrix-os/studio-ui/gallery`), served by the Studio app at `/gallery.html`.

## Use it

```css
/* host stylesheet */
@import "tailwindcss";
@import "@fontsource-variable/geist";
@import "@fontsource-variable/geist-mono";
@import "@matrix-os/studio-ui/styles.css";
```

```tsx
import { Button, SessionRow, Composer } from "@matrix-os/studio-ui";
```

Set the appearance with `data-theme="light" | "dark"` on `<html>`.

## Tokens

`design/figma-tokens.json` is the source. `node scripts/gen-tokens.mjs` writes `src/styles/tokens.css`; `--check` fails when it is stale. Never hand-edit `tokens.css`.

| Figma | CSS variable | Tailwind |
| --- | --- | --- |
| `surface/base` | `--surface-base` | `bg-surface-base` |
| `text/muted` | `--text-muted` | `text-text-muted` |
| `tint/needs-you` | `--tint-needs-you` | `bg-tint-needs-you` |
| `Studio/body-medium` | (utility) | `type-body-medium` |
| `radius/md` | `--radius-md` | `rounded-md` (8), `rounded-xl` (14) |
| `Studio/float` | `--shadow-float` | `shadow-[var(--shadow-float)]` |
| `size/row` | `--size-row` | `h-[var(--size-row)]` or `h-7` |

Type utilities: `type-display`, `type-title`, `type-heading`, `type-chat`, `type-body(-medium|-strong)`, `type-small(-medium)`, `type-caption(-medium)`, `type-overline`, `type-metric`, `type-mono(-medium|-13)`.

## Components

| Group | Components (Figma node) |
| --- | --- |
| Foundations | `Icon`, `GlyphIcon`, `SwarmIcon` (3179:175807), `RabbitsIcon`, `STROKE` 1.33 |
| Status | `StatusGlyph` (3030:31), `Spinner`, `Dot`, `Pill` (3030:56), `Kbd` (3030:62) |
| Actions | `Button` primary/secondary/outline/ghost/destructive, sm/md (3030:126), `IconButton` sm/md (3030:160) |
| Inputs | `Input` (3030:176), `Textarea`, `SearchField` (3030:196), `Switch` (3030:206), `Checkbox`, `Select` (3030:214), `SegmentedControl`, `PageTabs` (3030:224), `Field` |
| Identity | `AgentMark` (3030:251), `ComputerMark` (3431:237118), `MachineChip` (3031:700), `Avatar`, `AntigravityLogo` |
| Overlays | `Popover`, `Menu` (3032:316), `MenuItem` (3032:266), `MenuLabel`, `MenuSeparator`, `Dialog` (3032:440), `ConfirmDialog`, `Toast` (3032:412), `InfoTip` (88), `Tooltip` |
| Feedback | `EmptyState` (3032:470), `ErrorBanner` (3034:800) |
| Sidebar rows | `SectionHeader` (3031:119), `ProjectRow` (3031:147), `SessionRow` (3031:316), `SidebarItem` (3179:121531), `SettingsNavItem` (3032:518), `PaletteRow` (3032:492), `LetterTile` |
| Chrome | `RailButton` (3031:66), `Tab` (3031:632), `TabComputerChip`, `StatusBarItem` (3031:671), `PaneHeader` (3034:888) |
| Cards | `SettingsCard` + `SettingsRow` (3032:559), `TemplateCard` (3032:567), `TerminalCard` (3031:478), `StatTile` (3203:6667) |
| Settings parts | `QuotaBar` + `quotaTone` (3063:19737), `ChoiceTile` (3050:12976), `Swatch`, `RadioRow` (3063:19850) |
| Chat | `MessageUser`, `MessageAssistant` (3034:637), `WorkLog` + `ToolCallRow` (3034:654), `DiffCard` (3034:745), `Approval` (3034:783), `ModelTrigger` (3034:343), `ModelMenu` (3034:399), `Composer` + `ComposerContext` (3034:634), `AttachmentChip` (composer attachments) |
| Store / Discover | `IntegrationChip`, `Step`, `EvidenceChip`, `PermissionRow`, `AppRow` (3203:6884) |

Shell-level frames (titlebar, rail, sidebar, tab bar, status bar, right panel) are composed in the app from these parts.

## Rules

- Tokens only: no hex in components (harness tile colours are `mark/*` tokens).
- Calm focus: 1px ring on `:focus-visible` only. Selected rows get `bg-sidebar-selected`, hover `bg-sidebar-hover`.
- Short copy; details behind `InfoTip`.
- Every interactive part is a real button/role with a keyboard path (menus: arrows/Home/End/Enter/Esc; tabs and segments: arrows; dialogs trap focus and restore it; Approval: ⌘↵).
- Need a new component or variant? Add it here (with its Figma node) and to the gallery, not in a feature folder.
