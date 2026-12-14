import { SshTarget, type SshHost, type SshHostList } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Checkbox } from "@mos/ui/components/checkbox";
import { TextField } from "@mos/ui/components/text-field";
import { Lock, Server } from "lucide-react";
import { useState } from "react";

import { plural } from "../labels";

type HostPickerProps = {
  readonly list: SshHostList | null;
  readonly failed: boolean;
  readonly joined: ReadonlySet<string>;
  readonly onConnect: (hosts: readonly string[]) => void;
  readonly onCancel: () => void;
};

const address = (host: SshHost) => {
  const target = host.hostName ?? host.alias;
  const user = host.user ? `${host.user}@` : "";
  return `${user}${target}${host.port ? `:${host.port}` : ""}`;
};

const Intro = ({ list, failed }: { readonly list: SshHostList | null; readonly failed: boolean }) => {
  if (failed) return "Matrix could not read ~/.ssh/config. Type a host below.";
  if (!list) return "Reading ~/.ssh/config…";
  if (!list.configFound) return "No ~/.ssh/config on this computer. Type a host to join.";
  if (list.hosts.length === 0) return "~/.ssh/config has no named hosts. Type a host to join.";
  return `Matrix found ${plural(list.hosts.length, "host")} in ~/.ssh/config. Pick the ones to join.`;
};

export const HostPicker = ({ list, failed, joined, onConnect, onCancel }: HostPickerProps) => {
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [typed, setTyped] = useState("");
  const other = typed.trim();
  const otherValid = other.length > 0 && SshTarget.safeParse(other).success;
  const chosen = [...picked, ...(otherValid && !picked.includes(other) ? [other] : [])];
  const toggle = (alias: string, on: boolean) =>
    setPicked((current) => (on ? [...current, alias] : current.filter((entry) => entry !== alias)));

  return (
    <div className="flex flex-col gap-4">
      <p className="text-body text-muted-foreground">
        <Intro list={list} failed={failed} />
      </p>
      {list && list.hosts.length > 0 ? (
        <ul aria-label="SSH hosts" className="flex max-h-80 flex-col overflow-y-auto rounded-lg border border-border">
          {list.hosts.map((host) => (
            <li
              key={host.alias}
              className="flex min-h-12 items-center gap-3 border-b border-border px-3 last:border-b-0"
            >
              <Checkbox
                label={host.alias}
                icon={<Server />}
                checked={picked.includes(host.alias)}
                onCheckedChange={(on) => toggle(host.alias, on)}
              />
              <span className="min-w-0 flex-1 truncate font-mono text-caption text-muted-foreground">
                {address(host)}
              </span>
              {joined.has(host.alias) ? <span className="text-caption text-faint-foreground">Joined</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <TextField
        label="Other host"
        placeholder="user@host"
        value={typed}
        maxLength={255}
        onValueChange={setTyped}
        onKeyDown={(event) => {
          if (event.key === "Enter" && chosen.length > 0) onConnect(chosen);
        }}
      />
      {other.length > 0 && !otherValid ? (
        <p className="text-caption text-status-failed-text">Use a host name from ~/.ssh/config or user@host.</p>
      ) : null}
      <p className="flex items-center gap-1.5 text-caption text-muted-foreground [&>svg]:size-3.5">
        <Lock aria-hidden="true" />
        Signs in with your SSH agent and keys. Matrix never sees or stores them.
      </p>
      <div className="flex items-center justify-between gap-2 pt-1">
        <Button variant="ghost" size="md" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" size="md" disabled={chosen.length === 0} onClick={() => onConnect(chosen)}>
          {chosen.length > 1 ? `Connect ${chosen.length} hosts` : "Connect host"}
        </Button>
      </div>
    </div>
  );
};
