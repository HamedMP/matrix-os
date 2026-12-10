import { Check, LoaderCircle, RefreshCw } from "@renderer/lib/hugeicons";
import { useMemo, useEffect, useState } from "react";
import type { OwnedComputerSummary } from "@matrix-os/contracts";
import { ComputerDefaultsSchema, UpdateComputerDefaultsSchema } from "@matrix-os/contracts/lifecycle";
import { createOwnedComputersTransport } from "../owned-computers-transport";
import {
  COMPUTER_DEFAULTS_PATH, ComputerDefaultsCard, ComputerNamesCard, OwnedComputersPanel, defaultComputerChoices, type ComputerDefaultsWrite,
} from "@matrix-os/ui/owned-computers";
import { ADD_COMPUTER_TITLE, COMPUTE_NODES_FLAG, ComputeNodeDetailPanel, addComputerTabRef, computeNodesClient, useComputeNodeRows } from "@matrix-os/ui/compute-onboarding";
import { ComputerIdentityMarkButton, studioHost, useComputerIdentityDetails } from "@matrix-os/ui/studio";
import { ComputerNameInline } from "@matrix-os/ui/owned-computers";
import { useDesktopFlagLookup } from "../../studio/use-desktop-studio-flags";
import {
  matrixComputerAvailabilityLabel,
  type MatrixComputer,
} from "@matrix-os/contracts";
import { Button } from "../../../design/primitives";
import { useConnection } from "../../../stores/connection";
import { useRuntimeComputers } from "../../../stores/runtime-computers";
import { Card, Empty, SettingsSectionHeader } from "./section-kit";

function ComputerCard({
  computer,
  selected,
  switching,
  onSelect,
}: {
  computer: MatrixComputer;
  selected: boolean;
  switching: boolean;
  onSelect: (computer: MatrixComputer) => void;
}) {
  const unavailable = computer.availability !== "available";
  // t14m (a): the identity-store name is the one display name; the platform label is its default.
  const computerId = `computer:${computer.runtimeSlot}`;
  const { name } = useComputerIdentityDetails(computerId, computer.label);
  const buttonLabel = selected
    ? "Current computer"
    : unavailable
      ? `${name} is ${matrixComputerAvailabilityLabel(computer).toLowerCase()}`
      : `Use ${name}`;

  return (
    <div
      className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
      style={{
        background: selected ? "var(--accent-muted)" : "var(--bg-raised)",
        borderColor: selected ? "var(--accent)" : "var(--border-subtle)",
      }}
    >
      <div className="flex min-w-0 items-center gap-3">
        {/* Figma section 89: the computer's mark, as the sidebar shows it, and the way to change it. */}
        <ComputerIdentityMarkButton computerId={computerId} name={name} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {/* Hamed 15:3x: renamed in place through the identity store, like the sidebar. */}
            <ComputerNameInline computerId={computerId} defaultLabel={computer.label} />
            {selected ? <Check size={14} style={{ color: "var(--accent)" }} aria-hidden="true" /> : null}
          </div>
          <div className="flex items-center gap-2 text-xs" style={{ color: "var(--text-tertiary)" }}>
            <span className="truncate">{computer.handle}</span>
            {/* Figma 3g.8 "Matrix computer · eu-central": the primary's verified zone only (WS-15 775607f728). */}
            {computer.runtimeSlot === "primary" && computer.hostedRegion ? <span>· {computer.hostedRegion}</span> : null}
            <span aria-hidden="true">·</span>
            <span>{matrixComputerAvailabilityLabel(computer)}</span>
          </div>
        </div>
      </div>
      <Button
        variant={selected ? "ghost" : "subtle"}
        className="shrink-0 justify-center"
        disabled={selected || unavailable || switching}
        aria-label={buttonLabel}
        onClick={() => onSelect(computer)}
      >
        {switching ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : null}
        {switching ? "Switching…" : selected ? "Current" : "Use"}
      </Button>
    </div>
  );
}

export default function RuntimeSection() {
  const isFlagOn = useDesktopFlagLookup();
  // Figma 3g.8: paired matrix-node machines are rows of the same "Your computers" card.
  // Figma 3g.8: a paired node's row chevron opens its detail in place of the list.
  const nodes = useComputeNodeRows({ enabled: isFlagOn(COMPUTE_NODES_FLAG), withDetail: true });
  const connectionStatus = useConnection((state) => state.status);
  const handle = useConnection((state) => state.handle);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const loadState = useRuntimeComputers((state) => state.status);
  const computers = useRuntimeComputers((state) => state.computers);
  const serverSelectedSlot = useRuntimeComputers((state) => state.runtimeSlot);
  const switchingSlot = useRuntimeComputers((state) => state.switchingSlot);
  const switchError = useRuntimeComputers((state) => state.switchError);
  const refresh = useRuntimeComputers((state) => state.refresh);
  const selectComputer = useRuntimeComputers((state) => state.select);
  // The inventory response's selectedSlot reflects the credential in use; the
  // persisted profile slot is only a fallback until the first refresh lands.
  const selectedSlot = serverSelectedSlot ?? runtimeSlot;
  const api = useConnection((state) => state.api);
  const userId = useConnection((state) => state.userId);
  const ownedTransport = useMemo(() => api && createOwnedComputersTransport(api), [api]);
  // Figma 3g.8 Defaults live on the owner's Main gateway (WS-15 616f386946), whichever runtime this window shows.
  const [owned, setOwned] = useState<readonly OwnedComputerSummary[]>([]);
  const defaultChoices = useMemo(() => defaultComputerChoices(owned, nodes.nodes), [owned, nodes.nodes]);
  const mainDefaults = useMemo(() => {
    if (!api) return null;
    const main = api.forSession({ runtimeSlot: "primary", authGeneration });
    return {
      load: async () => ComputerDefaultsSchema.parse(await main.get(COMPUTER_DEFAULTS_PATH, { cache: "no-store" })),
      save: async (body: ComputerDefaultsWrite) =>
        ComputerDefaultsSchema.parse(await main.put(COMPUTER_DEFAULTS_PATH, UpdateComputerDefaultsSchema.parse(body))),
    };
  }, [api, authGeneration]);

  useEffect(() => {
    void refresh();
  }, [authGeneration, connectionStatus, handle, platformHost, refresh, runtimeSlot]);

  async function switchComputer(computer: MatrixComputer): Promise<void> {
    if (computer.runtimeSlot === selectedSlot || computer.availability !== "available" || switchingSlot) return;
    await selectComputer(computer.runtimeSlot);
  }

  return (
    <>
      <SettingsSectionHeader
        title="Computers"
        description="Choose the Matrix computer this desktop app connects to."
      />
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>Your computers</p>
            <p className="text-xs" style={{ color: "var(--text-tertiary)" }}>
              Chats, tasks, files, and terminals follow the selected computer.
            </p>
          </div>
          <Button
            variant="ghost"
            aria-label="Refresh computers"
            disabled={loadState === "loading"}
            onClick={() => void refresh({ force: true })}
          >
            <RefreshCw size={14} className={loadState === "loading" ? "animate-spin" : ""} aria-hidden="true" />
            Refresh
          </Button>
        </div>

        {loadState === "loading" ? (
          <div className="flex items-center gap-2 py-3 text-sm" style={{ color: "var(--text-tertiary)" }}>
            <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
            Loading computers…
          </div>
        ) : null}

        {loadState === "error" ? <Empty text="Computers are unavailable right now." /> : null}
        {loadState === "ready" && computers.length === 0 ? <Empty text="No computers are available yet." /> : null}

        {loadState === "ready" ? (
          <div className="flex flex-col gap-2">
            {computers.map((computer) => (
              <ComputerCard
                key={computer.runtimeSlot}
                computer={computer}
                selected={computer.runtimeSlot === selectedSlot}
                switching={switchingSlot === computer.runtimeSlot}
                onSelect={(next) => {
                  void switchComputer(next);
                }}
              />
            ))}
          </div>
        ) : null}

        {switchError ? (
          <p role="alert" className="text-xs" style={{ color: "var(--danger-text)" }}>
            Couldn&apos;t switch computers. Try again.
          </p>
        ) : null}
      </Card>
      <Card>
        {nodes.selected ? (
          <ComputeNodeDetailPanel key={nodes.selected.id} node={nodes.selected} at={nodes.at} client={computeNodesClient()}
            onBack={nodes.closeDetail} onRemoved={() => { nodes.closeDetail(); nodes.refresh(); }} />
        ) : ownedTransport ? (
          <OwnedComputersPanel scope={JSON.stringify([userId, authGeneration, platformHost])} transport={ownedTransport} onChanged={() => { void refresh({ force: true }); }} trailingRows={nodes.rows} onLoaded={setOwned}
            onPairNode={isFlagOn(COMPUTE_NODES_FLAG) ? () => studioHost.host.openTab(addComputerTabRef(), { title: ADD_COMPUTER_TITLE }) : undefined} />
        ) : (
          <Empty text="Sign in to manage your own computers." />
        )}
      </Card>
      {mainDefaults && !nodes.selected ? (
        <ComputerDefaultsCard computers={defaultChoices} load={mainDefaults.load} save={mainDefaults.save} />
      ) : null}
      {nodes.selected ? null : <ComputerNamesCard />}
    </>
  );
}
