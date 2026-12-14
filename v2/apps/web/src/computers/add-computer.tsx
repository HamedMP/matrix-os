import type { SshHostList } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { StateMessage } from "@mos/ui/components/state-message";
import { useRouter } from "@tanstack/react-router";
import { ArrowLeft, MonitorSmartphone } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { HostPicker } from "./host-picker";
import { JoinRow } from "./join-list";
import { computersPort, useComputers } from "./use-computers";

const Panel = ({ title, onBack, children }: { title: string; onBack?: () => void; children: ReactNode }) => (
  <div className="flex min-h-full items-center justify-center px-6 py-10">
    <section className="flex w-full max-w-155 flex-col gap-4 rounded-xl border border-border bg-card p-6">
      <header className="flex items-center gap-2">
        {onBack ? <IconButton size="sm" label="Back" icon={<ArrowLeft />} onClick={onBack} /> : null}
        <h1 className="text-title text-balance">{title}</h1>
      </header>
      {children}
    </section>
  </div>
);

export const AddComputer = () => {
  const router = useRouter();
  const port = computersPort();
  const state = useComputers();
  const [list, setList] = useState<SshHostList | null>(null);
  const [failed, setFailed] = useState(false);
  const [joinIds, setJoinIds] = useState<readonly string[]>([]);

  useEffect(() => {
    if (port.availability !== "desktop") return;
    let live = true;
    port.hosts().then(
      (found) => live && setList(found),
      (error: unknown) => {
        if (!(error instanceof Error)) throw error;
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [port]);

  const back = () => router.history.back();

  if (port.availability !== "desktop") {
    return (
      <Panel title="Add a computer" onBack={back}>
        <StateMessage
          icon={<MonitorSmartphone />}
          title="Open Matrix on your computer"
          body="Adding a computer over SSH needs the Matrix desktop app. Open it there and add the host from Computers."
        />
      </Panel>
    );
  }

  const joins = joinIds.flatMap((id) => state.joins[id] ?? []);
  const joined = new Set(state.computers.map((computer) => computer.host));
  if (joins.length === 0) {
    return (
      <Panel title="Add SSH hosts" onBack={back}>
        <HostPicker
          list={list}
          failed={failed}
          joined={joined}
          onCancel={back}
          onConnect={(hosts) => setJoinIds(hosts.map((host) => port.join(host)))}
        />
      </Panel>
    );
  }

  const running = joins.filter((join) => join.state === "running").length;
  const done = joins.filter((join) => join.step === "join" && join.state === "done");
  const notJoined = joins.filter((join) => join.state === "failed").length;
  const title =
    running > 0
      ? `Connecting ${joins.length === 1 ? "1 host" : `${joins.length} hosts`}`
      : notJoined > 0
        ? `${done.length} joined · ${notJoined} not joined`
        : "Computers added";
  const retry = (index: number, host: string) => {
    const previous = joinIds[index];
    if (previous) port.forgetJoin(previous);
    setJoinIds((ids) => ids.map((id, at) => (at === index ? port.join(host) : id)));
  };
  const finish = () => {
    const first = done[0]?.computer;
    if (first) void router.navigate({ to: "/computers/$computerId", params: { computerId: first.id } });
    else back();
  };

  return (
    <Panel title={title}>
      <p className="text-body text-muted-foreground">
        {running > 0
          ? "About a minute. Keep using Matrix while this runs."
          : "Your terminals and Spaces on them show up in the sidebar."}
      </p>
      <ul aria-label="Hosts" className="flex flex-col rounded-lg border border-border">
        {joins.map((join, index) => (
          <JoinRow key={join.joinId} progress={join} onRetry={() => retry(index, join.host)} />
        ))}
      </ul>
      <div className="flex items-center justify-between gap-2 pt-1">
        <Button variant="ghost" size="md" onClick={() => setJoinIds([])}>
          Add more
        </Button>
        <Button variant="primary" size="md" onClick={finish}>
          Continue
        </Button>
      </div>
    </Panel>
  );
};
