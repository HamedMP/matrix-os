import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import execContract from "../../packages/gateway/src/coding-agents/codex-exec-contract.json" with { type: "json" };
import appServerContract from "../../packages/gateway/src/coding-agents/codex-app-server-contract.json" with { type: "json" };
import { codexContractStatus } from "../../packages/gateway/src/coding-agents/codex-contract-version.js";
import { codexProtocolDefinitionDigest, codexProtocolMethodDigest, verifyCodexProviderContracts } from "../../scripts/lib/codex-provider-contract-check.mjs";

import { codex0172ServerDigests } from "../fixtures/codex-0172/server-protocol-digests.js";
import { codex0174ServerDigests } from "../fixtures/codex-0174/server-protocol-digests.js";
import { codex01774ServerDigests } from "../fixtures/codex-01774/server-protocol-digests.js";

type Schema = { definitions: Record<string, any> };
type Delta = Array<{ path: string; operation: "remove" | "restore" }>;
type Variant = { properties: { method: { enum: string[] } } };

const fixture = (name: string) => gunzipSync(readFileSync(new URL(`../fixtures/codex-${name}/app-server-schema-${name}.json.gz`, import.meta.url)));
const delta = (name: string): Delta => JSON.parse(readFileSync(new URL(`../fixtures/codex-${name}/reviewed-delta.json`, import.meta.url), "utf8"));
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const execBytes = readFileSync(new URL("../fixtures/codex-0158/exec-events.rs", import.meta.url));
const bytes = { "0169": fixture("0169"), "0170": fixture("0170"), "0171": fixture("0171"), "0172": fixture("0172"), "0174": fixture("0174"), "0175": fixture("0175"), "01774": fixture("01774"), "01790": fixture("01790") };
const exec1774Bytes = readFileSync(new URL("../fixtures/codex-01774/exec-events.rs", import.meta.url));
const exec1790Bytes = readFileSync(new URL("../fixtures/codex-01790/exec-events.rs", import.meta.url));
const schemas = Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, JSON.parse(value.toString())])) as Record<keyof typeof bytes, Schema>;

// Consumed digests that changed after 0.169.0. 0.169.x and 0.170.0 are retained
// exact records, so their checks reconstruct the historical consumed pins.
const consumed0169 = {
  "mcpServer/elicitation/request": "d164b1519690cfb0b5f353c8e6eb37087f720e7dcd81df4c145bc964f9416d05",
  "item/started": "617275c94854b1871af5371cbfdfdd88d03c66d681983ed82e3efeea1adec800",
  "item/completed": "bd38783bca8b6bd3ecf75796883f3784bffca1d7797c33b3248e43a754e92c0d",
  "turn/completed": "ea32be3552e720e9f07bffae9bb0b4270c0f33a7d86a1df9c701fc77197e3906",
};
const changed0170 = {
  "item/started": "eaf107de5620c148a28100d23dd6945144d80d4ec3acbff39afc5dc6d6938a10",
  "item/completed": "8a036a0125593390eb2fb90f146439dee351c63e3551eb1b195524d56c51e4b5",
  "turn/completed": "78c2fd6a7d434b930cbf4fd7a04422f1c8c83935a92f01f8d7bce642e025caa4",
};
const changed0171 = {
  "mcpServer/elicitation/request": "62f54dddd212962a5658c2ffe6009edcbead3a9c6890fd8f2b313a6b155ef2d8",
  "item/started": "1cf755b3b0248c131b3cce5356815d36693f883465cc466732e37545c7176f6d",
  "item/completed": "eb0ef6d56c7b04e2bc7965790427397d7968475fb05dcc5cbd623028f6ab845e",
  "turn/completed": "b6bd55f1da742df68c275dd2e016f76152bd705b223ef4fc5652446b3be6b3df",
};
const historical = (version: string, digests: Record<string, string>) => ({
  execContract: { ...execContract, latestVerifiedVersion: version },
  appServerContract: { ...appServerContract, latestVerifiedVersion: version,
    requiredServerProtocolSchemaDigests: { ...appServerContract.requiredServerProtocolSchemaDigests, ...codex0172ServerDigests, ...digests } },
});

function normalize(schema: Schema, previous: Schema, reviewed: Delta) {
  const normalized = structuredClone(schema);
  for (const change of reviewed) {
    const parts = change.path.slice(1).split("/");
    const key = parts.pop()!;
    const parent = parts.reduce((value: any, part) => value[part], normalized);
    if (change.operation === "remove") {
      expect(parent).toHaveProperty(key);
      if (Array.isArray(parent)) parent.splice(Number(key), 1);
      else delete parent[key];
    } else {
      parent[key] = structuredClone(parts.reduce((value: any, part) => value[part], previous)[key]);
    }
  }
  return normalized;
}
const methods = (schema: Schema, definition: string) =>
  schema.definitions[definition].oneOf.map((variant: Variant) => variant.properties.method.enum[0]) as string[];
const changedConsumed = (schema: Schema, previous: Schema) => Object.fromEntries(
  [...appServerContract.requiredServerMethods, ...appServerContract.requiredServerNotifications].flatMap(method => {
    const type = appServerContract.requiredServerMethods.includes(method) ? "ServerRequest" : "ServerNotification";
    const digest = codexProtocolMethodDigest(schema, type, method);
    return digest === codexProtocolMethodDigest(previous, type, method) ? [] : [[method, digest]];
  }));

describe("published Codex 0.169.1 through 0.179.0 qualification", () => {
  it("records exact paired versions for the published exec JSONL sources", () => {
    expect(execContract.latestVerifiedVersion).toBe("0.179.0");
    expect(appServerContract.latestVerifiedVersion).toBe("0.179.0");
    for (const version of ["0.169.1", "0.170.0", "0.171.0", "0.172.0", "0.174.0", "0.175.0"] as const) {
      expect(execContract.verifiedVersions[version]).toEqual(execContract.verifiedVersions["0.169.0"]);
    }
    expect(execContract.verifiedVersions["0.177.4"]).toEqual({ schemaSha256: hash(exec1774Bytes) });
    expect(hash(exec1774Bytes)).toBe("36384bc7bbf707d469e953d7c383baaca45edcc1e6fa9900783ce62d00fb9932");
    expect(execContract.verifiedVersions["0.179.0"]).toEqual({ schemaSha256: hash(exec1790Bytes) });
    expect(hash(exec1790Bytes)).toBe("ed2c6e1d7077d5cbc283a83a4646139e5b8f1cad1192958691f2c526eca2a4a7");
    expect(hash(execBytes)).toBe("dafa872d7e86a099e56e28a329dcb9c03db90ed768c3b88cca8c91d46dc1d0e5");
    expect(appServerContract.verifiedVersions["0.169.1"]).toEqual(appServerContract.verifiedVersions["0.169.0"]);
    expect(appServerContract.verifiedVersions["0.170.0"]).toEqual({ schemaSha256: hash(bytes["0170"]) });
    expect(appServerContract.verifiedVersions["0.171.0"]).toEqual({ schemaSha256: hash(bytes["0171"]) });
    expect(appServerContract.verifiedVersions["0.172.0"]).toEqual({ schemaSha256: hash(bytes["0172"]) });
    expect(appServerContract.verifiedVersions["0.174.0"]).toEqual({ schemaSha256: hash(bytes["0174"]) });
    expect(appServerContract.verifiedVersions["0.175.0"]).toEqual({ schemaSha256: hash(bytes["0175"]) });
    expect(appServerContract.verifiedVersions["0.177.4"]).toEqual({ schemaSha256: hash(bytes["01774"]) });
    expect(hash(bytes["01774"])).toBe("941e74d0b491f15df92624acdd2f6583d2ed6008d3061b5d82c9c79aed0358f3");
    expect(appServerContract.verifiedVersions["0.179.0"]).toEqual({ schemaSha256: hash(bytes["01790"]) });
    expect(hash(bytes["01790"])).toBe("895d72fb172077ddbc34df6d64b662844b59ca22e1e7440978e83d53958cbf5b");
    expect(hash(bytes["0175"])).toBe("3f105360d6d139abb2abfce00cd818937f7dee6ecedbfe7a88723b45eeafc8c4");
    expect(hash(bytes["0174"])).toBe("8280dc2b906d1891a84f8b2f697a71562996e467f5147fed86ec7f810115a0ad");
    expect(hash(bytes["0172"])).toBe("b0ba23a68f1985e614f2036c630f1b86307951f6348607bea3ce48f94b724ee6");
    expect(hash(bytes["0170"])).toBe("e3f3b0a75918871280e808a186b33f583ec4a9eb1a1038c2bd13d2ae1c5dc8db");
    expect(hash(bytes["0171"])).toBe("fe3f0cc67ec5f581743c802ee6e1369c32328d24f91faf4c6f5c697935db642c");
  });

  it.each(["linux-x64", "darwin-arm64"])("accepts every exact published record on %s", runtimeTarget => {
    const input = { execSchemaBytes: execBytes, runtimeTarget };
    expect(() => verifyCodexProviderContracts({ ...input, ...historical("0.169.1", consumed0169),
      version: "0.169.1", appServerSchemaBytes: bytes["0169"] })).not.toThrow();
    expect(() => verifyCodexProviderContracts({ ...input, ...historical("0.170.0", { ...consumed0169, ...changed0170 }),
      version: "0.170.0", appServerSchemaBytes: bytes["0170"] })).not.toThrow();
    expect(() => verifyCodexProviderContracts({ ...input, ...historical("0.171.0", changed0171),
      version: "0.171.0", appServerSchemaBytes: bytes["0171"] })).not.toThrow();
    expect(() => verifyCodexProviderContracts({ ...input, ...historical("0.172.0", {}),
      version: "0.172.0", appServerSchemaBytes: bytes["0172"] })).not.toThrow();
    for (const [version, fixtureKey] of [["0.174.0", "0174"], ["0.175.0", "0175"]] as const) {
      expect(() => verifyCodexProviderContracts({ ...input,
        execContract: { ...execContract, latestVerifiedVersion: version },
        appServerContract: { ...appServerContract, latestVerifiedVersion: version,
          requiredServerProtocolSchemaDigests: { ...appServerContract.requiredServerProtocolSchemaDigests, ...codex0174ServerDigests } },
        version, appServerSchemaBytes: bytes[fixtureKey] })).not.toThrow();
    }
  });

  it("accounts for the complete 0.170.0 delta: display metadata, biometric context and a description", () => {
    expect(normalize(schemas["0170"], schemas["0169"], delta("0170"))).toEqual(schemas["0169"]);
    expect(changedConsumed(schemas["0170"], schemas["0169"])).toEqual(changed0170);
    const display = schemas["0170"].definitions.v2.AgentMessageDisplay;
    expect(display.oneOf.map((variant: { properties: { mode: { enum: string[] } } }) => variant.properties.mode.enum[0]))
      .toEqual(["show", "hide", "block"]);
    // The restructured display union is reachable only through optional moderation metadata.
    expect(schemas["0170"].definitions.v2.AgentMessageModeration.properties.display.anyOf[0])
      .toEqual({ $ref: "#/definitions/v2/AgentMessageDisplay" });
    expect(schemas["0170"].definitions.v2.UserVerificationVerifyResponse.required).toEqual(["proof"]);
    for (const definition of ["ClientRequest", "ServerRequest", "ServerNotification"]) {
      expect(methods(schemas["0170"], definition)).toEqual(methods(schemas["0169"], definition));
    }
  });

  it("accounts for the complete 0.171.0 delta while approval payloads keep their authority", () => {
    const [current, previous] = [schemas["0171"], schemas["0170"]];
    expect(normalize(current, previous, delta("0171"))).toEqual(previous);
    expect(changedConsumed(current, previous)).toEqual(changed0171);
    const added = (definition: string) => methods(current, definition).filter(method => !methods(previous, definition).includes(method)).sort();
    const removed = (definition: string) => methods(previous, definition).filter(method => !methods(current, definition).includes(method)).sort();
    expect(added("ClientRequest")).toEqual(["modelProvider/default/set", "thread/realtime/list", "thread/search/cancel",
      "thread/search/stream", "thread/search/stream/cancel"]);
    expect(removed("ClientRequest")).toEqual([]);
    expect([added("ServerRequest"), removed("ServerRequest")]).toEqual([[], ["currentTime/read"]]);
    expect([added("ServerNotification"), removed("ServerNotification")]).toEqual([["thread/search/partial"], []]);
    expect(appServerContract.requiredServerMethods).not.toContain("currentTime/read");

    // The elicitation change is one optional, nullable registration scope; required fields are unchanged.
    const elicitation = structuredClone(current.definitions.McpServerElicitationRequestParams);
    expect(elicitation.properties.environmentId.type).toEqual(["string", "null"]);
    expect(elicitation.required).toEqual(previous.definitions.McpServerElicitationRequestParams.required);
    delete elicitation.properties.environmentId;
    expect(elicitation).toEqual(previous.definitions.McpServerElicitationRequestParams);

    // Thread items change only through the same optional scope on MCP tool calls.
    const items = structuredClone(current.definitions.v2.ThreadItem);
    expect(items.oneOf[8].properties.type.enum).toEqual(["mcpToolCall"]);
    expect(items.oneOf[8].required).not.toContain("environmentId");
    delete items.oneOf[8].properties.environmentId;
    expect(items).toEqual(previous.definitions.v2.ThreadItem);

    // Turn errors add one policy code; Matrix keeps it a failed turn without a typed reason.
    const errors = current.definitions.v2.CodexErrorInfo.anyOf[0].enum as string[];
    expect(errors.filter(code => !previous.definitions.v2.CodexErrorInfo.anyOf[0].enum.includes(code))).toEqual(["bioPolicy"]);
  });

  it("accounts for the complete 0.172.0 delta and keeps approval requests unchanged", () => {
    const [current, previous] = [schemas["0172"], schemas["0171"]];
    expect(normalize(current, previous, delta("0172"))).toEqual(previous);
    for (const definition of ["ClientRequest", "ServerRequest", "ServerNotification"]) {
      expect(methods(current, definition)).toEqual(methods(previous, definition));
    }
    expect(changedConsumed(current, previous)).toEqual({
      "turn/completed": "89bf8943994c4d1313dc0e6d17d4f4c47056257d136d1c3e6ca8bbbc97268276",
    });

    const errors = structuredClone(current.definitions.v2.CodexErrorInfo);
    const previousErrors = previous.definitions.v2.CodexErrorInfo;
    const added = ["apiKeySpendLimitExceeded", "projectSpendLimitExceeded", "organizationSpendLimitExceeded"];
    const previousCodes = previousErrors.anyOf[0].enum as string[];
    expect(errors.anyOf[0].enum.filter((code: string) => !previousCodes.includes(code))).toEqual(added);
    errors.anyOf[0].enum = errors.anyOf[0].enum.filter((code: string) => !added.includes(code));
    expect(errors).toEqual(previousErrors);

    const start = structuredClone(current.definitions.v2.ThreadStartParams);
    expect(start.properties.daybreakProgramPropagationEnrolled.type).toEqual(["boolean", "null"]);
    delete start.properties.daybreakProgramPropagationEnrolled;
    expect(start).toEqual(previous.definitions.v2.ThreadStartParams);
  });

  it("accounts for the complete 0.174.0 delta and preserves the routine reply and approval payloads", () => {
    const [current, previous] = [schemas["0174"], schemas["0172"]];
    expect(normalize(current, previous, delta("0174"))).toEqual(previous);
    for (const kind of ["ServerRequest", "ServerNotification"]) {
      expect(methods(current, kind)).toEqual(methods(previous, kind));
    }
    expect(methods(current, "ClientRequest").filter(method => !methods(previous, "ClientRequest").includes(method)))
      .toEqual(["account/voiceSettings/read", "account/voiceSettings/write"]);
    expect(Object.keys(changedConsumed(current, previous)).sort()).toEqual([
      "item/completed", "item/started", "item/tool/call", "turn/completed",
    ]);

    const call = structuredClone(current.definitions.DynamicToolCallParams);
    expect(call.required).not.toContain("supportedResultFormat");
    expect(call.properties.supportedResultFormat.anyOf).toEqual([
      { $ref: "#/definitions/DynamicToolResultFormat" }, { type: "null" },
    ]);
    expect(current.definitions.DynamicToolResultFormat.enum).toEqual(["structuredContent"]);
    delete call.properties.supportedResultFormat;
    expect(call).toEqual(previous.definitions.DynamicToolCallParams);

    const previousReply = previous.definitions.DynamicToolCallResponse;
    const contentItemReply = current.definitions.DynamicToolCallContentItems;
    expect(contentItemReply).toEqual({ properties: previousReply.properties, required: previousReply.required, type: previousReply.type });
    expect(current.definitions.DynamicToolCallResponse.anyOf).toContainEqual({ $ref: "#/definitions/DynamicToolCallContentItems" });
    expect(current.definitions.v2.ThreadDeleteParams.required).toEqual(["threadId"]);
  });

  it("retains the reviewed routine bridge protocol for each new exact release", () => {
    const routines = appServerContract.routineProtocolsByVersion;
    for (const [version, name] of [["0.169.1", "0169"], ["0.170.0", "0170"], ["0.171.0", "0171"]] as const) {
      expect(routines[version]).toEqual(routines["0.169.0"]);
      for (const [method, digest] of Object.entries(routines[version].client)) {
        expect(codexProtocolMethodDigest(schemas[name], "ClientRequest", method)).toBe(digest);
      }
      for (const [definition, digest] of Object.entries(routines[version].definitions)) {
        expect(codexProtocolDefinitionDigest(schemas[name], definition)).toBe(digest);
      }
    }
  });

  it("accounts for the full 0.175.0 schema delta and preserves consumed approval payloads", () => {
    const [current, previous] = [schemas["0175"], schemas["0174"]];
    expect(normalize(current, previous, delta("0175"))).toEqual(previous);
    expect(changedConsumed(current, previous)).toEqual({});
    expect(methods(current, "ServerNotification").filter(method => !methods(previous, "ServerNotification").includes(method)))
      .toEqual(["thread/sample/textDelta"]);
    expect(current.definitions.DynamicToolCallParams).toEqual(previous.definitions.DynamicToolCallParams);
    expect(current.definitions.DynamicToolCallResponse).toEqual(previous.definitions.DynamicToolCallResponse);
    for (const method of ["ThreadStartParams", "ThreadResumeParams", "TurnStartParams"]) {
      expect(current.definitions.v2[method].properties.approvalsReviewer)
        .toEqual(previous.definitions.v2[method].properties.approvalsReviewer);
    }
    expect(current.definitions.v2.ApprovalsReviewer.enum).toEqual(previous.definitions.v2.ApprovalsReviewer.enum);
    expect(current.definitions.v2.ApprovalsReviewer.description).toContain("Eligible OpenAI sessions default to `auto_review`");
  });

  it.each([
    { version: "0.177.4", runtimeTarget: "linux-x64" }, { version: "0.177.4", runtimeTarget: "darwin-arm64" },
    { version: "0.179.0", runtimeTarget: "linux-x64" }, { version: "0.179.0", runtimeTarget: "darwin-arm64" },
  ])("qualifies the $version vendor schemas on $runtimeTarget", ({ version, runtimeTarget }) => {
    const current = version === "0.179.0";
    expect(() => verifyCodexProviderContracts({
      version, runtimeTarget,
      execContract: { ...execContract, latestVerifiedVersion: version },
      appServerContract: { ...appServerContract, latestVerifiedVersion: version,
        requiredServerProtocolSchemaDigests: { ...appServerContract.requiredServerProtocolSchemaDigests, ...(current ? {} : codex01774ServerDigests) } },
      execSchemaBytes: current ? exec1790Bytes : exec1774Bytes,
      appServerSchemaBytes: current ? bytes["01790"] : bytes["01774"],
    })).not.toThrow();
  });

  it("accounts for the complete 0.177.4 schema delta without changing approval routing", () => {
    const [current, previous] = [schemas["01774"], schemas["0175"]];
    expect(normalize(current, previous, delta("01774"))).toEqual(previous);
    expect(changedConsumed(current, previous)).toEqual({
      "mcpServer/elicitation/request": "0282b0632d3ab36eb149735703a344d23739500200869987f7a9fe8617dc20b9",
      "item/started": "d011094a79c544c45cc292f7f255c49c04e64b30a187bf4790c7ca3f6abebb1a",
      "item/completed": "93333241f1bbf6988ca025886613f1ba23f2583af80ef06d807f2ac70e0801a8",
      "turn/completed": codex01774ServerDigests["turn/completed"],
    });
    expect(current.definitions.v2.ApprovalsReviewer).toEqual(previous.definitions.v2.ApprovalsReviewer);
    for (const method of ["ThreadStartParams", "ThreadResumeParams", "TurnStartParams"]) {
      expect(current.definitions.v2[method].properties.approvalsReviewer)
        .toEqual(previous.definitions.v2[method].properties.approvalsReviewer);
    }
  });

  it("accounts for the complete 0.179.0 schema delta without changing approval routing", () => {
    const [current, previous] = [schemas["01790"], schemas["01774"]];
    expect(normalize(current, previous, delta("01790"))).toEqual(previous);
    expect(changedConsumed(current, previous)).toEqual({
      "item/commandExecution/requestApproval": "5df4fabc17af756b1e250ae542dfae33884729379bf8a346daa02336f2ce1b8a",
      "turn/completed": "a22d3d05845ec0057fd0b07435817991485b0f17a10e525fe1f65910d0fb1a95",
    });
    for (const definition of ["ServerRequest", "ServerNotification"]) {
      expect(methods(current, definition)).toEqual(methods(previous, definition));
    }
    expect(methods(current, "ClientRequest").filter(method => !methods(previous, "ClientRequest").includes(method)).sort())
      .toEqual(["accountSession/add", "thread/images/read"]);
    // The command approval change is documentation only: a sandbox retry reuses itemId with its own approvalId.
    const approval = structuredClone(current.definitions.CommandExecutionRequestApprovalParams);
    expect(approval.properties.approvalId.description).toContain("A sandbox retry keeps the same `itemId`");
    approval.properties.approvalId.description = previous.definitions.CommandExecutionRequestApprovalParams.properties.approvalId.description;
    expect(approval).toEqual(previous.definitions.CommandExecutionRequestApprovalParams);
    expect(current.definitions.v2.ApprovalsReviewer).toEqual(previous.definitions.v2.ApprovalsReviewer);
    for (const method of ["ThreadStartParams", "ThreadResumeParams", "TurnStartParams"]) {
      expect(current.definitions.v2[method].properties.approvalsReviewer)
        .toEqual(previous.definitions.v2[method].properties.approvalsReviewer);
    }
  });

  it("rejects unknown versions, altered vendor bytes and changed consumed approval semantics", () => {
    expect(codexContractStatus("codex-cli 0.171.0", execContract)).toEqual({ status: "verified", version: "0.171.0" });
    expect(codexContractStatus("codex-cli 0.170.1", execContract)).toEqual({ status: "unverified_older", version: "0.170.1" });
    expect(codexContractStatus("codex-cli 0.171.1", execContract)).toEqual({ status: "unverified_older", version: "0.171.1" });
    expect(codexContractStatus("codex-cli 0.173.0", execContract)).toEqual({ status: "unverified_older", version: "0.173.0" });
    expect(codexContractStatus("codex-cli 0.174.1", execContract)).toEqual({ status: "unverified_older", version: "0.174.1" });
    expect(codexContractStatus("codex-cli 0.175.1", execContract)).toEqual({ status: "unverified_older", version: "0.175.1" });
    const input = { version: "0.179.0", execContract, appServerContract, execSchemaBytes: exec1790Bytes,
      appServerSchemaBytes: bytes["01790"], runtimeTarget: "linux-x64" };
    for (const version of ["0.170.1", "0.171.1", "0.173.0", "0.174.1", "0.175.1", "0.176.0", "0.177.0", "0.177.5", "0.178.0", "0.179.1"]) {
      expect(() => verifyCodexProviderContracts({ ...input, version })).toThrow(`Codex ${version} is not verified`);
    }
    expect(() => verifyCodexProviderContracts({ ...input, appServerSchemaBytes: Buffer.concat([bytes["01790"], Buffer.from("\n")]) }))
      .toThrow("Codex app-server schema digest changed");
    for (const method of ["item/permissions/requestApproval", "mcpServer/elicitation/request"]) {
      const altered = structuredClone(schemas["01790"]);
      altered.definitions.ServerRequest.oneOf.find((variant: Variant) => variant.properties.method.enum.includes(method))
        .description = "unreviewed authority change";
      const alteredBytes = Buffer.from(JSON.stringify(altered));
      expect(() => verifyCodexProviderContracts({ ...input, appServerSchemaBytes: alteredBytes,
        appServerContract: { ...appServerContract, verifiedVersions: { ...appServerContract.verifiedVersions,
          "0.179.0": { schemaSha256: hash(alteredBytes) } } } })).toThrow("Codex app-server payload schema changed");
    }
  });
});
