"use client";

import React, { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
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

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-2" aria-label={title}>
    <h3 className="text-sm font-semibold text-foreground">{title}</h3>
    <div className="divide-y divide-border rounded-lg border border-border px-3">{children}</div>
  </section>;
}

function Check({ label, hint, ariaLabel, checked, onChange, disabled }: {
  label: string; hint?: string; ariaLabel?: string; checked: boolean; onChange(value: boolean): void; disabled?: boolean;
}) {
  return <label className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm text-foreground">
    <span>
      <span className="block">{label}</span>
      {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
    </span>
    <input className="size-4 shrink-0 accent-primary" type="checkbox" aria-label={ariaLabel}
      checked={checked} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)} />
  </label>;
}

function Choice<T extends string | number>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange(value: T): void; disabled?: boolean;
}) {
  return <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 text-sm">
    <span>{label}</span>
    <Select disabled={disabled} value={String(value)} onValueChange={(selected) => {
      const match = options.find(([option]) => String(option) === selected);
      if (match) onChange(match[0]);
    }}>
      <SelectTrigger aria-label={label} size="sm"><SelectValue /></SelectTrigger>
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

export function NotificationSettingsPanel({ client }: { client: NotificationSettingsClient }) {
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
  return <div className="grid gap-5">
    {base === undefined ? <p role="status" className="text-sm text-muted-foreground">Loading notification settings…</p> : null}
    {base === null ? <div className="space-y-2"><p role="alert">Notification settings are unavailable.</p>
      <Button variant="secondary" onClick={() => {
        if (lifetime.current) void refreshPreferences(lifetime.current.signal);
      }}>Reload notification settings</Button></div> : null}
    {draft ? <>
      <Group title="Notify me when">
        {EVENT_LABELS.map(([key, label]) => <Check key={key} label={label} checked={draft.events[key]} disabled={controlsDisabled}
          onChange={value => edit("events", key, value)} />)}
        <Choice label="Minimum reply duration" value={draft.events.minReplySeconds} options={REPLY_DURATION}
          disabled={controlsDisabled} onChange={value => edit("events", "minReplySeconds", value)} />
      </Group>
      <Group title="Phone">
        <Choice label="Send to phone" value={draft.phone.mode} options={PHONE_MODE}
          disabled={controlsDisabled} onChange={value => edit("phone", "mode", value)} />
        <Choice label="Count me as away after" value={draft.phone.awayAfterSeconds} options={AWAY_AFTER}
          disabled={controlsDisabled} onChange={value => edit("phone", "awayAfterSeconds", value)} />
        <Choice label="Send replies if still unread after" value={draft.phone.replyDelaySeconds} options={PHONE_DELAY}
          disabled={controlsDisabled} onChange={value => edit("phone", "replyDelaySeconds", value)} />
      </Group>
      <Group title="Content">
        <Check label="Show previews" hint="Include chat titles and text in notifications" checked={draft.content.showPreview}
          disabled={controlsDisabled} onChange={value => edit("content", "showPreview", value)} />
        <Check label="Sound" checked={draft.content.sound} disabled={controlsDisabled} onChange={value => edit("content", "sound", value)} />
      </Group>
      {conflict ? <div className="space-y-2">
        <p role="alert" className="text-sm">Settings changed elsewhere. Your edits are still here.</p>
        <div className="flex flex-wrap gap-2">
          {latest ? <><Button variant="secondary" onClick={() => resolveConflict(true)}>Keep my changes</Button>
            <Button variant="ghost" onClick={() => resolveConflict(false)}>Use latest</Button></>
            : <Button variant="secondary" disabled={saving} onClick={() => {
              if (lifetime.current) void loadConflict(lifetime.current.signal);
            }}>Reload latest settings</Button>}
        </div>
      </div> : null}
      {preferencesMessage ? <p role={preferencesMessage.error ? "alert" : "status"} className="text-sm">{preferencesMessage.text}</p> : null}
      <div><Button disabled={!dirty || controlsDisabled} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button></div>
    </> : null}
    <Group title="Your devices">
      {devices === undefined ? <p role="status" className="py-2 text-sm text-muted-foreground">Loading devices…</p> : null}
      {devices === null ? <div className="space-y-2 py-2"><p role="alert">Device settings are unavailable.</p>
        <Button variant="secondary" onClick={() => {
          if (lifetime.current) void refreshDevices(lifetime.current.signal);
        }}>Reload devices</Button></div> : null}
      {devices?.length === 0 ? <p className="py-2 text-sm text-muted-foreground">No devices registered for this computer.</p> : null}
      {devices?.map(device => <div key={device.deviceId} className="pb-2">
        <Check label={device.label} hint={PERMISSION_LABELS[device.permission]} ariaLabel={`Enable alerts on ${device.label}`}
          checked={device.enabled} disabled={pendingDevice !== null} onChange={enabled => void actOnDevice(device.deviceId, enabled)} />
        {device.surface !== "mobile" ? <Button size="sm" variant="secondary" disabled={!device.enabled || pendingDevice !== null}
          onClick={() => void actOnDevice(device.deviceId)}>Send a test notification</Button> : null}
      </div>)}
      {deviceMessage ? <p role={deviceMessage.error ? "alert" : "status"} className="py-2 text-sm">{deviceMessage.text}</p> : null}
    </Group>
  </div>;
}
