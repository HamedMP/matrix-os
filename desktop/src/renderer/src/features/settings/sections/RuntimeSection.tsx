import { LoaderCircle, RefreshCw } from "@renderer/lib/hugeicons";
import { useMemo, useEffect, useState } from "react";
import type { OwnedComputerSummary } from "@matrix-os/contracts";
import { ComputerDefaultsSchema, UpdateComputerDefaultsSchema } from "@matrix-os/contracts/lifecycle";
import { createOwnedComputersTransport } from "../owned-computers-transport";
import {
  COMPUTER_DEFAULTS_PATH, ComputerDefaultsCard, ComputerNamesCard, HostedComputerRow, OwnedComputersPanel, defaultComputerChoices,
  type ComputerDefaultsWrite, type ComputerStatus,
} from "@matrix-os/ui/owned-computers";
import { ADD_COMPUTER_TITLE, COMPUTE_NODES_FLAG, ComputeNodeDetailPanel, addComputerTabRef, computeNodesClient, useComputeNodeRows } from "@matrix-os/ui/compute-onboarding";
import { studioHost, useComputerIdentityDetails } from "@matrix-os/ui/studio";
import { useDesktopFlagLookup } from "../../studio/use-desktop-studio-flags";
import {
  matrixComputerAvailabilityLabel,
  type MatrixComputer,
} from "@matrix-os/contracts";
import { Button } from "../../../design/primitives";
import { useConnection } from "../../../stores/connection";
import { useRuntimeComputers } from "../../../stores/runtime-computers";
import { Card, Empty, SettingsSectionHeader } from "./section-kit";

/** Use / Current for a runtime computer (Figma 3g.8 on Electron): switches this desktop app to it. */
function SwitchButton({ computer, selected, switching, onSelect }: {
  computer: MatrixComputer; selected: boolean; switching: boolean; onSelect: (computer: MatrixComputer) => void;
}) {
  const unavailable = computer.availability !== "available";
  // t14m (a): the identity-store name is the one display name; the platform label is its default.
  const { name } = useComputerIdentityDetails(`computer:${computer.runtimeSlot}`, computer.label);
  const buttonLabel = selected
    ? "Current computer"
    : unavailable
      ? `${name} is ${matrixComputerAvailabilityLabel(computer).toLowerCase()}`
      : `Use ${name}`;
  return (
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
  );
}

const RUNTIME_STATUS: Record<MatrixComputer["availability"], ComputerStatus> = {
  available: "connected", starting: "connecting", unavailable: "offline",
};

/**
 * A runtime computer that isn't an owned machine (the hosted Main computer, previews) as a row of the one
 * 'Your computers' list: its mark and in-place rename (HostedComputerRow), handle, verified region, state, Use / Current.
 */
function RuntimeComputerRow(props: { computer: MatrixComputer; selected: boolean; switching: boolean; onSelect: (computer: MatrixComputer) => void }) {
  const { computer } = props;
  // Figma 3g.8 "Matrix computer · eu-central": the primary's verified zone only (WS-15 775607f728).
  const detail = [computer.handle, computer.runtimeSlot === "primary" ? computer.hostedRegion : undefined,
    computer.availability === "available" ? undefined : matrixComputerAvailabilityLabel(computer)].filter(Boolean).join(" · ");
  return <HostedComputerRow computerId={`computer:${computer.runtimeSlot}`} name={computer.label} detail={detail}
    connection={RUNTIME_STATUS[computer.availability]} action={<SwitchButton {...props} />} />;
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
  // null until the owned list first loads: until then owned runtimes aren't listed, so none shows twice.
  const [ownedList, setOwned] = useState<readonly OwnedComputerSummary[] | null>(null);
  const owned = useMemo(() => ownedList ?? [], [ownedList]);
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

  const rowsReady = loadState === "ready";
  const switchProps = (computer: MatrixComputer) => ({
    computer, selected: computer.runtimeSlot === selectedSlot, switching: switchingSlot === computer.runtimeSlot,
    onSelect: (next: MatrixComputer) => { void switchComputer(next); },
  });
  const runtimeRow = (computer: MatrixComputer) => <RuntimeComputerRow key={computer.runtimeSlot} {...switchProps(computer)} />;
  // Lead (QA c12cf3d727): one 'Your computers' list. Owned machines are the owned list's rows, with Use / Current;
  // every other runtime computer leads the same list.
  const leading = computers.filter((computer) => computer.kind !== "owned"
    || (ownedList !== null && !ownedList.some((item) => item.runtimeSlot === computer.runtimeSlot)));
  const ownedSwitch = (item: OwnedComputerSummary) => {
    const computer = rowsReady ? computers.find((candidate) => candidate.runtimeSlot === item.runtimeSlot) : undefined;
    return computer ? <SwitchButton {...switchProps(computer)} /> : null;
  };
  const runtimeNotes = (
    <>
      {loadState === "loading" ? (
        <div className="flex items-center gap-2 py-3 text-sm" style={{ color: "var(--text-tertiary)" }}>
          <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
          Loading computers…
        </div>
      ) : null}
      {loadState === "error" ? <Empty text="Computers are unavailable right now." /> : null}
      {rowsReady && computers.length === 0 ? <Empty text="No computers are available yet." /> : null}
      {switchError ? (
        <p role="alert" className="text-xs" style={{ color: "var(--danger-text)" }}>
          Couldn&apos;t switch computers. Try again.
        </p>
      ) : null}
    </>
  );

  return (
    <>
      <SettingsSectionHeader
        title="Computers"
        description="Choose the Matrix computer this desktop app connects to."
      />
      <Card>
        {nodes.selected ? (
          <ComputeNodeDetailPanel key={nodes.selected.id} node={nodes.selected} at={nodes.at} client={computeNodesClient()}
            onBack={nodes.closeDetail} onRemoved={() => { nodes.closeDetail(); nodes.refresh(); }} />
        ) : ownedTransport ? (
          <>
            <OwnedComputersPanel scope={JSON.stringify([userId, authGeneration, platformHost])} transport={ownedTransport}
              onChanged={() => { void refresh({ force: true }); }} onRefresh={() => { void refresh({ force: true }); }}
              leadingRow={rowsReady && leading.length > 0 ? <>{leading.map(runtimeRow)}</> : undefined}
              rowAction={ownedSwitch} trailingRows={nodes.rows} onLoaded={setOwned}
              onPairNode={isFlagOn(COMPUTE_NODES_FLAG) ? () => studioHost.host.openTab(addComputerTabRef(), { title: ADD_COMPUTER_TITLE }) : undefined} />
            {runtimeNotes}
          </>
        ) : (
          <section aria-label="Your computers" className="mx-computers">
            <div className="mx-computers__head">
              <div className="min-w-0"><h3>Your computers</h3></div>
              <div className="mx-computers__actions">
                <Button variant="ghost" aria-label="Refresh computers" disabled={loadState === "loading"} onClick={() => void refresh({ force: true })}>
                  <RefreshCw size={14} className={loadState === "loading" ? "animate-spin" : ""} aria-hidden="true" />
                  Refresh
                </Button>
              </div>
            </div>
            {rowsReady && computers.length > 0
              ? <ul className="mx-settings-card mx-computers__list" aria-label="Connected computers">{computers.map(runtimeRow)}</ul> : null}
            {runtimeNotes}
            <Empty text="Sign in to manage your own computers." />
          </section>
        )}
      </Card>
      {mainDefaults && !nodes.selected ? (
        <ComputerDefaultsCard computers={defaultChoices} load={mainDefaults.load} save={mainDefaults.save} />
      ) : null}
      {nodes.selected ? null : <ComputerNamesCard />}
    </>
  );
}
