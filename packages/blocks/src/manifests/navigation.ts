/** Apps and navigation (stack F3): manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { SLUG } from "#blocks/manifests/app";
import { MAX_ROWS, ROWS, RowSelect } from "#blocks/manifests/data";

const Copy = z.string().max(40);
const OpenApp = z.object({ slug: z.string().regex(SLUG) });
const Option = z.object({ value: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), label: z.string().trim().min(1).max(24) });
const Options = z
  .array(Option)
  .max(8)
  .refine((options) => new Set(options.map((option) => option.value)).size === options.length, "Option values must be unique")
  .default([]);
const Change = z.object({ value: z.string().max(40) });

/** How app icons are drawn: the shipped image, the image in greyscale, the app's initial, or no icon (names only). */
export const APP_ICON_STYLES = ["full", "mono", "letter", "none"] as const;

export const appShelfManifest = blockManifest({
  type: "app.shelf",
  version: 1,
  category: "app",
  summary: "A dock-like row of app icons with an add button at the end.",
  props: z.object({ label: Copy.default(""), icons: z.enum(APP_ICON_STYLES).exclude(["none"]).default("full") }),
  binds: { apps: ROWS },
  events: { open: OpenApp, add: z.object({}) },
  size: { minSpan: 3, idealSpan: 6, minHeight: 1 },
  use: ["a few favourite apps along an edge"],
  avoid: ["every app with names: use app.grid"],
  examples: [{ prompt: "My pinned apps in a row", node: { id: "n_dock", type: "app.shelf", bind: { apps: "apps | filter:pinned=true" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } } }],
  empty: "No apps yet",
  a11y: { role: "list", label: "Apps" },
  copy: ["label"],
});

export const appGridManifest = blockManifest({
  type: "app.grid",
  version: 1,
  category: "app",
  summary: "Every app as an icon with its name, in a grid, with a tile to build a new one.",
  props: z.object({ label: Copy.default(""), icons: z.enum(APP_ICON_STYLES).default("full") }),
  binds: { apps: ROWS },
  events: { open: OpenApp, add: z.object({}) },
  size: { minSpan: 3, idealSpan: 6, minHeight: 3 },
  use: ["the owner's apps on a home view", "icons: full, mono (greyscale), letter (minimal initials) or none (names only)"],
  avoid: ["one app: use app.tile"],
  examples: [{ prompt: "All my apps", node: { id: "n_apps", type: "app.grid", bind: { apps: "apps" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } } }],
  empty: "No apps yet",
  a11y: { role: "list", label: "Apps" },
  copy: ["label"],
});

export const appFolderManifest = blockManifest({
  type: "app.folder",
  version: 1,
  category: "app",
  summary: "A named folder of apps; pressing it opens to show the apps inside, pressing again closes it.",
  props: z.object({ label: z.string().trim().min(1).max(40).default("Folder"), icons: z.enum(APP_ICON_STYLES).exclude(["none"]).default("full"), open: z.boolean().default(false) }),
  binds: { apps: ROWS },
  events: { open: OpenApp },
  size: { minSpan: 2, idealSpan: 3, minHeight: 2 },
  use: ["apps grouped into folders the owner opens and closes, such as Games or Work", "several folders side by side in a layout.grid, one per category"],
  avoid: ["every app at once: use app.grid", "a few favourites along an edge: use app.shelf"],
  examples: [{ prompt: "Folders I can open to see the apps inside", node: { id: "n_games", type: "app.folder", props: { label: "Games" }, bind: { apps: "apps | filter:category=games" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } } }],
  empty: "No apps in this folder",
  a11y: { role: "group", label: "Folder" },
  copy: ["label"],
});

export const navTabsManifest = blockManifest({
  type: "nav.tabs",
  version: 1,
  category: "nav",
  summary: "Underlined tabs that switch what a view shows, such as Overview and Expenses.",
  props: z.object({ label: Copy.default("Sections"), options: Options, selected: z.string().max(40).optional() }),
  binds: {},
  events: { change: Change },
  size: { minSpan: 3, idealSpan: 8, minHeight: 1 },
  use: ["switching between sections of one app's view"],
  avoid: ["tabs that hold their own panes: use layout.tabs", "two to four modes of one chart: use nav.segmented"],
  examples: [{
    prompt: "Tabs for Money",
    node: { id: "n_money_tabs", type: "nav.tabs", props: { label: "Money", options: [{ value: "overview", label: "Overview" }, { value: "expenses", label: "Expenses" }] }, actions: { change: { op: "state.set", input: { section: "{{ value }}" } } } },
  }],
  empty: "No tabs",
  a11y: { role: "tablist", label: "Sections" },
  copy: ["label"],
});

export const navSegmentedManifest = blockManifest({
  type: "nav.segmented",
  version: 1,
  category: "nav",
  summary: "A segmented control for two to five modes, such as Day, Week and Month.",
  props: z.object({ label: Copy.default("View"), options: Options, selected: z.string().max(40).optional() }),
  binds: {},
  events: { change: Change },
  size: { minSpan: 2, idealSpan: 4, minHeight: 1 },
  use: ["changing the period or mode of a chart or calendar"],
  avoid: ["sections of a view: use nav.tabs"],
  examples: [{
    prompt: "Switch between day, week and month",
    node: { id: "n_period", type: "nav.segmented", props: { label: "Period", options: [{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }], selected: "week" }, actions: { change: { op: "state.set", input: { period: "{{ value }}" } } } },
  }],
  empty: "No options",
  a11y: { role: "radiogroup", label: "View" },
  copy: ["label"],
});

export const navSpacesManifest = blockManifest({
  type: "nav.spaces",
  version: 1,
  category: "nav",
  summary: "Pills for the owner's spaces, the current one filled, with a button to add one.",
  props: z.object({ label: Copy.default("Spaces") }),
  binds: { spaces: ROWS, current: { kind: "string" } },
  events: { open: z.object({ id: z.string().max(80) }), add: z.object({}) },
  size: { minSpan: 3, idealSpan: 6, minHeight: 1 },
  use: ["moving between spaces"],
  avoid: ["sections inside one view: use nav.tabs"],
  examples: [{ prompt: "Switch between my spaces", node: { id: "n_spaces", type: "nav.spaces", bind: { spaces: "spaces", current: "space.id" }, actions: { open: { op: "view.open", input: { space: "{{ id }}" } } } } }],
  empty: "No spaces yet",
  a11y: { role: "navigation", label: "Spaces" },
  copy: ["label"],
});

export const commandPaletteManifest = blockManifest({
  type: "command.palette",
  version: 1,
  category: "nav",
  summary: "A search box over apps, chats and actions, grouped, with asking Matrix as the last choice.",
  props: z.object({ label: Copy.default("Search or ask"), placeholder: z.string().max(60).optional(), max: z.int().min(1).max(50).default(12) }),
  binds: { items: ROWS },
  events: { pick: RowSelect, ask: z.object({ text: z.string().min(1).max(500) }) },
  size: { minSpan: 4, idealSpan: 6, minHeight: 4 },
  use: ["finding and opening anything by typing"],
  avoid: ["filtering one list: use search"],
  examples: [{ prompt: "A quick switcher", node: { id: "n_palette", type: "command.palette", bind: { items: "launcher" }, actions: { pick: { op: "view.open", input: { target: "{{ row.id }}" } } } } }],
  empty: "Nothing to search yet",
  a11y: { role: "combobox", label: "Search or ask" },
  copy: ["label", "placeholder"],
});

export const toastManifest = blockManifest({
  type: "toast",
  version: 1,
  category: "app",
  summary: "One short confirmation or alert with an optional action, such as Undo.",
  props: z.object({ message: z.string().trim().min(1).max(80).default("Done"), action: z.string().trim().min(1).max(16).optional(), tone: z.enum(["done", "needs-you", "failed"]).default("done") }),
  binds: { message: { kind: "string" } },
  events: { action: z.object({}) },
  size: { minSpan: 3, idealSpan: 4, minHeight: 1 },
  use: ["confirming a change in place", "pointing at something that needs the owner"],
  avoid: ["a list of updates: use notification.list"],
  examples: [{ prompt: "Tell me when a change is saved, with undo", node: { id: "n_saved", type: "toast", props: { message: "Saved", action: "Undo" }, actions: { action: { op: "view.back" } } } }],
  empty: "Nothing to say",
  a11y: { role: "status", label: "Notice" },
  copy: ["message", "action"],
});

export const notificationListManifest = blockManifest({
  type: "notification.list",
  version: 1,
  category: "app",
  summary: "Recent notifications, newest first, each with its source and when; unread ones dotted.",
  props: z.object({ max: z.int().min(1).max(MAX_ROWS).default(20), label: z.string().max(60).default("") }),
  binds: { rows: ROWS },
  events: { open: RowSelect },
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["what needs the owner across apps, chats and bots"],
  avoid: ["a log of everything: use feed"],
  examples: [{ prompt: "My notifications", node: { id: "n_inbox", type: "notification.list", bind: { rows: "notifications" }, actions: { open: { op: "view.open", input: { target: "{{ row.id }}" } } } } }],
  empty: "You are all caught up",
  a11y: { role: "list", label: "Notifications" },
  copy: ["label"],
});
