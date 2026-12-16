/**
 * Desktop and Canvas layouts and app frames (stack F5): manifests only.
 * Server-safe (no React), loaded by the gateway and the kernel.
 *
 * `app.window` and `app.live` never load an app themselves. Apps run only in
 * the host's sandboxed frame (srcdoc iframe, null origin, the `window.MatrixOS`
 * bridge), so the host passes an app renderer through `AppFrameProvider`.
 * Without one, both blocks draw a placeholder with the app's icon and name.
 */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { SLUG } from "#blocks/manifests/app";
import { GapSchema } from "#blocks/manifests/layout";

const Label = z.string().max(60);
const OpenApp = z.object({ slug: z.string().regex(SLUG) });

/** Where a free child sits when it has no stored geometry. */
export const FREE_DEFAULT = { w: 320, h: 240, gap: 24 } as const;

export const SHEET_WIDTHS = { sm: 320, md: 420, lg: 560 } as const;

export const layoutFreeManifest = blockManifest({
  type: "layout.free",
  version: 1,
  category: "layout",
  summary: "Places each child where its layout x, y, w and h say, on a plane that can zoom.",
  props: z.object({ zoom: z.number().min(0.25).max(4).default(1), dots: z.boolean().default(true), label: Label.default("Canvas") }),
  binds: {},
  events: {},
  children: { min: 0, max: 200 },
  size: { minSpan: 6, idealSpan: 12, minHeight: 6 },
  use: ["windows on a desktop", "notes and apps spread out on a canvas"],
  avoid: ["blocks that should line up: use layout.grid", "content read in order: use layout.stack"],
  examples: [{ prompt: "My desktop with Money open", node: { id: "n_desk", type: "layout.free", props: { zoom: 1 }, children: [{ id: "n_money", type: "app.window", layout: { x: 120, y: 80, w: 480, h: 320 }, bind: { app: "apps | filter:slug=money | first" } }] } }],
  empty: "Nothing here yet",
  a11y: { role: "group", label: "Canvas" },
  copy: ["label"],
});

export const layoutDockManifest = blockManifest({
  type: "layout.dock",
  version: 1,
  category: "layout",
  summary: "Keeps the first child in a dock on one edge, optionally hidden until reached, beside the rest.",
  props: z.object({ edge: z.enum(["bottom", "start", "end"]).default("bottom"), autohide: z.boolean().default(false), label: Label.default("Dock"), gap: GapSchema }),
  binds: {},
  events: {},
  children: { min: 2, max: 40 },
  size: { minSpan: 6, idealSpan: 12, minHeight: 6 },
  use: ["a row of pinned apps along the bottom of a desktop"],
  avoid: ["sections the owner switches between: use layout.rail"],
  examples: [{ prompt: "Pinned apps along the bottom", node: { id: "n_dock", type: "layout.dock", props: { edge: "bottom" }, children: [{ id: "n_shelf", type: "app.shelf", bind: { apps: "apps | filter:pinned=true" } }, { id: "n_free", type: "layout.free" }] } }],
  empty: "Nothing here yet",
  a11y: { role: "navigation", label: "Dock" },
  copy: ["label"],
});

export const layoutWindowManifest = blockManifest({
  type: "layout.window",
  version: 1,
  category: "layout",
  summary: "A window frame with a title bar around one child, such as a panel of blocks.",
  props: z.object({ title: z.string().trim().min(1).max(40).default("Window") }),
  binds: {},
  events: { close: z.object({}) },
  children: { min: 1, max: 1 },
  size: { minSpan: 3, idealSpan: 6, minHeight: 4 },
  use: ["a panel of blocks on a desktop or canvas"],
  avoid: ["a running app: use app.window"],
  examples: [{ prompt: "My spending in a window", node: { id: "n_win", type: "layout.window", props: { title: "Spending" }, children: [{ id: "n_spent", type: "stat", bind: { value: "spend | sum:amount" } }] } }],
  empty: "Nothing here yet",
  a11y: { role: "region", label: "Window" },
  copy: ["title"],
});

export const layoutSheetManifest = blockManifest({
  type: "layout.sheet",
  version: 1,
  category: "layout",
  summary: "Slides the last child over the first from one side, as a panel or a modal sheet.",
  props: z.object({
    side: z.enum(["start", "end"]).default("end"),
    width: z.enum(["sm", "md", "lg"]).default("md"),
    modal: z.boolean().default(false),
    label: Label.default("Sheet"),
  }),
  binds: {},
  events: { close: z.object({}) },
  children: { min: 1, max: 2 },
  size: { minSpan: 6, idealSpan: 12, minHeight: 6 },
  use: ["a chat beside the desktop", "details over a list"],
  avoid: ["two panes that both stay open: use layout.split"],
  examples: [{ prompt: "Chat on the right of my desktop", node: { id: "n_sheet", type: "layout.sheet", props: { side: "end", label: "Chat" }, children: [{ id: "n_free", type: "layout.free" }, { id: "n_chat", type: "chat.thread", bind: { messages: "messages" } }] } }],
  empty: "Nothing here yet",
  a11y: { role: "complementary", label: "Sheet" },
  copy: ["label"],
});

export const appWindowManifest = blockManifest({
  type: "app.window",
  version: 1,
  category: "app",
  summary: "A running app in a window frame; the host draws the app in its sandbox.",
  props: z.object({}),
  binds: { app: { kind: "any" } },
  events: { open: OpenApp, close: OpenApp },
  size: { minSpan: 4, idealSpan: 6, minHeight: 4 },
  use: ["an app open on a desktop or canvas"],
  avoid: ["a shortcut to an app: use app.tile", "an app's small live summary: use app.live"],
  examples: [{ prompt: "Money open in a window", node: { id: "n_money", type: "app.window", bind: { app: "apps | filter:slug=money | first" }, actions: { close: { op: "state.set", input: { money: false } } } } }],
  empty: "No app",
  a11y: { role: "region", label: "App" },
});

export const appLiveManifest = blockManifest({
  type: "app.live",
  version: 1,
  category: "app",
  summary: "An app's live summary card, drawn by the app in the host's sandbox; pressing it opens the app.",
  props: z.object({}),
  binds: { app: { kind: "any" } },
  events: { open: OpenApp },
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["an app's current figure on a home view", "a gallery card that shows the app working"],
  avoid: ["the whole app: use app.window", "only an icon: use app.tile"],
  examples: [{ prompt: "Money, live, on my home", node: { id: "n_money_live", type: "app.live", bind: { app: "apps | filter:slug=money | first" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } } }],
  empty: "No app",
  a11y: { role: "article", label: "App" },
});
