"use client";
import { DEFAULTS_UNAVAILABLE_LABEL } from "../agents-providers/StudioDefaultsGroup.js";
import { useCallback, useEffect, useState } from "react";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow.js";
import { Switch } from "../studio/primitives/Switch.js";

/** WS-15 GET/PUT /api/studio/computer-defaults on the owner Main connection. */
export interface ComputerDefaults { revision: number; defaultComputer: string; keepAgentsRunning: boolean }
export interface ComputerDefaultsWrite { baseRevision: number; defaultComputer: string; keepAgentsRunning: boolean }
/** "primary" is the Main computer; other ids are the durable UUIDs of owned machines and paired nodes. */
export interface DefaultComputerChoice { id: string; label: string }

const UNAVAILABLE = "__unavailable__";

function isConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && ("status" in error || "httpStatus" in error)
    && ((error as { status?: number }).status === 409 || (error as { httpStatus?: number }).httpStatus === 409);
}

/**
 * Figma 3g.8 Defaults: where new terminals and chats start, and whether agents keep running. The saved computer is a
 * preference only (the host resolves it against its authorized inventory at launch); one that is not in this list
 * shows as unavailable and stays selected until the owner picks another. Saving never launches anything.
 */
export function ComputerDefaultsCard(props: {
  computers: readonly DefaultComputerChoice[];
  load(signal?: AbortSignal): Promise<ComputerDefaults>;
  save(body: ComputerDefaultsWrite): Promise<ComputerDefaults>;
  /** The owner's Main computer couldn't be resolved: say so, never read another runtime. */
  unavailable?: boolean;
}) {
  return (
    <div className="mx-computer-defaults">
      {props.unavailable ? <UnavailableDefaults /> : <ComputerDefaultsContent {...props} />}
    </div>
  );
}

function UnavailableDefaults() {
  return (
    <SettingsCard title="Defaults">
      <SettingsRow label={DEFAULTS_UNAVAILABLE_LABEL} description="Your Main computer couldn't be reached. Try again later." />
    </SettingsCard>
  );
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { status, httpStatus } = error as { status?: unknown; httpStatus?: unknown };
  return typeof status === "number" ? status : typeof httpStatus === "number" ? httpStatus : undefined;
}

function ComputerDefaultsContent({ computers, load, save }: {
  computers: readonly DefaultComputerChoice[];
  load(signal?: AbortSignal): Promise<ComputerDefaults>;
  save(body: ComputerDefaultsWrite): Promise<ComputerDefaults>;
}) {
  const [state, setState] = useState<ComputerDefaults | null>(null);
  // "refused": the gateway won't serve this session (401/403); retrying can't help, so it reads as unavailable.
  const [failed, setFailed] = useState<false | "failed" | "refused">(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const read = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await load(signal);
      if (signal?.aborted) return;
      setState(next);
      setFailed(false);
    } catch (error: unknown) {
      if (signal?.aborted) return;
      console.warn("[computer-defaults] load failed", error instanceof Error ? error.name : typeof error);
      const status = statusOf(error);
      setFailed(status === 401 || status === 403 ? "refused" : "failed");
    }
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [read]);

  const write = async (patch: Partial<Pick<ComputerDefaults, "defaultComputer" | "keepAgentsRunning">>) => {
    if (!state) return;
    setSaving(true);
    setNotice(null);
    try {
      setState(await save({ baseRevision: state.revision, defaultComputer: patch.defaultComputer ?? state.defaultComputer,
        keepAgentsRunning: patch.keepAgentsRunning ?? state.keepAgentsRunning }));
    } catch (error: unknown) {
      if (isConflict(error)) {
        setNotice("Changed on another device. Showing the latest.");
        await read();
      } else {
        console.warn("[computer-defaults] save failed", error instanceof Error ? error.name : typeof error);
        setNotice("Couldn't save. Try again.");
      }
    } finally {
      setSaving(false);
    }
  };

  if (failed === "refused") return <UnavailableDefaults />;
  if (failed) {
    return (
      <SettingsCard title="Defaults">
        <SettingsRow label="Defaults didn't load" control={
          <Button tone="studio" variant="outline" size="sm" onClick={() => void read()}>Retry</Button>} />
      </SettingsCard>
    );
  }
  if (!state) return null;
  const known = computers.some((computer) => computer.id === state.defaultComputer);
  return (
    <SettingsCard title="Defaults">
      <SettingsRow label="New terminals and chats start on"
        control={
          <Select value={known ? state.defaultComputer : UNAVAILABLE} disabled={saving}
            onValueChange={(id) => { if (id !== UNAVAILABLE) void write({ defaultComputer: id }); }}>
            <SelectTrigger tone="studio" aria-label="New terminals and chats start on"><SelectValue /></SelectTrigger>
            <SelectContent>
              {known ? null : <SelectItem value={UNAVAILABLE} disabled>Saved computer unavailable</SelectItem>}
              {computers.map((computer) => <SelectItem key={computer.id} value={computer.id}>{computer.label}</SelectItem>)}
            </SelectContent>
          </Select>
        } />
      <SettingsRow label="Keep agents running when Matrix closes" description="Matrix computers and SSH servers only."
        control={<Switch label="Keep agents running when Matrix closes" checked={state.keepAgentsRunning} disabled={saving}
          onCheckedChange={(on) => void write({ keepAgentsRunning: on })} />} />
      {notice ? <p className="mx-computers__note" role="status">{notice}</p> : null}
    </SettingsCard>
  );
}
