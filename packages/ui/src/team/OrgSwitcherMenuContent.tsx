import type { CSSProperties, ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { OrganizationManagementSummary } from "@matrix-os/contracts";
import { Check, ChevronDown, Plus, Settings, UserRound } from "lucide-react";
import { deriveOrgSwitcher, PERSONAL_VALUE, type FdeCustomerSummary } from "./org-switcher-model.js";

/**
 * The one org switcher (spec 2789 R-04, frame 23.1) for Web Desktop, Web Canvas and Electron
 * Desktop. Renders the trigger and menu inside the host's `DropdownMenu.Root`; hosts own
 * selection (Clerk on Web, the connection store on Electron) and only pass the visual tone.
 */
export type OrgSwitcherTone = "web" | "electron";

const ITEM = "flex min-h-9 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px] outline-none transition-colors data-[highlighted]:bg-[var(--org-switcher-hover)]";

const TONES: Record<OrgSwitcherTone, { vars: CSSProperties; trigger: string; content: string }> = {
  web: {
    vars: { ["--org-switcher-hover" as string]: "color-mix(in srgb, currentColor 6%, transparent)" },
    trigger: "flex h-7 max-w-[210px] items-center gap-2 rounded-lg border border-border/70 bg-card px-2 text-xs font-semibold shadow-sm outline-none transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring",
    content: "w-[286px] rounded-2xl border border-border/60 bg-popover p-2 text-popover-foreground shadow-[0_24px_70px_rgba(50,53,46,0.28)]",
  },
  electron: {
    vars: { ["--org-switcher-hover" as string]: "var(--bg-hover)", background: "var(--bg-overlay)", borderColor: "var(--border-default)", boxShadow: "var(--shadow-2)", color: "var(--text-primary)" },
    trigger: "no-drag flex h-8 max-w-[220px] items-center gap-2 rounded-md border border-transparent bg-[var(--bg-hover)] px-2 text-xs font-semibold outline-none transition-colors hover:brightness-[0.98] focus-visible:ring-2 focus-visible:ring-[var(--accent)]",
    content: "w-[280px] rounded-xl border p-1.5 outline-none",
  },
};

function PersonalMark({ size }: { size: number }) {
  return <span aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-md bg-[var(--org-switcher-hover)] opacity-80" style={{ width: size, height: size }}><UserRound size={Math.round(size * 0.6)} /></span>;
}

export interface OrgSwitcherMenuContentProps {
  organizations: readonly OrganizationManagementSummary[];
  organizationId: string | null;
  customers?: readonly FdeCustomerSummary[];
  tone: OrgSwitcherTone;
  zIndex: number;
  align?: "start" | "end";
  renderMark(name: string, size: number): ReactNode;
  onSelect(organizationId: string | null): void;
  onOpenSettings?: (organizationId: string) => void;
  onOpenInvite(organization: OrganizationManagementSummary): void;
  /** False on the Organization page itself, where a link back to the page would be a no-op. */
  showSettingsAction?: boolean;
}

export function OrgSwitcherMenuContent(props: OrgSwitcherMenuContentProps) {
  const view = deriveOrgSwitcher({ organizations: props.organizations, activeOrganizationId: props.organizationId, ...(props.customers ? { customers: props.customers } : {}) });
  const tone = TONES[props.tone];
  const openSettings = props.showSettingsAction === false ? undefined : props.onOpenSettings;
  const active = view.active;
  return (
    <>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={`Switch organization, current organization ${view.activeLabel}`} className={tone.trigger}>
          {active ? props.renderMark(active.name, 20) : <PersonalMark size={20} />}
          <span className="min-w-0 truncate">{view.activeLabel}</span>
          <ChevronDown aria-hidden="true" size={13} className="opacity-60" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align={props.align ?? "start"} sideOffset={7} className={tone.content} style={{ ...tone.vars, zIndex: props.zIndex }}>
          <div className="flex items-center gap-3 px-2 py-2">
            {active ? props.renderMark(active.name, 36) : <PersonalMark size={36} />}
            <div className="min-w-0">
              <p className="m-0 truncate text-sm font-semibold">{view.activeLabel}</p>
              {active && openSettings && !view.admin
                ? <button type="button" aria-label={`View ${view.memberLabel}`} onClick={() => openSettings(active.organizationId)} className="text-xs opacity-70 hover:underline">{view.memberLabel}</button>
                : <p className="m-0 text-xs opacity-70">{view.memberLabel}</p>}
            </div>
          </div>
          {view.admin && active ? (
            <div className="space-y-2 px-1 pb-2 pt-1">
              <DropdownMenu.Item className={`${ITEM} min-h-7 justify-center border border-[var(--org-switcher-hover)]`} onSelect={() => props.onOpenInvite(active)}>
                <Plus aria-hidden="true" size={15} className="opacity-60" />Invite members
              </DropdownMenu.Item>
              {openSettings ? (
                <DropdownMenu.Item className={`${ITEM} min-h-7 justify-center border border-[var(--org-switcher-hover)]`} onSelect={() => openSettings(active.organizationId)}>
                  <Settings aria-hidden="true" size={15} className="opacity-60" />Organization settings
                </DropdownMenu.Item>
              ) : null}
            </div>
          ) : null}
          <DropdownMenu.RadioGroup value={view.value}>
            {view.groups.map((group) => (
              <DropdownMenu.Group key={group.id}>
                <DropdownMenu.Separator className="my-1 h-px bg-[var(--org-switcher-hover)]" />
                <DropdownMenu.Label className="px-2 pb-1 pt-1.5 text-[11px] opacity-60">{group.label}</DropdownMenu.Label>
                {group.items.map((item) => (
                  <DropdownMenu.RadioItem key={item.value} value={item.value} className={ITEM} onSelect={() => props.onSelect(item.value === PERSONAL_VALUE ? null : item.value)}>
                    {item.kind === "personal" ? <PersonalMark size={22} /> : props.renderMark(item.name, 22)}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{item.name}</span>
                      {item.kind === "personal" ? null : <span className="truncate text-[11px] opacity-60">{item.detail}</span>}
                    </span>
                    <DropdownMenu.ItemIndicator><Check aria-hidden="true" size={14} /></DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </DropdownMenu.Group>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </>
  );
}
