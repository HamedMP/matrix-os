import { Terminal } from "lucide-react";
import { createElement } from "react";
import { defineFeature, type ShellContext } from "@/platform/feature";
import { useComputerFilter } from "@/shell/computer-filter";
import { FeaturePlaceholder } from "@/ui/placeholder";

// SCAFFOLD PLACEHOLDER. Owner: Terminals journey (Herdr UX, spec 2706). Replace the surface;
// keep the ids ("terminal" kind, "terminal.new" command) so other features can open terminals.
const openTerminal = (ctx: ShellContext, computer: string) =>
  ctx.openTab({ kind: "terminal", title: "Terminal", computer, params: {} });

const defaultComputer = (ctx: ShellContext) =>
  useComputerFilter.getState().slot ?? ctx.computers.find((computer) => computer.health === "online")?.slot ?? "primary";

export default defineFeature({
  id: "terminals",
  surfaces: {
    terminal: {
      icon: Terminal,
      component: () => createElement(FeaturePlaceholder, { title: "Terminal", icon: Terminal, frames: "3b.1, 4.1, spec 2706" }),
    },
  },
  commands: [
    { id: "terminal.new", title: "New terminal", keys: "mod+t", group: "Terminals", run: (ctx) => { openTerminal(ctx, defaultComputer(ctx)); } },
  ],
  newTab: [{ id: "terminals.new", label: "Terminal", icon: Terminal, order: 10, hint: "⌘T", run: (ctx, computer) => { openTerminal(ctx, computer); } }],
});
