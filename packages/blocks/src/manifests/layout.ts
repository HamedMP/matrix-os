/** Layout blocks: manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";

export const GapSchema = z.enum(["sm", "md", "lg"]).default("md");

export const layoutStackManifest = blockManifest({
    type: "layout.stack",
    version: 1,
    category: "layout",
    summary: "Places children one after another, in a column or a row.",
    props: z.object({ direction: z.enum(["column", "row"]).default("column"), gap: GapSchema, align: z.enum(["start", "center", "stretch"]).default("stretch") }),
    binds: {},
    events: {},
    children: { min: 0, max: 200 },
    size: { minSpan: 1, idealSpan: 12, minHeight: 1 },
    use: ["a simple vertical flow of blocks", "a row of two or three small blocks"],
    avoid: ["aligned columns of different widths: use layout.grid"],
    examples: [{ prompt: "Put today's tasks under the weather", node: { id: "n_today", type: "layout.stack", props: { gap: "md" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "group", label: "Stack" },
  });

export const layoutGridManifest = blockManifest({
    type: "layout.grid",
    version: 1,
    category: "layout",
    summary: "A 12-column grid; each child sets its span. Collapses to one column at phone width.",
    props: z.object({ columns: z.int().min(1).max(12).default(12), gap: GapSchema }),
    binds: {},
    events: {},
    children: { min: 0, max: 200 },
    size: { minSpan: 1, idealSpan: 12, minHeight: 1 },
    use: ["a dashboard of cards of different widths", "a home view"],
    avoid: ["a single column of blocks: use layout.stack"],
    examples: [{ prompt: "Three cards in a row", node: { id: "n_cards", type: "layout.grid", props: { columns: 12, gap: "md" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "group", label: "Grid" },
  });

export const layoutSplitManifest = blockManifest({
    type: "layout.split",
    version: 1,
    category: "layout",
    summary: "Two panes side by side, such as a list and its detail. Stacks at phone width.",
    props: z.object({ ratio: z.enum(["1:1", "1:2", "2:1"]).default("1:2"), gap: GapSchema }),
    binds: {},
    events: {},
    children: { min: 2, max: 2 },
    size: { minSpan: 6, idealSpan: 12, minHeight: 4 },
    use: ["a list beside the selected item", "an editor beside its preview"],
    avoid: ["more than two panes: use layout.grid"],
    examples: [{ prompt: "Chats on the left, the open chat on the right", node: { id: "n_chats", type: "layout.split", props: { ratio: "1:2" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "group", label: "Split" },
  });

export const layoutPageManifest = blockManifest({
    type: "layout.page",
    version: 1,
    category: "layout",
    summary: "A full page with an optional title and subtitle above its content.",
    props: z.object({
      title: z.string().max(60).optional(),
      subtitle: z.string().max(120).optional(),
      maxWidth: z.enum(["md", "lg", "full"]).default("lg"),
    }),
    binds: {},
    events: {},
    children: { min: 0, max: 200 },
    size: { minSpan: 12, idealSpan: 12, minHeight: 6 },
    use: ["the outer frame of an app view", "a settings page"],
    avoid: ["a card inside another view: use layout.stack"],
    examples: [{ prompt: "A Money page", node: { id: "n_page", type: "layout.page", props: { title: "Money" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "region", label: "Page" },
    copy: ["title"],
  });

export const layoutTabsManifest = blockManifest({
    type: "layout.tabs",
    version: 1,
    category: "layout",
    summary: "Tabs that each show one child; the first tab is open.",
    props: z.object({
      tabs: z
        .array(z.object({ label: z.string().trim().min(1).max(40) }))
        .max(12)
        .refine((tabs) => new Set(tabs.map((tab) => tab.label)).size === tabs.length, "Tab labels must be unique")
        .default([]),
      label: z.string().max(60).default("Sections"),
    }),
    binds: {},
    events: {},
    children: { min: 1, max: 12 },
    size: { minSpan: 4, idealSpan: 12, minHeight: 4 },
    use: ["a view with more than 12 blocks", "separate sections the owner switches between"],
    avoid: ["two short sections that fit together: use layout.stack"],
    examples: [{ prompt: "Overview and history tabs", node: { id: "n_tabs", type: "layout.tabs", props: { tabs: [{ label: "Overview" }, { label: "History" }] }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "tablist", label: "Sections" },
    copy: ["label"],
  });

export const layoutOrbitManifest = blockManifest({
    type: "layout.orbit",
    version: 1,
    category: "layout",
    summary: "The first child in the centre and the rest on rings around it; each child sets ring and angle.",
    props: z.object({ rings: z.int().min(1).max(4).default(2), label: z.string().max(60).default("Orbit") }),
    binds: {},
    events: {},
    children: { min: 1, max: 25 },
    size: { minSpan: 6, idealSpan: 12, minHeight: 6 },
    use: ["a calm home with one focus and a few things around it"],
    avoid: ["more than a dozen items: use layout.grid", "content to read in order: use layout.stack"],
    examples: [{ prompt: "My day in the middle, the rest around it", node: { id: "n_orbit", type: "layout.orbit", props: { rings: 2 }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "group", label: "Orbit" },
    copy: ["label"],
  });

export const RAIL_WIDTHS = { sm: 200, md: 260, lg: 320 } as const;

export const layoutRailManifest = blockManifest({
    type: "layout.rail",
    version: 1,
    category: "layout",
    summary: "A fixed-width rail on one side holding the first child, with the rest beside it.",
    props: z.object({
      side: z.enum(["start", "end"]).default("start"),
      width: z.enum(["sm", "md", "lg"]).default("md"),
      label: z.string().max(60).default("Sidebar"),
      gap: GapSchema,
    }),
    binds: {},
    events: {},
    children: { min: 2, max: 40 },
    size: { minSpan: 6, idealSpan: 12, minHeight: 4 },
    use: ["a list of chats or agents beside the open one", "a sidebar of sections"],
    avoid: ["two panes of similar weight: use layout.split"],
    examples: [{ prompt: "Agents down the side, the run beside them", node: { id: "n_rail", type: "layout.rail", props: { side: "start", width: "md", label: "Agents" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "complementary", label: "Sidebar" },
    copy: ["label"],
  });

export const STAGE_WIDTHS = { sm: 480, md: 720, lg: 1120 } as const;

export const layoutStageManifest = blockManifest({
    type: "layout.stage",
    version: 1,
    category: "layout",
    summary: "One focus in the middle of the screen, with room kept below for the composer.",
    props: z.object({ maxWidth: z.enum(["sm", "md", "lg"]).default("md"), label: z.string().max(60).default("Focus") }),
    binds: {},
    events: {},
    children: { min: 1, max: 1 },
    size: { minSpan: 6, idealSpan: 12, minHeight: 6 },
    use: ["a single chart, answer or app the owner is looking at"],
    avoid: ["several blocks side by side: use layout.grid"],
    examples: [{ prompt: "Just this month's spend, big", node: { id: "n_stage", type: "layout.stage", props: { maxWidth: "md" }, children: [] } }],
    empty: "Nothing here yet",
    a11y: { role: "region", label: "Focus" },
    copy: ["label"],
  });
