import { defineCommand } from "citty";
import { createMatrixClient, type Computer } from "@matrix-os/client";
import { formatCliSuccess } from "../output.js";
import { resolveCliProfile } from "../profiles.js";
import { requireCliAuthToken } from "../auth-state.js";
import { reportApiFailure } from "./api.js";

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
  platform: { type: "string", required: false },
  json: { type: "boolean", required: false, default: false },
} as const;

async function platformClient(args: Record<string, unknown>) {
  const profile = await resolveCliProfile(args);
  const token = await requireCliAuthToken(profile);
  return createMatrixClient({ platformUrl: profile.platformUrl, auth: { kind: "bearer", token } });
}

const row = (computer: Computer) =>
  `${computer.runtimeSlot.padEnd(14)} ${computer.kind.padEnd(9)} ${computer.availability.padEnd(12)} ${computer.label}`;

export const computersCommand = defineCommand({
  meta: { name: "computers", description: "List and inspect your Matrix computers (cloud, owned and preview)" },
  subCommands: {
    ls: defineCommand({
      meta: { name: "ls", description: "List your computers" },
      args: profileArgs,
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const client = await platformClient(args);
          const items: Computer[] = [];
          let after: string | undefined;
          // The platform caps an owner's list; eight pages of 50 is far above it.
          for (let page = 0; page < 8; page++) {
            const result = await client.computers.list(after ? { after } : {});
            items.push(...result.items);
            if (!result.nextCursor) break;
            after = result.nextCursor;
          }
          if (json) {
            console.log(formatCliSuccess({ items }));
            return;
          }
          if (items.length === 0) {
            console.log("No computers yet. Run `matrix login` to create one, or connect this machine from Settings.");
            return;
          }
          console.log(`${"SLOT".padEnd(14)} ${"KIND".padEnd(9)} ${"STATUS".padEnd(12)} NAME`);
          for (const computer of items) console.log(row(computer));
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
    show: defineCommand({
      meta: { name: "show", description: "Show one computer" },
      args: { ...profileArgs, computer: { type: "positional", required: true, description: "Runtime slot, for example primary" } },
      run: async ({ args }) => {
        const json = args.json === true;
        try {
          const computer = await (await platformClient(args)).computers.get(String(args.computer));
          console.log(json ? formatCliSuccess(computer) : row(computer));
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
  },
});
