import { defineCommand } from "citty";
import type { Computer } from "@matrix-os/client";
import { formatCliSuccess } from "../output.js";
import { cliApiConnection } from "../api-client.js";
import { applyCliComputerNames, listCliComputers, nameCliComputer, readCliComputerNames } from "../computer-names.js";
import { reportApiFailure } from "./api.js";

const profileArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
  platform: { type: "string", required: false },
  json: { type: "boolean", required: false, default: false },
} as const;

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
          const { client, scopes } = await cliApiConnection(args);
          let items: Computer[];
          try {
            const [inventory, names] = await Promise.all([
              listCliComputers(client),
              scopes() === null ? readCliComputerNames(client) : null,
            ]);
            items = applyCliComputerNames(inventory, names);
          } finally {
            client.dispose();
          }
          if (json) {
            console.log(formatCliSuccess({ items }));
            return;
          }
          if (items.length === 0) {
            console.log("No computers are visible to this login. Run `mos login` to see your account’s setup options.");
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
          const { client, scopes } = await cliApiConnection(args);
          try {
            const slot = String(args.computer);
            const computer = scopes() === null
              ? await nameCliComputer(client, slot)
              : await client.computers.get(slot);
            console.log(json ? formatCliSuccess(computer) : row(computer));
          } finally {
            client.dispose();
          }
        } catch (error: unknown) {
          reportApiFailure(error, json);
        }
      },
    }),
  },
});
