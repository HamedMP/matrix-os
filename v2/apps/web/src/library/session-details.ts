import type { WorldSnapshot } from "@mos/client";
import type { AiAccount } from "@mos/contracts";
import { harnessNames } from "@mos/ui/components/harness-icon";

import { computerShortName } from "../labels";
import { kindLabel, type LiveItem } from "./live";

const providers: Record<AiAccount["provider"], string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  openrouter: "OpenRouter",
};

export const sessionDetails = (world: WorldSnapshot, item: LiveItem) => {
  const account = world.accounts.find((candidate) => candidate.id === item.accountId);
  const computer = world.computers.find((candidate) => candidate.id === item.computerId);
  const project = world.projects.find((candidate) => candidate.id === item.projectId);
  const spaces = world.spaces.filter((space) => item.spaceIds.includes(space.id));
  const harness = item.harness ? harnessNames[item.harness] : kindLabel(item);
  const provider = account ? providers[account.provider] : undefined;
  const accountLabel =
    account && provider
      ? account.label.toLowerCase().startsWith(provider.toLowerCase())
        ? account.label
        : `${provider} · ${account.label}`
      : undefined;
  const projectName = project?.name ?? "No project";
  return {
    harness,
    account: accountLabel,
    computer,
    computerTag: computer ? computerShortName(computer) : null,
    project: projectName,
    spaces,
    display:
      item.kind === "agent"
        ? [harness, accountLabel].filter(Boolean).join(" · ")
        : [kindLabel(item), projectName].join(" · "),
  };
};

export const sessionStatus = {
  "needs-you": "Needs you",
  failed: "Failed",
  working: "Working",
  idle: "Idle",
  done: "Done",
} as const;
