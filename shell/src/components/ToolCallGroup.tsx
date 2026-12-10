"use client";

import { ConversationSubagentActivity } from "@matrix-os/ui";
import type { ChatMessage } from "@/lib/chat";
import { WorkSteps, formatStepDuration, workStepVerb, type WorkStep } from "@matrix-os/ui/studio";

function toolContext(msg: ChatMessage): string | undefined {
  if (msg.toolDisplay?.preview) return msg.toolDisplay.preview;
  const input = msg.toolInput;
  if (!input) return undefined;
  const tool = msg.tool;
  if (tool === "Read" || tool === "Edit" || tool === "Write") {
    return typeof input.file_path === "string" ? input.file_path : undefined;
  }
  if (tool === "Bash") {
    return typeof input.command === "string"
      ? input.command.length > 60 ? input.command.slice(0, 57) + "..." : input.command
      : undefined;
  }
  if (tool === "Grep") {
    return typeof input.pattern === "string" ? `/${input.pattern}/` : undefined;
  }
  if (tool === "Glob") {
    return typeof input.pattern === "string" ? input.pattern : undefined;
  }
  return undefined;
}

interface ToolCallGroupProps {
  tools: ChatMessage[];
}

export function ToolCallGroup({ tools }: ToolCallGroupProps) {
  const imageGeneration = tools.find((tool) => (
    tool.toolDisplay?.kind === "image_generation" && tool.toolDisplay.state === "running"
  ));
  if (imageGeneration) {
    return <div className="flex w-fit flex-col gap-2">
      <div
        role="status"
        aria-label={imageGeneration.toolDisplay?.label ?? "Generating image"}
        data-state="running"
        className="image-generation-glare size-24 overflow-hidden rounded-xl border motion-reduce:animate-none"
      />
      <span className="text-sm font-medium text-muted-foreground">{imageGeneration.toolDisplay?.label ?? "Generating image"}…</span>
    </div>;
  }
  if (!tools.some((tool) => tool.toolDisplay?.subagent)) return <OrdinaryToolCallGroup tools={tools} />;
  const sections: ChatMessage[][] = [];
  for (const tool of tools) {
    const previous = sections.at(-1);
    if (tool.toolDisplay?.subagent || !previous || previous[0]?.toolDisplay?.subagent) sections.push([tool]);
    else previous.push(tool);
  }
  return <div className="flex min-w-0 flex-col gap-1.5">
    {sections.map((section) => section[0].toolDisplay?.subagent
      ? <ConversationSubagentActivity key={section[0].id} agent={section[0].toolDisplay.subagent} />
      : <OrdinaryToolCallGroup key={section[0].id} tools={section} />)}
  </div>;
}

function toolStep(tool: ChatMessage): WorkStep {
  const display = tool.toolDisplay;
  const { verb, icon } = workStepVerb(display?.label ?? tool.tool ?? "Tool", display?.kind);
  const state = display?.state ?? (tool.content.startsWith("Using ") ? "running" : "completed");
  const duration = formatStepDuration(display?.startedAt, display?.endedAt);
  return { id: tool.id, verb, icon, state, detail: toolContext(tool), output: display?.detail, ...(duration ? { meta: duration } : {}) };
}

/** Figma 3b.3 / 4.2: "Working for 48s · 4 steps" with one 26 px row per tool call. */
function OrdinaryToolCallGroup({ tools }: ToolCallGroupProps) {
  if (tools.length === 0) return null;
  const steps = tools.map(toolStep);
  const running = steps.some((step) => step.state === "running") || tools.some((tool) => tool.metadata?.runActive === true);
  const completedAt = tools.map((tool) => tool.metadata?.runCompletedAt).find((value): value is number => typeof value === "number");
  return <WorkSteps steps={steps} running={running} startedAt={tools[0]!.timestamp || undefined} endedAt={completedAt} />;
}
