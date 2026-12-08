import { Plus } from "lucide-react";
import { Button } from "../Button.js";
import { Menu } from "../studio/shell/Menu.js";
import type { ProviderWorkflowClient, ProviderWorkflowUICapability } from "./types.js";

export function StudioAddAccount({ capabilities, client, disabled, open }: {
  capabilities: ProviderWorkflowUICapability[];
  client?: ProviderWorkflowClient;
  disabled: boolean;
  open: (capability: ProviderWorkflowUICapability) => void;
}) {
  const choices = capabilities.filter(item => item.installState === "installed" && item.connectionOptions?.some(option =>
    option.availability === "available" && (option.authKind === "api_key" ? client?.submitConnectionKey : client?.startConnection)));
  const single = choices.length === 1 ? choices[0] : undefined;
  const trigger = <Button tone="studio" variant="secondary" size="sm" disabled={disabled || choices.length === 0}
    title={!choices.length ? "No supported account connection on this computer" : undefined}
    onClick={single ? () => open(single) : undefined}><Plus size={12} aria-hidden />Add account</Button>;
  if (choices.length < 2) return trigger;
  return <Menu trigger={trigger} label="Choose a harness" align="end" sections={[{
    id: "harnesses", label: "Choose a harness", items: choices.map(item => ({
      id: item.harnessInstanceId, label: item.displayName, onSelect: () => open(item),
    })),
  }]} />;
}
