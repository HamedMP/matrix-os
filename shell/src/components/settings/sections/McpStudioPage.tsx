"use client";

import { useState, type ReactNode } from "react";
import { PageTabs } from "@matrix-os/ui/studio";

const TABS = [{ id: "core", label: "Core MCP" }, { id: "connectors", label: "Connectors" }] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * Figma 3g.19 `3062:18339`: Settings › MCP opens on Core MCP (Matrix MCP, your servers, Add MCP by URL, approvals);
 * Connectors holds the Matrix MCP endpoint for other clients and the preset gallery. Only the open tab is mounted.
 */
export function McpStudioPage({ core, connectors }: { core: ReactNode; connectors: ReactNode }) {
  const [tab, setTab] = useState<Tab>("core");
  return (
    <div className="mx-mcp-page">
      <PageTabs label="MCP views" items={TABS} value={tab} onChange={(id) => setTab(id as Tab)} />
      <div role="tabpanel" aria-label={tab === "core" ? "Core MCP" : "Connectors"} className="mx-mcp-page__panel">
        {tab === "core" ? core : connectors}
      </div>
    </div>
  );
}
