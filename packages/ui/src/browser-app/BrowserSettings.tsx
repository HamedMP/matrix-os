"use client";

import type { ComponentType, ReactNode } from "react";
import { Cloud, Laptop, Server } from "lucide-react";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow";
import type { SettingsPage } from "../settings/registry";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select";
import { Switch } from "../Switch";
import { formatFileSize } from "../files/file-presentation";

/** One computer's browser profile (cookies and sign-ins stay on that computer). */
export interface BrowserProfileSummary {
  computerId: string;
  computerName: string;
  kind: "cloud" | "this_mac" | "ssh";
  profile: string;
  signIns: number;
  /** Profile size on disk; omitted when unknown. */
  bytes?: number;
}

export interface BrowserPreferences {
  defaultRoute: "project" | "this_mac" | "ask";
  onRouteLost: "ask" | "this_mac";
  allowStreamed: boolean;
  agentsCanDrive: boolean;
  saveDownloadsTo: "routing" | "this_mac";
}

/** What a host supplies to Settings · Browser (Figma 20.7). */
export interface BrowserSettingsSource {
  profiles: readonly BrowserProfileSummary[];
  preferences: BrowserPreferences;
  /** Opens a computer's profile; without one, rows show no Manage button. */
  onManageProfile?(computerId: string): void;
  onChange(change: Partial<BrowserPreferences>): void;
}

/** One card per Settings › Browser tab (84.16); without a section, all three (Figma 20.7). */
export type BrowserSettingsSection = "profiles" | "routing" | "downloads";

const DEFAULT_ROUTE: Record<BrowserPreferences["defaultRoute"], string> = { project: "Project computer", this_mac: "This computer", ask: "Ask each time" };
const ROUTE_LOST: Record<BrowserPreferences["onRouteLost"], string> = { ask: "Stop and ask", this_mac: "Offer This computer" };
const SAVE_TO: Record<BrowserPreferences["saveDownloadsTo"], string> = { routing: "The routing computer", this_mac: "This computer" };

function Region({ label, children }: { label: string; children: ReactNode }) {
  return <div role="region" aria-label={label}>{children}</div>;
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Record<T, string>; onChange: (value: T) => void }) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)}>
      <SelectTrigger aria-label={label} className="h-8 min-w-[150px] text-[13px]"><SelectValue /></SelectTrigger>
      <SelectContent>
        {(Object.keys(options) as T[]).map((key) => <SelectItem key={key} value={key}>{options[key]}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function KindIcon({ kind }: { kind: BrowserProfileSummary["kind"] }) {
  if (kind === "this_mac") return <Laptop size={16} aria-hidden="true" />;
  if (kind === "ssh") return <Server size={16} aria-hidden="true" />;
  return <Cloud size={16} aria-hidden="true" />;
}

/** Settings · Browser (Figma 20.7 `3114:64281`): profiles per computer, routing and downloads. */
export function BrowserSettings({ source, section }: { source: BrowserSettingsSource; section?: BrowserSettingsSection }) {
  const { preferences, onChange } = source;
  const show = (name: BrowserSettingsSection) => section === undefined || section === name;
  return (
    <div className="mx-browser-settings">
      {show("profiles") ? <Region label="Profiles per computer">
        <SettingsCard title="Profiles per computer" description="Cookies stay on each computer · profiles isolated.">
          <ul>
            {source.profiles.map((entry) => (
              <li key={entry.computerId} aria-label={entry.computerName} className="mx-settings-row">
                <span className="opacity-70"><KindIcon kind={entry.kind} /></span>
                {/* Takes the free space so the name sits by its icon, not mid-row (QA 84.16). */}
                <div className="mx-settings-row__text flex-1">
                  <span className="mx-settings-row__label">{entry.computerName}</span>
                  <span className="mx-settings-row__description">Profile “{entry.profile}”</span>
                </div>
                <div className="mx-settings-row__control flex items-center gap-2.5">
                  <span className="text-[12px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>
                    {entry.signIns === 1 ? "1 sign-in" : `${entry.signIns} sign-ins`}{entry.bytes !== undefined ? ` · ${formatFileSize(entry.bytes, "file")}` : ""}
                  </span>
                  {source.onManageProfile ? (
                    <button type="button" aria-label={`Manage ${entry.computerName} profile`} onClick={() => source.onManageProfile?.(entry.computerId)}
                      className="inline-flex h-7 items-center rounded-lg border px-2.5 text-[12px] font-medium"
                      style={{ borderColor: "var(--border-strong, rgba(0,0,0,.16))" }}>
                      Manage
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </SettingsCard>
      </Region> : null}
      {show("routing") ? <Region label="Routing">
        <SettingsCard title="Routing">
          <SettingsRow label="Default route for new tabs" description="Tabs opened from a project use that project's computer."
            control={<Choice label="Default route for new tabs" value={preferences.defaultRoute} options={DEFAULT_ROUTE} onChange={(defaultRoute) => onChange({ defaultRoute })} />} />
          <SettingsRow label="When a route is lost" description="Matrix never switches networks silently."
            control={<Choice label="When a route is lost" value={preferences.onRouteLost} options={ROUTE_LOST} onChange={(onRouteLost) => onChange({ onRouteLost })} />} />
          <SettingsRow label="Allow streamed tabs" description="For tabs that must live on the computer."
            control={<Switch aria-label="Allow streamed tabs" checked={preferences.allowStreamed} onCheckedChange={(allowStreamed) => onChange({ allowStreamed })} />} />
          <SettingsRow label="Agents can open and drive tabs" description="You can always watch and take control."
            control={<Switch aria-label="Agents can open and drive tabs" checked={preferences.agentsCanDrive} onCheckedChange={(agentsCanDrive) => onChange({ agentsCanDrive })} />} />
        </SettingsCard>
      </Region> : null}
      {show("downloads") ? <Region label="Downloads">
        <SettingsCard title="Downloads">
          <SettingsRow label="Save downloads to"
            control={<Choice label="Save downloads to" value={preferences.saveDownloadsTo} options={SAVE_TO} onChange={(saveDownloadsTo) => onChange({ saveDownloadsTo })} />} />
        </SettingsCard>
      </Region> : null}
    </div>
  );
}

/** The Browser page every renderer registers (Workspace group, after Quick commands); only `load` differs. */
export function browserSettingsPage({ icon, load }: { icon: ComponentType<{ className?: string }>; load: SettingsPage["load"] }): SettingsPage {
  return {
    id: "browser", group: "workspace", order: 5, label: "Browser", icon, load,
    flag: "studio_v2_ws9", keywords: ["profiles", "cookies", "routing", "downloads", "agents", "tabs"],
  };
}
