// @vitest-environment jsdom
import { FUNDED_AI_READINESS_TIMEOUTS, OPENCODE_TERMINAL_SIGN_IN } from "@matrix-os/contracts";
import { createChatProviderRoutes } from "../../packages/gateway/src/chat/provider-routes";
import { createChatProviderCatalogService } from "../../packages/gateway/src/chat/provider-catalog";
import { disconnectedSnapshot } from "../ui/chat-provider-settings-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { githubDeveloperDisconnectCommand } from "../../packages/ui/src/integrations/GithubDeveloperAccess.js";
import { openWebProviderAgentSetup, openWebProviderTerminalCommand } from "../../shell/src/lib/provider-settings-transport.js";
import { useShellSessions } from "../../desktop/src/renderer/src/stores/shell-sessions";
import { openDesktopGithubDeveloperDisconnect, openDesktopProviderAgentSetup } from "../../desktop/src/renderer/src/features/settings/provider-settings-desktop-adapter.js";

const shellHandback = '; exec "${SHELL:-sh}" -l';

describe("Settings catalog connection-label negotiation", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it.each(["web", "electron"])("opens the installed OpenClaw setup command on %s when its saved route is unavailable", async host => {
    const snapshot = disconnectedSnapshot();
    snapshot.harnesses = [{...snapshot.harnesses[0]!, id:"harness_openclaw", harness:"openclaw", displayName:"OpenClaw",
      enabled:true, configuredEnabled:true, enablementOrigin:"owner_configuration", accessSourceId:"src_gone",
      authState:"authenticated", connectivity:"online"}];
    const catalog = createChatProviderCatalogService({
      codingProviders:{listProviders:async () => [], invalidate:() => undefined}, executableDriverKinds:["openclaw"],
      harnessSettingsSource:{getSnapshot:async () => snapshot},
      agentRuntimeSource:async () => ({runtime:{selected:"openclaw",transition:null,options:[{
        id:"openclaw", displayName:"OpenClaw", installState:"installed", health:"stopped", selectionState:"action_required",
        configured:false, capabilities:["provider_catalog","authentication"], setupAction:"open_terminal"}]},
        providers:[], messaging:{runtime:"openclaw", provider:null, model:null, configured:false}}),
    });
    const app = createChatProviderRoutes({catalog,getPrincipal:() => ({userId:"owner",source:"jwt"})});
    const setupPath = "/api/chat-providers?refresh=true&includeSettingsSetupActions=true";
    const readCatalog = async (path:string) => {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      return response.json();
    };
    const ordinary = await readCatalog("/api/chat-providers");
    const findRuntime = (rows:{driverKind:string; setupActions:{command?:string}[]}[]) => rows.find(row=>row.driverKind === "openclaw");
    expect(findRuntime(ordinary.instances)).toMatchObject({availability:"unavailable", models:[], setupActions:[]});
    const command = findRuntime((await readCatalog(setupPath)).instances)?.setupActions[0]?.command;
    expect(typeof command).toBe("string");
    const workspaceId = `tws_${"1".repeat(32)}`;
    const tab = {id:`tt_${"2".repeat(32)}`,revision:1,name:"OpenClaw setup",cwd:"projects",status:"running"};
    const post = vi.fn(async (path:string, body:unknown) => {
      if (path === "/api/terminal/workspaces/ensure") return {workspace:{id:workspaceId,revision:1}};
      expect(path).toBe(`/api/terminal/workspaces/${workspaceId}/tabs`);
      expect(body).toMatchObject({command:["sh","-lc",command + shellHandback]});
      return {tab};
    });
    const get = async (path:string) => {
      if (path.startsWith("/api/chat-providers?")) {
        expect(new URL(path, "http://fixture.test").searchParams.get("includeSettingsSetupActions")).toBe("true");
        return readCatalog(path);
      }
      expect(path).toContain("/api/terminal/workspaces");
      return {workspaces:[{id:workspaceId,revision:1,tabs:[tab]}]};
    };
    if (host === "web") {
      vi.stubGlobal("fetch", async (input:string, init?:RequestInit) => {
        const url = new URL(input,"http://fixture.test");
        return Response.json(init?.method === "POST" ? await post(url.pathname,JSON.parse(String(init.body))) : await get(url.pathname+url.search));
      });
      const open = vi.fn();
      expect(await openWebProviderAgentSetup("openclaw",open)).toBe(true);
      expect(open).toHaveBeenCalledExactlyOnceWith(`${workspaceId}:${tab.id}`);
    } else {
      expect(await openDesktopProviderAgentSetup({get,post} as never,"openclaw",() => true)).toBe(true);
    }
    expect(post).toHaveBeenCalledTimes(2);
  });
  it.each(["web", "electron"])("launches the negotiated OpenCode login on the selected computer in %s", async host => {
    const workspaceId = `tws_${"1".repeat(32)}`;
    const tab = { id: `tt_${"2".repeat(32)}`, revision: 1, name: "OpenCode sign-in", cwd: "projects", status: "running" };
    const post = vi.fn(async (path: string, body: unknown) => {
      if (path === "/api/terminal/workspaces/ensure") return { workspace: { id: workspaceId, revision: 1 } };
      expect(path).toBe(`/api/terminal/workspaces/${workspaceId}/tabs`);
      expect(body).toMatchObject({ command: ["sh", "-lc", OPENCODE_TERMINAL_SIGN_IN.command + shellHandback] });
      return { tab };
    });
    let selected = false;
    const isCurrent = () => selected;
    if (host === "web") {
      const open = vi.fn();
      vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
        const path = new URL(input, "http://fixture.test").pathname;
        expect(path.startsWith("/vm/selected/")).toBe(true);
        return Response.json(await post(path.slice("/vm/selected".length), JSON.parse(String(init?.body))));
      });
      const openSignIn = () => openWebProviderAgentSetup("opencode", open, "/vm/selected", isCurrent, OPENCODE_TERMINAL_SIGN_IN);
      expect(await openSignIn()).toBe(false);
      selected = true;
      expect(await openSignIn()).toBe(true);
      expect(open).toHaveBeenCalledExactlyOnceWith(`${workspaceId}:${tab.id}`);
    } else {
      const get = vi.fn(async (path: string) => {
        expect(path).toContain("/api/terminal/workspaces");
        return { workspaces: [{ id: workspaceId, revision: 1, tabs: [tab] }] };
      });
      const api = { get, post };
      const openSignIn = () => openDesktopProviderAgentSetup(api as never, "opencode", isCurrent, OPENCODE_TERMINAL_SIGN_IN);
      expect(await openSignIn()).toBe(false);
      selected = true;
      expect(await openSignIn()).toBe(true);
    }
    expect(post).toHaveBeenCalledTimes(2);
  });
  it("dispatches the GitHub account-bound disconnect argv through the Web Terminal once", async () => {
    const workspaceId = `tws_${"a".repeat(32)}`;
    const tabId = `tt_${"b".repeat(32)}`;
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ workspace: { id: workspaceId } }))
      .mockResolvedValueOnce(Response.json({ tab: { id: tabId } }));
    vi.stubGlobal("fetch", fetcher);
    const open = vi.fn();
    const command = githubDeveloperDisconnectCommand("octocat")!;
    await expect(openWebProviderTerminalCommand(command, "disconnect-github", open, () => true)).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[0]).toMatch(new RegExp(`/api/terminal/workspaces/${workspaceId}/tabs$`));
    expect(JSON.parse(fetcher.mock.calls[1]?.[1].body)).toMatchObject({ command });
    expect(open).toHaveBeenCalledExactlyOnceWith(`${workspaceId}:${tabId}`);
  });
  it("fences the Electron disconnect mutation between workspace ensure and tab creation", async () => {
    let current = true;
    const post = vi.fn(async () => {
      current = false;
      return { workspace: { id: `tws_${"a".repeat(32)}` } };
    });
    await expect(openDesktopGithubDeveloperDisconnect({ post } as never, "octocat", () => current,
      new AbortController().signal)).resolves.toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  });
  it("opts Web Settings into labels while requesting a fresh catalog", async () => {
    const fetcher = vi.fn(async () => Response.json({ revision: "revision", drivers: [], instances: [] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await openWebProviderAgentSetup("pi", vi.fn())).toBe(false);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining("/api/chat-providers?refresh=true&includeConnectionLabels=true&includeConnectionState=true&includeFundingState=true&includeChatFunding=true&includeObservationState=true"), expect.any(Object));
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each(["identity_switch", "terminal_failure"])("does not report setup as opened after %s", async scenario => {
    let current = true;
    const create = vi.spyOn(useShellSessions.getState(), "create").mockResolvedValue(null);
    const get = vi.fn(async () => {
      if (scenario === "identity_switch") current = false;
      return { revision: "setup", drivers: [{ kind: "hermes", displayName: "Hermes", adapterVersion: "1.0.0", capabilityClass: "system_agent" }],
        instances: [{ id: "hermes_default", driverKind: "hermes", displayName: "Hermes", availability: "unavailable", unavailabilityReason: "disabled_in_settings",
          workspaceRequirement: "none", catalogRevision: "setup", models: [], options: [], skills: [], commands: [],
          setupActions: [{ id: "hermes_connect", kind: "foreground_terminal", label: "Connect Hermes", command: "server-issued-hermes-command" }],
          supports: { rootChat: true, resume: true, cancellation: true, attachments: [], tools: [], approvals: false, userInput: false,
            worktrees: "none", resources: [], interactionModes: [], permissionModes: [] } }] };
    });
    expect(await openDesktopProviderAgentSetup({ get } as never, "hermes", () => current)).toBe(false);
    if (scenario === "identity_switch") expect(create).not.toHaveBeenCalled();
    else expect(create).toHaveBeenCalledExactlyOnceWith({ get }, { cmd: "server-issued-hermes-command" + shellHandback });
  });
  it("opts Electron Settings into labels without losing bounded response and timeout", async () => {
    const api = { get: vi.fn(async () => ({ revision: "revision", drivers: [], instances: [] })) };
    expect(await openDesktopProviderAgentSetup(api as never, "pi", () => true)).toBe(false);
    expect(api.get).toHaveBeenCalledWith("/api/chat-providers?refresh=true&includeConnectionLabels=true&includeConnectionState=true&includeFundingState=true&includeChatFunding=true&includeObservationState=true&includeSettingsSetupActions=true",
      expect.objectContaining({ maxBytes: 1024 * 1024, signal: expect.any(AbortSignal), timeoutMs: FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs }));
    expect(api.get).toHaveBeenCalledOnce();
  });
});
