"use client";

import { useState, type ReactNode } from "react";
import { PageTabs } from "../studio/primitives/PageTab.js";

const TABS = [{ id: "core", label: "Core MCP" }, { id: "connectors", label: "Connectors" }] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * Figma 3g.19 `3062:18339`: Settings › MCP opens on Core MCP (Matrix MCP, your servers, Add MCP by URL, approvals);
 * Connectors holds the Matrix MCP endpoint for other clients and the preset gallery.
 */
export function McpStudioPage({ children }: { children(tab: Tab): ReactNode }) {
  const [tab, setTab] = useState<Tab>("core");
  return (
    <div className="mx-mcp-page">
      <PageTabs label="MCP views" items={TABS} value={tab} onChange={(id) => setTab(id as Tab)} />
      <div role="tabpanel" aria-label={tab === "core" ? "Core MCP" : "Connectors"} className="mx-mcp-page__panel">
        {children(tab)}
      </div>
    </div>
  );
}

export function McpAddByUrl({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-medium">Add MCP by URL</h3>
        <p className="mt-1 text-sm text-muted-foreground">HTTP or SSE · credentials stay in Matrix.</p>
      </div>
      {children}
    </div>
  );
}
