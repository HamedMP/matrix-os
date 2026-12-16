import * as Tabs from "@radix-ui/react-tabs";
import { Children } from "react";
import { z } from "zod/v4";
import { defineBlock } from "../manifest.js";
import { gap } from "../styles.js";

export const layoutTabs = defineBlock({
  manifest: {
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
  },
  Component: ({ props, children }) => {
    const panes = Children.toArray(children);
    const tabs = props.tabs.slice(0, panes.length);
    if (tabs.length === 0) return <div role="tablist" aria-label={props.label} />;
    return (
      <Tabs.Root defaultValue="0" style={{ display: "grid", gap: gap("md") }}>
        <Tabs.List aria-label={props.label} style={{ display: "flex", gap: "calc(var(--space) * 0.5)", overflowX: "auto", borderBottom: "1px solid var(--ln)" }}>
          {tabs.map((tab, index) => (
            <Tabs.Trigger
              key={tab.label}
              value={String(index)}
              style={{ minHeight: 44, padding: "0 calc(var(--space) * 1.5)", background: "transparent", border: 0, color: "var(--mu)", font: "inherit", cursor: "pointer" }}
            >
              {tab.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {tabs.map((tab, index) => (
          <Tabs.Content key={tab.label} value={String(index)}>
            {panes[index]}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    );
  },
});
