import { describe, expect, it } from "vitest";
import { CODEX_VERIFIED_VERSION } from "../../packages/contracts/src/index.js";
import {
  CODEX_APP_SERVER_CONTRACT,
  codexAppServerContractStatus,
} from "../../packages/gateway/src/coding-agents/codex-app-server-version.js";

describe("Codex app-server contract", () => {
  it("pins the bounded server requests used by Matrix", () => {
    expect(CODEX_VERIFIED_VERSION).toBe("0.171.0");
    expect(CODEX_APP_SERVER_CONTRACT).toMatchObject({
      packageName: "@openai/codex",
      latestVerifiedVersion: "0.179.0",
      experimental: true,
      verifiedVersions: {
        "0.144.3": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.146.0": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.147.0": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.149.0": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.149.1": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.150.0": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.150.1": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.151.0": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.152.0": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.152.1": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.153.0": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.153.2": {
          schemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        "0.153.3": {
          schemaSha256ByTarget: {
            "darwin-arm64": expect.stringMatching(/^[a-f0-9]{64}$/),
            "linux-x64": expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        },
        "0.153.4": {
          schemaSha256ByTarget: {
            "darwin-arm64": expect.stringMatching(/^[a-f0-9]{64}$/),
            "linux-x64": expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        },
      },
      requiredServerMethods: [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
        "item/tool/requestUserInput",
        "item/permissions/requestApproval",
        "mcpServer/elicitation/request",
        "item/tool/call",
      ],
      requiredServerNotifications: [
        "item/started",
        "item/completed",
        "item/agentMessage/delta",
        "item/commandExecution/outputDelta",
        "thread/tokenUsage/updated",
        "turn/completed",
      ],
      requiredServerProtocolSchemaDigests: {
        "item/commandExecution/requestApproval": {
          schemaSha256ByTarget: {
            "darwin-arm64": expect.stringMatching(/^[a-f0-9]{64}$/),
            "linux-x64": expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        },
        "item/fileChange/requestApproval": expect.stringMatching(/^[a-f0-9]{64}$/),
        "item/tool/requestUserInput": expect.stringMatching(/^[a-f0-9]{64}$/),
        "item/permissions/requestApproval": expect.stringMatching(/^[a-f0-9]{64}$/),
        "mcpServer/elicitation/request": expect.stringMatching(/^[a-f0-9]{64}$/),
        "item/tool/call": "b0b8f072c179b351bd8bca1e86896bc584d36e9a4744b72b0ac13d0cecb17495",
        "item/started": expect.stringMatching(/^[a-f0-9]{64}$/),
        "item/completed": expect.stringMatching(/^[a-f0-9]{64}$/),
        "item/agentMessage/delta": expect.stringMatching(/^[a-f0-9]{64}$/),
        "item/commandExecution/outputDelta": expect.stringMatching(/^[a-f0-9]{64}$/),
        "thread/tokenUsage/updated": expect.stringMatching(/^[a-f0-9]{64}$/),
        "turn/completed": expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
  });

  it("accepts only installed versions covered by the app-server schema", () => {
    expect(codexAppServerContractStatus("codex-cli 0.144.1")).toEqual({
      status: "unverified_older",
      version: "0.144.1",
    });
    expect(codexAppServerContractStatus("0.144.3")).toEqual({
      status: "verified",
      version: "0.144.3",
    });
    expect(codexAppServerContractStatus("codex-cli 0.144.4")).toEqual({
      status: "verified",
      version: "0.144.4",
    });
    expect(codexAppServerContractStatus("codex-cli 0.146.0")).toEqual({
      status: "verified",
      version: "0.146.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.147.0")).toEqual({
      status: "verified",
      version: "0.147.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.147.1")).toEqual({
      status: "unverified_older",
      version: "0.147.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.149.0")).toEqual({
      status: "verified",
      version: "0.149.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.149.1")).toEqual({
      status: "verified",
      version: "0.149.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.150.0")).toEqual({
      status: "verified",
      version: "0.150.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.150.1")).toEqual({
      status: "verified",
      version: "0.150.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.151.0")).toEqual({
      status: "verified",
      version: "0.151.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.152.0")).toEqual({
      status: "verified",
      version: "0.152.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.152.1")).toEqual({
      status: "verified",
      version: "0.152.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.153.0")).toEqual({
      status: "verified",
      version: "0.153.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.153.2")).toEqual({
      status: "verified",
      version: "0.153.2",
    });
    expect(codexAppServerContractStatus("codex-cli 0.153.3")).toEqual({
      status: "verified",
      version: "0.153.3",
    });
    expect(codexAppServerContractStatus("codex-cli 0.153.4")).toEqual({
      status: "verified",
      version: "0.153.4",
    });
    expect(codexAppServerContractStatus("codex-cli 0.154.0")).toEqual({
      status: "verified",
      version: "0.154.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.155.1")).toEqual({
      status: "verified", version: "0.155.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.156.0")).toEqual({
      status: "verified", version: "0.156.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.156.1")).toEqual({
      status: "verified", version: "0.156.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.157.0")).toEqual({
      status: "verified", version: "0.157.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.157.1")).toEqual({
      status: "verified", version: "0.157.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.158.0")).toEqual({
      status: "verified", version: "0.158.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.158.1")).toEqual({
      status: "unverified_older", version: "0.158.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.159.0")).toEqual({
      status: "verified", version: "0.159.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.159.1")).toEqual({
      status: "unverified_older", version: "0.159.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.159.2")).toEqual({
      status: "verified", version: "0.159.2",
    });
    expect(codexAppServerContractStatus("codex-cli 0.159.3")).toEqual({
      status: "verified", version: "0.159.3",
    });
    expect(codexAppServerContractStatus("codex-cli 0.160.0")).toEqual({
      status: "verified", version: "0.160.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.160.1")).toEqual({
      status: "verified", version: "0.160.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.161.0")).toEqual({
      status: "verified", version: "0.161.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.161.1")).toEqual({
      status: "unverified_older", version: "0.161.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.162.0")).toEqual({
      status: "verified", version: "0.162.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.162.1")).toEqual({
      status: "verified", version: "0.162.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.162.2")).toEqual({
      status: "unverified_older", version: "0.162.2",
    });
    expect(codexAppServerContractStatus("codex-cli 0.163.0")).toEqual({
      status: "verified", version: "0.163.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.163.1")).toEqual({
      status: "unverified_older", version: "0.163.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.164.0")).toEqual({
      status: "verified", version: "0.164.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.164.1")).toEqual({
      status: "unverified_older", version: "0.164.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.165.0")).toEqual({
      status: "verified", version: "0.165.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.165.1")).toEqual({
      status: "unverified_older", version: "0.165.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.166.0")).toEqual({
      status: "verified", version: "0.166.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.167.0")).toEqual({
      status: "verified", version: "0.167.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.167.1")).toEqual({
      status: "verified", version: "0.167.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.167.2")).toEqual({
      status: "verified", version: "0.167.2",
    });
    expect(codexAppServerContractStatus("codex-cli 0.167.3")).toEqual({
      status: "unverified_older", version: "0.167.3",
    });
    expect(codexAppServerContractStatus("codex-cli 0.167.99")).toEqual({
      status: "unverified_older", version: "0.167.99",
    });
    for (const version of ["0.169.1", "0.170.0", "0.171.0", "0.172.0", "0.174.0", "0.175.0", "0.177.4", "0.179.0"]) {
      expect(codexAppServerContractStatus(`codex-cli ${version}`)).toEqual({ status: "verified", version });
    }
    expect(codexAppServerContractStatus("codex-cli 0.170.1")).toEqual({
      status: "unverified_older", version: "0.170.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.171.1")).toEqual({
      status: "unverified_older", version: "0.171.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.173.0")).toEqual({
      status: "unverified_older", version: "0.173.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.177.0")).toEqual({
      status: "unverified_older", version: "0.177.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.178.0")).toEqual({
      status: "unverified_older", version: "0.178.0",
    });
    expect(codexAppServerContractStatus("codex-cli 0.179.1")).toEqual({
      status: "unverified_newer", version: "0.179.1",
    });
    expect(codexAppServerContractStatus("codex-cli 0.143.9")).toEqual({
      status: "unverified_older",
      version: "0.143.9",
    });
    expect(codexAppServerContractStatus("unknown")).toEqual({ status: "invalid" });
  });
});
