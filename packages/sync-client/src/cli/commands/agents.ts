import { AGENTS_MANUAL } from "../agents-manual.js";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { defineCommand, type ArgsDef, type CommandDef } from "citty";
import { z } from "zod/v4";
import { MatrixClientError, type GatewayCallName, type MatrixClient } from "@matrix-os/client";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { PUBLIC_API_BINDINGS, type PublicApiBinding } from "@matrix-os/contracts/public-api";
import { cliApiClient } from "../api-client.js";
import { formatCliSuccess } from "../output.js";
import { reportApiFailure } from "./api.js";

type Field = { type?: string; description?: string };
type Options = NonNullable<ParseArgsConfig["options"]>;
const dash = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const invalid = () => new MatrixClientError("invalid_request");

const transport: Options = {
  profile: { type: "string" }, gateway: { type: "string" }, platform: { type: "string" },
  dev: { type: "boolean" }, computer: { type: "string" }, on: { type: "string" },
  json: { type: "boolean" }, input: { type: "string" },
};

function convert(value: unknown, field: Field) {
  if (typeof value !== "string") return value;
  if (field.type === "number" || field.type === "integer") return Number(value);
  if (field.type === "object" || field.type === "array") return JSON.parse(value);
  return value;
}

async function readReport(path: string) {
  const maxBytes = 16_384;
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw invalid();
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) throw invalid();
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset));
  } finally { await file.close(); }
}

function commandFor(name: GatewayCallName, binding: PublicApiBinding): CommandDef {
  const operation = APP_OS_OPERATIONS[name];
  const schema = z.toJSONSchema(operation.input, { io: "input", unrepresentable: "any" });
  const fields = (schema.properties ?? {}) as Record<string, Field>;
  const positional = binding.cli?.positional ?? [];
  const options = { ...transport };
  for (const [field, info] of Object.entries(fields)) {
    options[dash(field)] = { type: info.type === "boolean" ? "boolean" : "string" };
  }
  if (name === "agents.spawn") options.brief = { type: "string" };
  if (name === "agents.events") options.follow = { type: "boolean" };
  if (fields.labels) options.label = { type: "string", multiple: true };
  if (fields.options) options.option = { type: "string", multiple: true };
  if (fields.clientRequestId) options["request-id"] = { type: "string" };

  const args: ArgsDef = Object.fromEntries(Object.entries(options).map(([key, option]) => [key, { type: option.type }]));
  return defineCommand({
    meta: { name: binding.cli!.verb, description: binding.title }, args,
    run: async ({ rawArgs }) => {
      let client: MatrixClient | undefined;
      try {
        const { values, positionals } = parseArgs({ args: rawArgs, options, allowPositionals: true });
        if (positionals.length > positional.length || (values.on && values.computer)) throw invalid();
        const payload: Record<string, unknown> = typeof values.input === "string" ? JSON.parse(values.input) : {};
        if (!payload || Array.isArray(payload) || typeof payload !== "object") throw invalid();
        for (const [index, value] of positionals.entries()) payload[positional[index]!] = value;
        for (const [key, field] of Object.entries(fields)) {
          const value = values[dash(key)];
          if (value !== undefined) payload[key] = convert(value, field);
        }
        if (name === "agents.spawn" && values.brief !== undefined) {
          if (payload.task !== undefined) throw invalid();
          payload.task = values.brief;
        }
        if (name === "agents.report" && typeof values.result === "string") payload.result = await readReport(values.result);
        if (Array.isArray(values.option)) payload.options = values.option;
        if (Array.isArray(values.label)) payload.labels = Object.fromEntries(values.label.map((label) => {
          const split = String(label).indexOf("=");
          if (split < 1) throw invalid();
          return [String(label).slice(0, split), String(label).slice(split + 1)];
        }));
        if (name === "agents.events" && values.follow) payload.timeoutMs = 8000;
        if (fields.clientRequestId) payload.clientRequestId ??= values["request-id"] ?? randomUUID();
        const parsed = operation.input.safeParse(payload);
        if (!parsed.success) throw invalid();
        client = await cliApiClient({ ...values, computer: values.on ?? values.computer }, { gateway: true });
        if (name === "agents.events" && values.follow) {
          let after = payload.after as number | undefined;
          for (;;) {
            const page = await client.call("agents.events", { after, timeoutMs: 8000 });
            for (const entry of page.events) console.log(JSON.stringify(entry));
            if (page.reason !== "events" && page.reason !== "timeout") {
              console.log(JSON.stringify({ reason: page.reason, cursor: page.cursor }));
              return;
            }
            after = page.cursor;
          }
        }
        const result = await client.call(name, parsed.data);
        console.log(values.json ? formatCliSuccess(result as Record<string, unknown>) : JSON.stringify(result, null, 2));
      } catch (error: unknown) {
        const usage = error instanceof SyntaxError || (error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"));
        reportApiFailure(usage ? invalid() : error, rawArgs.includes("--json"));
      } finally {
        client?.dispose();
      }
    },
  });
}

const verbs: Record<string, CommandDef> = {};
for (const [name, binding] of Object.entries(PUBLIC_API_BINDINGS) as [GatewayCallName, PublicApiBinding][]) {
  if (binding.cli?.group !== "agents" || APP_OS_OPERATIONS[name].kind !== "call") continue;
  const command = commandFor(name, binding);
  for (const verb of [binding.cli.verb, ...(binding.cli.aliases ?? [])]) verbs[verb] = command;
}

export const agentsCommand = defineCommand({
  meta: { name: "agents", description: "Coordinate agents on a Matrix computer" },
  args: { skill: { type: "boolean", description: "Print the orchestration manual" } },
  subCommands: verbs,
  run: ({ args, rawArgs }) => {
    if (args.skill || !rawArgs.length) console.log(AGENTS_MANUAL);
  },
});
