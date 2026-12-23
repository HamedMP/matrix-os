import * as Tabs from "@radix-ui/react-tabs";
import { Children } from "react";
import { layoutTabsManifest } from "../manifests/layout.js";
import { defineBlock } from "../manifest.js";
import { gap } from "../styles.js";

export const layoutTabs = defineBlock({
  manifest: layoutTabsManifest,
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
