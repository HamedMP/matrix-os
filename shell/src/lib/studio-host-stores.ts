// Interim host adapter (D14 option B): Web Studio views read the shell's renderer stores through this module, outside
// the D14 view-import ratchet (scripts/review/check-view-imports.mjs), until WS-1/WS-2 give them client equivalents.
// Re-exports keep each store a single instance, so components still subscribe to it reactively.
export { useWebStudioShell } from "@/stores/studio/studio-shell";
export { useWebFirstRun } from "@/stores/studio/web-first-run";
export { useTerminalAgentEvents } from "@/stores/terminal-agent-events";
export { allWebPaneSplits, useWebPaneSnapshots } from "@/stores/studio/web-pane-snapshots";
export { useCommandStore } from "@/stores/commands";
