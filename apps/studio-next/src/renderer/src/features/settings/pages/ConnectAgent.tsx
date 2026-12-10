import { Copy, SquareTerminal } from "lucide-react";
import { useState } from "react";
import { Button, InfoTip, PageTabs } from "@matrix-os/studio-ui";
import { notify } from "@/platform/notifications";
import { useSettings } from "../store";
import { Card, Section } from "../parts";
import { ListRow } from "./rest-parts";

type Agent = "claude" | "codex" | "cursor" | "opencode";

/**
 * How each coding agent adds Matrix as an MCP server. `matrix mcp` (the CLI's stdio server,
 * packages/sync-client cli/commands/mcp.ts) signs in with the CLI's own login, so no token is
 * pasted into an agent's config.
 */
export const AGENT_SETUP: Record<Agent, { label: string; command: string | null; file: string; config: string }> = {
  claude: {
    label: "Claude Code",
    command: "claude mcp add matrix -- matrix mcp",
    file: ".mcp.json",
    config: `{\n  "mcpServers": {\n    "matrix": { "command": "matrix", "args": ["mcp"] }\n  }\n}`,
  },
  codex: {
    label: "Codex",
    command: "codex mcp add matrix -- matrix mcp",
    file: "~/.codex/config.toml",
    config: `[mcp_servers.matrix]\ncommand = "matrix"\nargs = ["mcp"]`,
  },
  cursor: {
    label: "Cursor",
    command: null,
    file: "~/.cursor/mcp.json",
    config: `{\n  "mcpServers": {\n    "matrix": { "command": "matrix", "args": ["mcp"] }\n  }\n}`,
  },
  opencode: {
    label: "OpenCode",
    command: null,
    file: "opencode.json",
    config: `{\n  "mcp": {\n    "matrix": { "type": "local", "command": ["matrix", "mcp"] }\n  }\n}`,
  },
};

async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify({ id: "connect-agent-copy", tone: "success", title: `${what} copied` });
  } catch (error: unknown) {
    console.warn("[settings] clipboard failed", error instanceof Error ? error.name : "unknown");
    notify({ id: "connect-agent-copy", tone: "warning", title: "Couldn't copy", body: "Select the text and copy it." });
  }
}

/**
 * Settings · Connect your agent (Figma `3117:66816`): control Matrix from Claude Code, Codex, Cursor or
 * OpenCode through the `matrix` CLI's MCP server. The Tokens and Activity tabs need scoped agent tokens,
 * which have no route yet, so only Setup is drawn.
 */
export function ConnectAgentPage() {
  const [agent, setAgent] = useState<Agent>("claude");
  const open = useSettings((state) => state.open);
  const setup = AGENT_SETUP[agent];
  const text = setup.command ? `$ ${setup.command}\n\n# or in ${setup.file}\n${setup.config}` : `# ${setup.file}\n${setup.config}`;
  return (
    <>
      <p className="type-body m-0 text-text-muted">Control Matrix from external agents via MCP.</p>
      <PageTabs<Agent>
        label="Agent"
        value={agent}
        onChange={setAgent}
        className="mt-5"
        tabs={(Object.keys(AGENT_SETUP) as Agent[]).map((value) => ({ value, label: AGENT_SETUP[value].label }))}
      />
      <pre className="type-mono m-0 mt-3 overflow-x-auto rounded-[10px] bg-surface-sunken px-3 py-3 whitespace-pre text-text-primary" aria-label={`${setup.label} setup`}>{text}</pre>
      <div className="mt-2.5 flex items-center gap-2">
        <Button size="sm" variant="outline" icon={Copy} onClick={() => void copy(setup.command ?? setup.config, setup.command ? "Command" : "Config")}>{setup.command ? "Copy command" : "Copy config"}</Button>
        {setup.command ? <Button size="sm" variant="ghost" onClick={() => void copy(setup.config, "Config")}>Copy config</Button> : null}
        <span className="type-small text-text-faint">Signs in with your Matrix CLI login; no token to paste.</span>
      </div>
      <Section title="Before you start" className="mt-7">
        <Card label="Before you start" className="mt-1">
          <ListRow
            icon={SquareTerminal}
            title={<span className="inline-flex items-center gap-1">Install and sign in to the Matrix CLI <InfoTip label="Why the CLI">The agent starts <span className="type-mono">matrix mcp</span>, which uses the CLI&apos;s sign-in to reach your computers.</InfoTip></span>}
            sub={<span className="type-mono">matrix login</span>}
            trail={<Button size="sm" variant="ghost" onClick={() => open("cli")}>Open CLI</Button>}
          />
        </Card>
      </Section>
    </>
  );
}
