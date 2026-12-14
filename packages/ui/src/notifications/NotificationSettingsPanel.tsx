"use client";

import React, { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { NotificationDevice, NotificationPreferences, NotificationSettingsClient } from "@matrix-os/contracts/notifications";
import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";

export type { NotificationSettingsClient } from "@matrix-os/contracts/notifications";

const EVENT_LABELS = [
  ["approval", "Task needs approval"], ["question", "Agent asks a question"],
  ["replyFinished", "Reply finishes"], ["runFailed", "Run fails"],
] as const;
const REPLY_DURATION = [[0, "Any length"], [10, "10 seconds"], [30, "30 seconds"], [60, "1 minute"], [300, "5 minutes"]] as const;
const PHONE_DELAY = [[0, "Immediately"], [30, "30 seconds"], [60, "1 minute"], [120, "2 minutes"], [300, "5 minutes"]] as const;
const AWAY_AFTER = [[60, "1 minute"], [180, "3 minutes"], [300, "5 minutes"], [600, "10 minutes"], [900, "15 minutes"]] as const;
const PHONE_MODE = [["when_away", "When away"], ["always", "Always"], ["never", "Never"]] as const;
const PERMISSION_LABELS = { granted: "Allowed", denied: "Blocked in system settings", default: "Permission not granted" };

const ROW = "flex min-h-11 min-w-0 items-center justify-between gap-3 py-2 text-sm text-[var(--text-primary)]";
const HELP_TEXT = "text-sm text-[var(--text-secondary)]";
const ACTION = "max-w-full focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[var(--ring,var(--text-primary))] max-md:min-h-11";

type GroupHeading = "h2" | "h3" | "h4";

function Group({ title, heading: Heading, children }: { title: string; heading: GroupHeading; children: ReactNode }) {
  const headingId = useId();
  return <section className="min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 pb-1 pt-3" aria-labelledby={headingId}>
    <Heading id={headingId} className="mb-1 text-sm font-medium leading-5 text-[var(--text-primary)]">{title}</Heading>
    <div className="divide-y divide-[var(--border-subtle)]">{children}</div>
  </section>;
}

function Check({ label, hint, ariaLabel, checked, onChange, disabled }: {
  label: string; hint?: string; ariaLabel?: string; checked: boolean; onChange(value: boolean): void; disabled?: boolean;
}) {
  const labelId = useId();
  const hintId = `${labelId}-hint`;
  return <label className={`${ROW} cursor-pointer has-disabled:cursor-default`}>
    <span className="min-w-0 wrap-break-word">
      <span id={labelId} className="block">{label}</span>
      {hint ? <span id={hintId} className="mt-0.5 block text-xs text-[var(--text-secondary)]">{hint}</span> : null}
    </span>
    <input className="size-4 shrink-0 accent-[var(--primary,var(--text-primary))] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring,var(--text-primary))] disabled:opacity-50"
      type="checkbox" aria-label={ariaLabel} aria-labelledby={ariaLabel ? undefined : labelId} aria-describedby={hint ? hintId : undefined}
      checked={checked} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)} />
  </label>;
}

function Choice<T extends string | number>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange(value: T): void; disabled?: boolean;
}) {
  return <div className={`${ROW} flex-wrap`}>
    <span className="min-w-0 flex-[1_1_10rem] wrap-break-word">{label}</span>
    <Select disabled={disabled} value={String(value)} onValueChange={(selected) => {
      const match = options.find(([option]) => String(option) === selected);
      if (match) onChange(match[0]);
    }}>
      <SelectTrigger aria-label={label} size="sm" className="max-w-full shrink-0 max-md:min-h-11"><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        {options.map(([option, name]) => <SelectItem key={option} value={String(option)}>{name}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}

function applyEdits<T extends object>(previous: T, draft: T, latest: T): T {
  const edits = Object.entries(draft).filter(([key, value]) => previous[key as keyof T] !== value);
  return { ...latest, ...Object.fromEntries(edits) };
}

export function NotificationSettingsPanel({ client, groupHeading = "h3" }: { client: NotificationSettingsClient; groupHeading?: GroupHeading }) {
  const lifetime = useRef<AbortController | null>(null);
  const preferenceWrite = useRef(false);
  const deviceAction = useRef(false);
  const [base, setBase] = useState<NotificationPreferences | null | undefined>();
  const [draft, setDraft] = useState<NotificationPreferences | null>(null);
  const [latest, setLatest] = useState<NotificationPreferences | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preferencesMessage, setPreferencesMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [devices, setDevices] = useState<NotificationDevice[] | null | undefined>();
  const [pendingDevice, setPendingDevice] = useState<string | null>(null);
  const [deviceMessage, setDeviceMessage] = useState<{ text: string; error: boolean } | null>(null);

  const refreshPreferences = useCallback(async (signal: AbortSignal) => {
    try {
      const settings = await client.getPreferences(signal);
      if (!signal.aborted) { setBase(settings); setDraft(settings); }
    } catch (error: unknown) {
      if (!signal.aborted) {
        console.warn("Notification preferences could not load", error instanceof Error ? error.name : "UnknownError");
        setBase(null);
      }
    }
  }, [client]);
  const refreshDevices = useCallback(async (signal: AbortSignal) => {
    try {
      const list = await client.listDevices(signal);
      if (!signal.aborted) setDevices(list);
    } catch (error: unknown) {
      if (!signal.aborted) {
        console.warn("Notification devices could not load", error instanceof Error ? error.name : "UnknownError");
        setDevices(null);
      }
    }
  }, [client]);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void refreshPreferences(controller.signal);
    void refreshDevices(controller.signal);
    return () => controller.abort();
  }, [refreshDevices, refreshPreferences]);

  function edit<GroupKey extends "events" | "phone" | "content", Key extends keyof NotificationPreferences[GroupKey]>(
    group: GroupKey, key: Key, value: NotificationPreferences[GroupKey][Key],
  ) {
    setPreferencesMessage(null);
    setDraft(current => current ? { ...current, [group]: { ...current[group], [key]: value } } : current);
  }

  async function loadConflict(signal: AbortSignal) {
    try {
      const settings = await client.getPreferences(signal);
      if (!signal.aborted) setLatest(settings);
    } catch (error: unknown) {
      if (!signal.aborted) {
        console.warn("Latest notification preferences could not load", error instanceof Error ? error.name : "UnknownError");
      }
    }
  }

  async function save() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !draft || preferenceWrite.current || conflict) return;
    preferenceWrite.current = true;
    setSaving(true);
    setPreferencesMessage(null);
    try {
      const response = await client.putPreferences(signal, draft);
      if (signal.aborted) return;
      if (response.status === "conflict") {
        setConflict(true);
        await loadConflict(signal);
        return;
      }
      setDraft(response.preferences);
      setBase(response.preferences);
      setPreferencesMessage({ text: "Changes saved.", error: false });
    } catch (error: unknown) {
      if (!signal.aborted) {
        console.warn("Notification preferences could not save", error instanceof Error ? error.name : "UnknownError");
        setPreferencesMessage({ text: "Could not save notification settings. Try again.", error: true });
      }
    } finally {
      preferenceWrite.current = false;
      if (!signal.aborted) setSaving(false);
    }
  }

  function resolveConflict(keep: boolean) {
    if (!base || !draft || !latest) return;
    setDraft(keep ? { ...latest, events: applyEdits(base.events, draft.events, latest.events),
      phone: applyEdits(base.phone, draft.phone, latest.phone), content: applyEdits(base.content, draft.content, latest.content) } : latest);
    setBase(latest);
    setLatest(null);
    setConflict(false);
  }

  async function actOnDevice(deviceId: string, enabled?: boolean) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || deviceAction.current) return;
    deviceAction.current = true;
    setPendingDevice(deviceId);
    setDeviceMessage(null);
    try {
      if (enabled === undefined) {
        const { delivered } = await client.sendTest(signal, deviceId);
        if (!signal.aborted) setDeviceMessage(delivered
          ? { text: "Test notification displayed.", error: false }
          : { text: "Test notification was unavailable on this device.", error: true });
      } else {
        const device = await client.patchDevice(signal, deviceId, { enabled });
        if (!signal.aborted) setDevices(current => current?.map(entry => entry.deviceId === device.deviceId ? device : entry));
      }
    } catch (error: unknown) {
      if (!signal.aborted) {
        console.warn("Notification device action failed", error instanceof Error ? error.name : "UnknownError");
        setDeviceMessage({ text: enabled === undefined ? "Could not send a test notification. Try again shortly."
          : "Could not update this device. Try again.", error: true });
      }
    } finally {
      deviceAction.current = false;
      if (!signal.aborted) setPendingDevice(null);
    }
  }

  const dirty = Boolean(base && draft && JSON.stringify(base) !== JSON.stringify(draft));
  const controlsDisabled = saving || conflict;
  return <div className="grid min-w-0 gap-4">
    {base === undefined ? <p role="status" className={HELP_TEXT}>Loading notification settings…</p> : null}
    {base === null ? <div className="space-y-2"><p role="alert" className={HELP_TEXT}>Notification settings are unavailable.</p>
      <Button className={ACTION} variant="secondary" onClick={() => {
        if (lifetime.current) void refreshPreferences(lifetime.current.signal);
      }}>Reload notification settings</Button></div> : null}
    {draft ? <>
      <Group heading={groupHeading} title="Notify me when">
        {EVENT_LABELS.map(([key, label]) => <Check key={key} label={label} checked={draft.events[key]} disabled={controlsDisabled}
          onChange={value => edit("events", key, value)} />)}
        <Choice label="Minimum reply duration" value={draft.events.minReplySeconds} options={REPLY_DURATION}
          disabled={controlsDisabled} onChange={value => edit("events", "minReplySeconds", value)} />
      </Group>
      <Group heading={groupHeading} title="Phone">
        <Choice label="Send to phone" value={draft.phone.mode} options={PHONE_MODE}
          disabled={controlsDisabled} onChange={value => edit("phone", "mode", value)} />
        <Choice label="Count me as away after" value={draft.phone.awayAfterSeconds} options={AWAY_AFTER}
          disabled={controlsDisabled} onChange={value => edit("phone", "awayAfterSeconds", value)} />
        <Choice label="Send replies if still unread after" value={draft.phone.replyDelaySeconds} options={PHONE_DELAY}
          disabled={controlsDisabled} onChange={value => edit("phone", "replyDelaySeconds", value)} />
      </Group>
      <Group heading={groupHeading} title="Content">
        <Check label="Show previews" hint="Include chat titles and text in notifications" checked={draft.content.showPreview}
          disabled={controlsDisabled} onChange={value => edit("content", "showPreview", value)} />
        <Check label="Sound" checked={draft.content.sound} disabled={controlsDisabled} onChange={value => edit("content", "sound", value)} />
      </Group>
      {conflict ? <div className="space-y-2">
        <p role="alert" className={HELP_TEXT}>Settings changed elsewhere. Your edits are still here.</p>
        <div className="flex flex-wrap gap-2">
          {latest ? <><Button className={ACTION} variant="secondary" onClick={() => resolveConflict(true)}>Keep my changes</Button>
            <Button className={ACTION} variant="ghost" onClick={() => resolveConflict(false)}>Use latest</Button></>
            : <Button className={ACTION} variant="secondary" disabled={saving} onClick={() => {
              if (lifetime.current) void loadConflict(lifetime.current.signal);
            }}>Reload latest settings</Button>}
        </div>
      </div> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button className={ACTION} disabled={!dirty || controlsDisabled} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
        {preferencesMessage ? <p role={preferencesMessage.error ? "alert" : "status"} className={HELP_TEXT}>{preferencesMessage.text}</p> : null}
      </div>
    </> : null}
    <Group heading={groupHeading} title="Your devices">
      {devices === undefined ? <p role="status" className={`${HELP_TEXT} py-2`}>Loading devices…</p> : null}
      {devices === null ? <div className="space-y-2 py-2"><p role="alert" className={HELP_TEXT}>Device settings are unavailable.</p>
        <Button className={ACTION} variant="secondary" onClick={() => {
          if (lifetime.current) void refreshDevices(lifetime.current.signal);
        }}>Reload devices</Button></div> : null}
      {devices?.length === 0 ? <p className={`${HELP_TEXT} py-2`}>No devices registered for this computer.</p> : null}
      {devices?.map(device => <div key={device.deviceId} className="pb-2.5">
        <Check label={device.label} hint={PERMISSION_LABELS[device.permission]} ariaLabel={`Enable alerts on ${device.label}`}
          checked={device.enabled} disabled={pendingDevice !== null} onChange={enabled => void actOnDevice(device.deviceId, enabled)} />
        {device.surface !== "mobile" ? <Button className={`${ACTION} whitespace-normal text-left`} size="sm" variant="secondary" disabled={!device.enabled || pendingDevice !== null}
          onClick={() => void actOnDevice(device.deviceId)}>Send a test notification</Button> : null}
      </div>)}
      {deviceMessage ? <p role={deviceMessage.error ? "alert" : "status"} className={`${HELP_TEXT} py-2`}>{deviceMessage.text}</p> : null}
    </Group>
  </div>;
}
