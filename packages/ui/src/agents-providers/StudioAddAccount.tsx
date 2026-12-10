import type { StudioAccountTarget } from "./studio-account-target.js";
import { Plus } from "lucide-react";
import { useEffect, useRef, type Ref } from "react";
import type { ProviderAccount, ProviderHarnessInstance } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Menu } from "../studio/shell/Menu.js";
import type { ProviderWorkflowClient, ProviderWorkflowUICapability } from "./types.js";

export function StudioAddAccount({ capabilities, client, personal, harnesses, accounts, legacyLogin, disabled, open, onAccounts, onFocusAccount, triggerRef, inAccounts = false }: {
  capabilities: ProviderWorkflowUICapability[];
  client?: ProviderWorkflowClient;
  personal: readonly (StudioAccountTarget | null)[];
  harnesses: readonly ProviderHarnessInstance[];
  accounts: readonly ProviderAccount[];
  legacyLogin: boolean;
  disabled: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
  onAccounts?: () => void;
  onFocusAccount?: (target: HTMLElement) => void;
  open: (id: string, kind: ProviderHarnessInstance["harness"]) => void;
  /** Rendered on the Accounts page itself: no "Manage accounts and fallback" item. */
  inAccounts?: boolean;
}) {
  const frame = useRef<number | null>(null);
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); }, [client]);
  const choices = personal.flatMap((target) => {
    if (!target) return [];
    const {label, element: action} = target;
    return [{ id: label, label, onSelect: () => {
      if (!action.isConnected || action.matches(":disabled")) return;
      if (onFocusAccount) { onFocusAccount(action); return; }
      const disclosure = action.closest("details");
      if (disclosure) disclosure.open = true;
      action.focus();
    } }];
  });
  for (const item of capabilities) {
    if (!client || item.installState !== "installed") continue;
    const available = item.connectionOptions
      ? item.connectionOptions.some(option => option.availability === "available" &&
        (option.authKind === "api_key" ? client.submitConnectionKey : client.startConnection))
      : item.loginMethods.some(method => method !== "browser" || (item.harness === "claude" && client.submitCode))
        || (item.apiKeyProviders.length > 0 && !!client.submitKey);
    if (!available) continue;
    const harness = harnesses.find(row => row.id === item.harnessInstanceId);
    const manage = harness?.authState === "authenticated" && harness.selectedAccountId;
    choices.push({ id: item.harnessInstanceId, label: manage ? `Manage ${item.displayName} connection` : `Connect ${item.displayName}`,
      onSelect: () => open(item.harnessInstanceId, item.harness) });
  }
  for (const harness of harnesses) {
    if (!legacyLogin || harness.harness !== "claude" || harness.installState !== "installed"
      || !harness.loginMethods.length || capabilities.some(item => item.harnessInstanceId === harness.id)) continue;
    const saved = accounts.filter(account => harness.accountIds.includes(account.id));
    if (saved.length && saved.every(account => account.authState === "authenticated")) continue;
    choices.push({id: harness.id, label: `Connect ${harness.displayName}`, onSelect: () => open(harness.id, harness.harness)});
  }
  if (onAccounts && !inAccounts) choices.push({ id: "studio-account-pool", label: "Manage accounts and fallback", onSelect: () => onAccounts() });
  const single = choices.length === 1 ? choices[0] : undefined;
  const trigger = <Button ref={triggerRef} tone="studio" variant="outline" size="sm" disabled={disabled || choices.length === 0}
    title={!choices.length ? "No supported account connection on this computer" : undefined}
    onClick={single?.onSelect}><Plus size={12} aria-hidden />{single?.id !== "studio-account-pool" && single?.label.startsWith("Manage ") ? single.label : "Add account"}</Button>;
  if (choices.length < 2) return trigger;
  const menuItems = choices.map(choice => {
    const peers = choices.filter(item => item.label === choice.label);
    const model = harnesses.find(item => item.id === choice.id)?.route.modelId;
    const matching = peers.filter(peer => harnesses.find(item => item.id === peer.id)?.route.modelId === model);
    const label = peers.length === 1 ? choice.label
      : [choice.label, model, matching.length > 1 ? String(matching.indexOf(choice) + 1) : null].filter(Boolean).join(" · ");
    return {...choice, label, onSelect: () => {
      // Move focus after the menu has returned it to its trigger.
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(choice.onSelect);
    }};
  });
  return <Menu trigger={trigger} label="Choose a connection" align="end" sections={[{
    id: "connections", items: menuItems,
  }]} />;
}
