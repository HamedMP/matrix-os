import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton, InfoTip, Pill, SettingsRow, Switch } from "@matrix-os/studio-ui";
import { host } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { useComputers } from "@/platform/use-computers";
import { useLocalPrefs } from "../data/local-prefs";
import { saveOwnerPref, useOwnerPrefs } from "../data/owner-prefs";
import { OwnerPrefTip } from "../OwnerPrefTip";
import { Card, Section } from "../parts";
import { useSettings } from "../store";

/** The CLI release this Studio build ships beside (packages/sync-client `@finnaai/matrix`). */
const CLI_VERSION = "0.3.23";
const COMMANDS = ["npm i -g @finnaai/matrix", "matrix login", "matrix run -it -- claude"] as const;

/** The CLI on this device (desktop app: `matrix --version` run by Electron main). Undefined while asking or on the web page. */
function useInstalledCli(): string | null | undefined {
  const [version, setVersion] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!host?.cli) return;
    let live = true;
    host.cli.version().then((value) => { if (live) setVersion(value); }, (error: unknown) => {
      console.warn("[settings] cli version failed", error instanceof Error ? error.name : "UnknownError");
      if (live) setVersion(null);
    });
    return () => { live = false; };
  }, []);
  return version;
}

/**
 * 3g.10 Settings · CLI (`3049:14058`): install and first commands with copy, then behaviour.
 * The pill shows the CLI installed on this device (desktop app), else the release that matches this Studio.
 */
export function CliPage() {
  const installed = useInstalledCli();
  const prefs = useLocalPrefs();
  const mode = useOwnerPrefs("cli");
  const { computers } = useComputers();
  const open = useSettings((state) => state.open);
  const profile = computers.find((computer) => computer.slot === prefs.defaultComputer)?.label ?? computers[0]?.label ?? "Main computer";
  return (
    <>
      <Card className="flex flex-col gap-3 px-5 pt-5 pb-5">
        <div className="flex items-center gap-2">
          <h2 className="type-heading m-0 text-text-primary">matrix CLI</h2>
          {installed ? <Pill tone="done">{`Installed ${installed}`}</Pill>
            : installed === null ? <Pill tone="neutral">Not installed</Pill>
              : <Pill tone="done">{`Release ${CLI_VERSION}`}</Pill>}
          <InfoTip label="About the CLI">The same terminals, chats and computers as Studio, from your own shell. `matrix shell list` shows every tab; `matrix shell connect` attaches to one.</InfoTip>
        </div>
        <p className="type-small m-0 -mt-1 text-text-muted">Run agents and terminals from your shell.</p>
        {COMMANDS.map((command) => <CommandLine key={command} command={command} />)}
      </Card>

      <Section title="Behaviour" className="mt-9" action={<OwnerPrefTip mode={mode.cli} />}>
        <Card>
          <SettingsRow title="Open links from the CLI in Studio" control={<Switch label="Open links from the CLI in Studio" checked={prefs.cliOpenLinks} onChange={(value) => void saveOwnerPref("cli", { cliOpenLinks: value })} />} />
          <SettingsRow title="Shell integration" description="Status and cwd hooks for zsh/bash." control={<Switch label="Shell integration" checked={prefs.cliShellIntegration} onChange={(value) => void saveOwnerPref("cli", { cliShellIntegration: value })} />} />
          <SettingsRow title="Signed-in profile" value={profile} onOpen={() => open("computers")} />
        </Card>
      </Section>
    </>
  );
}

function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (error: unknown) {
      console.warn("[settings] copy failed", error instanceof Error ? error.name : typeof error);
      notify({ tone: "error", title: "Couldn't copy", body: "Select the command and copy it." });
    }
  };
  return (
    <div className="flex h-9 items-center gap-2 rounded-md border border-border-default bg-surface-sunken pr-1.5 pl-3">
      <code className="type-mono min-w-0 flex-1 truncate text-text-primary select-all">{command}</code>
      <IconButton icon={copied ? Check : Copy} label={copied ? "Copied" : `Copy ${command}`} onClick={() => void copy()} />
    </div>
  );
}
