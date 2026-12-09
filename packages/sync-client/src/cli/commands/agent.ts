import { defineCommand } from "citty";
import { formatCliSuccess } from "../output.js";
import { scanAgentAuth, type AgentAuthAction } from "../agent-auth-scan.js";

const guidance: Record<AgentAuthAction, string> = {
  "adopt-local": "Adopt the existing login on this computer.",
  "device-sign-in": "For a new computer, run codex login --device-auth there.",
  "share-setup-token": "To share a Claude token with your other computers, create a separate token with claude setup-token.",
};

export const agentCommand = defineCommand({
  meta: {
    name: "agent",
    description: "Configure Matrix coding agents",
  },
  subCommands: {
    auth: defineCommand({
      meta: { name: "auth", description: "Inspect local AI agent auth state" },
      subCommands: {
        scan: defineCommand({
          meta: { name: "scan", description: "Detect local AI agent credential files" },
          args: {
            json: { type: "boolean", required: false, default: false },
          },
          run: async ({ args }) => {
            const result = await scanAgentAuth();
            if (args.json === true) {
              console.log(formatCliSuccess({ providers: result.providers }));
              return;
            }
            console.log("Local AI agent auth:");
            for (const provider of result.providers) {
              const marker = provider.status === "found" ? "FOUND" : provider.status === "manual" ? "MANUAL" : "MISSING";
              console.log(`${marker} ${provider.provider}: ${provider.localPath}`);
              for (const action of provider.actions) console.log(`  ${guidance[action]}`);
            }
          },
        }),
      },
      run: () => {
        console.log("Usage: matrix agent auth scan");
      },
    }),
  },
  run: () => {
    console.log("Usage: matrix agent auth scan");
  },
});
