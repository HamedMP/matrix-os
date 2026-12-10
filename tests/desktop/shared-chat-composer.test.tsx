import {chatAgentComposerDraft} from "../../desktop/src/renderer/src/features/chat/chat-agent-draft";
// @vitest-environment jsdom

import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import {
  SharedChatComposer,
  type ComposerReferenceToken,
  type SharedChatComposerSubmission,
} from "../../desktop/src/renderer/src/features/chat/SharedChatComposer";
import type { ComposerMentionAction } from "../../desktop/src/renderer/src/features/chat/ComposerMentionActions";
import {
  createCanonicalComposerSelection,
  type CanonicalComposerSelection,
} from "../../desktop/src/renderer/src/features/chat/canonical-composer-state";
import { appendSharedComposerText, insertSharedComposerTextAtSelection, mockSharedComposerPopoverLayout } from "./shared-chat-composer-test-utils";
import { useTabs } from "../../desktop/src/renderer/src/stores/tabs";
import { useUi } from "../../desktop/src/renderer/src/stores/ui";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { createCanonicalChatClient } from "../../desktop/src/renderer/src/lib/canonical-chat-client";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

function catalogFixture(): CanonicalProviderCatalog {
  const support = {
    rootChat: true,
    resume: true,
    cancellation: true,
    attachments: ["file", "image"] as const,
    tools: ["read", "write"],
    approvals: true,
    userInput: true,
    worktrees: "optional" as const,
    resources: ["file", "folder", "project"] as const,
    interactionModes: ["default", "plan"],
    permissionModes: ["supervised", "full_access"],
  };
  return {
    revision: "catalog_fixture",
    drivers: [
      { kind: "hermes", displayName: "Hermes", adapterVersion: "1.0.0", capabilityClass: "system_agent" },
      { kind: "openclaw", displayName: "OpenClaw", adapterVersion: "1.0.0", capabilityClass: "system_agent" },
      { kind: "codex", displayName: "Codex", adapterVersion: "1.0.0", capabilityClass: "coding_agent" },
      { kind: "claude_code", displayName: "Claude Code", adapterVersion: "1.0.0", capabilityClass: "coding_agent" },
      { kind: "opencode", displayName: "OpenCode", adapterVersion: "1.0.0", capabilityClass: "coding_agent" },
      { kind: "pi", displayName: "Pi", adapterVersion: "1.0.0", capabilityClass: "coding_agent" },
    ],
    instances: [
      {
        id: "hermes_default",
        driverKind: "hermes",
        displayName: "Hermes",
        availability: "unavailable",
        workspaceRequirement: "none",
        catalogRevision: "catalog_fixture",
        models: [],
        options: [],
        skills: [],
        commands: [],
        setupActions: [{ id: "hermes_settings", kind: "open_settings", label: "Configure Hermes" }],
        supports: support,
      },
      {
        id: "openclaw_default",
        driverKind: "openclaw",
        displayName: "OpenClaw",
        availability: "unavailable",
        workspaceRequirement: "none",
        catalogRevision: "catalog_fixture",
        models: [],
        options: [],
        skills: [],
        commands: [],
        setupActions: [{ id: "openclaw_settings", kind: "open_settings", label: "Configure OpenClaw" }],
        supports: support,
      },
      {
        id: "codex_work",
        driverKind: "codex",
        displayName: "Codex — Work",
        availability: "available",
        workspaceRequirement: "project_optional",
        catalogRevision: "catalog_fixture",
        models: [
          { id: "gpt-5.6-sol", displayName: "GPT-5.6-Sol", availability: "available", capabilities: ["reasoning", "tools", "vision"], supportsVision: true, supportsToolUse: true },
          { id: "gpt-5.6-terra", displayName: "GPT-5.6-Terra", availability: "available", capabilities: ["reasoning", "tools"], supportsVision: false, supportsToolUse: true },
        ],
        options: [{ id: "effort", label: "Reasoning", kind: "enum", values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], defaultValue: "low", placement: "composer" }],
        skills: [{ id: "review", displayName: "Review", description: "Review the current changes", invocation: "/review" }],
        commands: [{ id: "status", displayName: "Status", description: "Show repository status", invocation: "/status" }],
        setupActions: [],
        supports: support,
        defaultSelection: { instanceId: "codex_work", model: "gpt-5.6-sol", options: [{ id: "effort", value: "low" }] },
      },
      {
        id: "claude_personal",
        driverKind: "claude_code",
        displayName: "Claude — Personal",
        availability: "available",
        workspaceRequirement: "project_optional",
        catalogRevision: "catalog_fixture",
        models: [{ id: "claude-opus-4-6", displayName: "Claude Opus 4.6", availability: "available", capabilities: ["reasoning", "tools"], supportsVision: false, supportsToolUse: true }],
        options: [],
        skills: [],
        commands: [],
        setupActions: [],
        supports: { ...support, attachments: [], resources: [] },
        defaultSelection: { instanceId: "claude_personal", model: "claude-opus-4-6" },
      },
      {
        id: "opencode_default",
        driverKind: "opencode",
        displayName: "OpenCode",
        availability: "auth_required",
        workspaceRequirement: "project_optional",
        catalogRevision: "catalog_fixture",
        models: [],
        options: [],
        skills: [],
        commands: [],
        setupActions: [{ id: "opencode_connect", kind: "open_settings", label: "Connect OpenCode" }],
        supports: support,
      },
    ],
  };
}

function fixedHermesCatalogFixture(): CanonicalProviderCatalog {
  return {
    revision: "catalog_hermes_fixed",
    drivers: [
      { kind: "hermes", displayName: "Hermes", adapterVersion: "1.0.0", capabilityClass: "system_agent" },
    ],
    instances: [{
      id: "hermes_default",
      driverKind: "hermes",
      displayName: "Hermes",
      availability: "available",
      workspaceRequirement: "none",
      catalogRevision: "catalog_hermes_fixed",
      models: [{
        id: "openai-codex:gpt-5.3-codex-spark",
        displayName: "gpt-5.3-codex-spark",
        availability: "available",
        capabilities: ["tools"],
        supportsVision: false,
        supportsToolUse: true,
      }],
      options: [],
      skills: [],
      commands: [],
      setupActions: [],
      supports: {
        rootChat: true,
        resume: true,
        cancellation: true,
        attachments: ["file"],
        tools: [],
        approvals: false,
        userInput: false,
        worktrees: "none",
        resources: ["file", "folder", "project"],
        interactionModes: ["default"],
        permissionModes: ["supervised"],
      },
      defaultSelection: {
        instanceId: "hermes_default",
        model: "openai-codex:gpt-5.3-codex-spark",
      },
    }],
  };
}

function Harness({
  locked = false,
  onSubmit = vi.fn(),
  resourceSearch,
  menuSide,
  onAttach = vi.fn(),
  onProviderSetup = vi.fn(),
  initialValue = "",
  controlledValue,
  draftScopeKey,
  permissionModeRequest,
  initialReferenceTokens = [],
  onNewChat,
  disabled = false,
  speech = false,
  mentionActions,
  setupAnswer = false,
  providerCatalogLoading = false,
  followUp,
}: {
  locked?: boolean;
  onSubmit?: (submission: SharedChatComposerSubmission) => void;
  resourceSearch?: (query: string) => Promise<Array<{ kind: "file" | "folder"; id: string; label: string }>>;
  menuSide?: "top" | "bottom";
  onAttach?: (() => void) | null;
  onProviderSetup?: (instanceId: string, actionId: string) => void;
  initialValue?: string;
  controlledValue?: string;
  draftScopeKey?: string;
  permissionModeRequest?: number;
  initialReferenceTokens?: ComposerReferenceToken[];
  onNewChat?: () => void;
  disabled?: boolean;
  speech?: boolean;
  mentionActions?: readonly ComposerMentionAction[];
  setupAnswer?: boolean;
  providerCatalogLoading?: boolean;
  followUp?: { messageId: string; text: string };
}) {
  const catalog = catalogFixture();
  const [value, setValue] = useState(initialValue);
  const [selection, setSelection] = useState<CanonicalComposerSelection>(
    () => createCanonicalComposerSelection(catalog)!,
  );
  const [referenceTokens, setReferenceTokens] = useState<ComposerReferenceToken[]>(initialReferenceTokens);
  return (
    <SharedChatComposer
      value={controlledValue ?? value}
      onChange={setValue}
      draftScopeKey={draftScopeKey}
      followUp={followUp}
      permissionModeRequest={permissionModeRequest}
      referenceTokens={referenceTokens}
      onReferenceTokensChange={setReferenceTokens}
      onSubmit={onSubmit}
      setupAnswer={setupAnswer}
      providerCatalogLoading={providerCatalogLoading}
      busy={false}
      disabled={disabled}
      catalog={catalog}
      selection={selection}
      onSelectionChange={setSelection}
      instanceLocked={locked}
      onNewChat={onNewChat}
      resources={[
        { kind: "file", id: "src-index", label: "src/index.ts" },
        { kind: "folder", id: "src", label: "src" },
      ]}
      resourceSearch={resourceSearch}
      mentionActions={mentionActions}
      onAttach={onAttach ?? undefined}
      onProviderSetup={(instance, action) => onProviderSetup(instance.id, action.id)}
      menuSide={menuSide}
      speech={speech ? { scopeKey: "project-draft", onDraft: setValue } : undefined}
    />
  );
}



it("inserts a suggestion into the Electron editor and submits only after Enter", async () => {
  const followUp = { messageId: "msg_done", text: "复查这个版本。\n把测试结果发给我。" };
  const submit = vi.fn();
  render(<Harness followUp={followUp} onSubmit={submit} />);
  const editor = screen.getByRole("textbox");
  expect(screen.getByRole("button", { name: "Use suggested reply" })).toBeDefined();
  expect(editor.textContent).toBe("");
  expect(fireEvent.keyDown(editor, { key: "Tab", ctrlKey: true })).toBe(true);
  await act(async () => { expect(fireEvent.keyDown(editor, { key: "Tab" })).toBe(false); });
  expect(editor.textContent).toBe(followUp.text);
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ text: followUp.text }));
});

it.each([true, false])("negotiates follow-up drafts in Electron Chat requests (%s)", async followUpSuggestions => {
  const fetchFn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({}, { status: 403 }));
  const api = createApiClient({ baseUrl: "https://matrix.test", getRuntimeSlot: () => "primary", fetchFn });
  const client = createCanonicalChatClient(api, { followUpSuggestions });
  const input = {
    clientRequestId: "req_follow_up", baseRevision: 0, selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
    parts: [{ type: "text" as const, text: "Check my draft" }], permissionMode: "supervised", interactionMode: "default",
  };
  await expect(client.admitTurn("chat_client_test", input)).rejects.toMatchObject({ httpStatus: 403 });
  const [url, request] = fetchFn.mock.calls[0]!;
  const parsed = new URL(String(url));
  expect(parsed.pathname).toBe("/api/chats/chat_client_test/turns");
  expect(parsed.searchParams.get("followUpSuggestions")).toBe(followUpSuggestions ? "1" : null);
  expect(parsed.searchParams.get("messageVersion")).toBe("2");
  expect(JSON.parse(String(request?.body))).toEqual(input);
});

describe("SharedChatComposer", () => {
  let restorePopoverLayout: () => void;
  beforeEach(() => { restorePopoverLayout = mockSharedComposerPopoverLayout(); });
  afterEach(() => { cleanup(); restorePopoverLayout(); });

  it.each(["Enter", "button"] as const)("submits typed setup text with %s while the provider catalog loads", (method) => {
    const onSubmit = vi.fn();
    const text = "Keep a record of each /release";
    render(<Harness initialValue={text} setupAnswer providerCatalogLoading onSubmit={onSubmit} />);
    const editor = screen.getByRole("textbox", { name: "Message chat" });
    if (method === "Enter") fireEvent.keyDown(editor, { key: "Enter" });
    else fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text }));
  });

  it("keeps the connected Preview dictation allowance outside the toolbar", async () => {
    const connection = useConnection.getState();
    const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
    vi.stubGlobal("AudioContext", class {});
    vi.stubGlobal("AudioWorkletNode", class {});
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      contractVersion: 1,
      fileTranscription: {
        status: "ready",
        dictation: {
          enabled: true,
          maxBytes: 1_024,
          maxDurationMs: 120_000,
          maxTranscriptChars: 32_000,
          supportedMediaTypes: ["audio/wav"],
          languageHints: false,
        },
        ownerAudio: { enabled: false },
      },
      previewQuota: {
        mode: "preview",
        requestLimit: 25,
        maxConcurrency: 1,
        requestsUsed: 0,
        requestsRemaining: 25,
        expiresAt: "2026-11-11T02:46:00.000Z",
      },
    })));
    useConnection.setState({ status: "signed-in", userId: "owner", platformHost: "https://matrix.example", runtimeSlot: "pr-3244" });

    try {
      const { container } = render(<Harness speech initialValue="Keep this project draft" />);
      const status = await screen.findByText(/^Preview dictation: 25 of 25 requests remaining until /);
      const toolbar = container.querySelector('[data-slot="prompt-input-toolbar"]');
      expect(toolbar).not.toBeNull();
      expect(toolbar?.contains(status)).toBe(false);
      expect(toolbar?.closest(".prompt-card")?.contains(status)).toBe(true);
      for (const name of ["Attach files", "Start voice input", "Choose model and provider", "Reasoning", "Permission mode", "Send"]) {
        expect(toolbar?.contains(screen.getByRole("button", { name, exact: true }))).toBe(true);
      }

      const editor = screen.getByRole("textbox");
      editor.focus();
      act(() => useConnection.setState({ status: "signed-out" }));
      expect(screen.queryByText(/^Preview dictation:/)).toBeNull();
      expect(screen.getByRole("textbox")).toBe(editor);
      expect(document.activeElement).toBe(editor);
      act(() => useConnection.setState({ status: "signed-in" }));
      expect(await screen.findByText(/^Preview dictation:/)).toBeTruthy();
      expect(screen.getByRole("textbox")).toBe(editor);
      expect(document.activeElement).toBe(editor);
    } finally {
      cleanup();
      useConnection.setState(connection);
      vi.unstubAllGlobals();
      if (originalMediaDevices) Object.defineProperty(navigator, "mediaDevices", originalMediaDevices);
      else Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  it("keeps Markdown source editable and submits it without a Preview or Edit toggle", () => {
    const onSubmit = vi.fn();
    const markdown = "**Important**: read [the guide](https://example.com/guide).";
    render(<Harness initialValue={markdown} onSubmit={onSubmit} />);
    expect(screen.queryByRole("button", { name: "Preview Markdown" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Markdown" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Markdown preview" })).toBeNull();
    expect(screen.getByLabelText("Message chat").textContent).toBe(markdown);
    expect(screen.getByRole("button", {name:"Attach files"})).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit.mock.calls[0]?.[0].text).toBe(markdown);
  });

  it("retains the editable selected Chat draft when its scope changes", async () => {
    const { rerender } = render(<Harness controlledValue="**First chat**" draftScopeKey="chat-1" />);
    rerender(<Harness controlledValue="**Second chat**" draftScopeKey="chat-2" />);
    await waitFor(() => expect(screen.getByLabelText("Message chat").textContent).toBe("**Second chat**"));
    expect(screen.queryByRole("button", { name: "Preview Markdown" })).toBeNull();
  });

  it("renders the selected model and capability-backed controls in the Figma composer", () => {
    const { container } = render(<Harness />);

    expect(screen.getByRole("button", { name: "Choose model and provider" }).textContent)
      .toContain("GPT-5.6-Sol");
    expect(screen.getByRole("button", { name: "Attach files" })).toBeTruthy();
    expect(screen.getByLabelText("Reasoning")).toBeTruthy();
    expect(screen.queryByLabelText("Interaction mode")).toBeNull();
    expect(screen.getByLabelText("Permission mode")).toBeTruthy();
    const settings = screen.getByRole("button", { name: "Chat settings" });
    expect(settings.className).toContain("@max-[42rem]/chat-composer:flex");
    expect(container.querySelector('[data-slot="composer-secondary-controls"]')?.className)
      .toContain("@max-[42rem]/chat-composer:hidden");
    expect(container.querySelector(".prompt-card")?.classList.contains("overflow-hidden"))
      .toBe(false);
  });

  it("renders the model picker outside clipping composer containers", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));

    expect(screen.getByRole("listbox", { name: "Models and connections" }).closest(".prompt-card"))
      .toBeNull();
  });

  it("does not open a fallback model catalog while the composer is loading", () => {
    render(<Harness disabled />);

    const picker = screen.getByRole("button", { name: "Choose model and provider" });
    expect(picker.hasAttribute("disabled")).toBe(true);
    fireEvent.click(picker);
    expect(screen.queryByRole("listbox", { name: "Models and connections" })).toBeNull();
  });

  it("uses a compact inline harness glyph for each model row", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    const option = screen.getByRole("option", { name: /GPT-5.6-Sol/ });
    const glyph = option.querySelector<HTMLElement>('[data-provider-glyph="codex"]');

    expect(glyph?.style.width).toBe("13px");
    expect(glyph?.querySelector("img")?.getAttribute("src")).toBe("./agent-logos/codex.png");
    expect(glyph?.parentElement?.getAttribute("data-slot")).toBe("model-provider-glyph");
  });

  it("opens Agents & providers directly from the settings gear, not the model menu", () => {
    useTabs.setState(useTabs.getInitialState(), true);
    useUi.setState({ requestedSettingsSection: null });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open Agents & providers settings" }));
    expect(useUi.getState().requestedSettingsSection).toBe("agents-providers");
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "settings")).toBe(true);
    expect(screen.queryByRole("listbox", { name: "Models and connections" })).toBeNull();
  });

  it.each([
    ["Pi", "pi"],
    ["OpenCode", "opencode"],
    ["OpenClaw", "openclaw"],
  ] as const)("opens the native file picker directly for file-capable %s", (_label, driverKind) => {
    const catalog = catalogFixture();
    const template = catalog.instances[2]!;
    const instanceId = `${driverKind}_file_capable`;
    catalog.drivers = catalog.drivers.filter((driver) => driver.kind === driverKind);
    catalog.instances = [{
      ...template,
      id: instanceId,
      driverKind,
      displayName: _label,
      supports: { ...template.supports, attachments: ["file"] },
      defaultSelection: { instanceId, model: template.models[0]!.id },
    }];
    const selection = createCanonicalComposerSelection(catalog, instanceId)!;
    const onAttach = vi.fn();
    const { container } = render(
      <SharedChatComposer
        value=""
        onChange={() => undefined}
        onSubmit={() => undefined}
        busy={false}
        catalog={catalog}
        selection={selection}
        onSelectionChange={() => undefined}
        instanceLocked={false}
        onAttach={onAttach}
      />,
    );

    const attachmentButton = screen.getByRole("button", { name: "Attach files" });
    expect(attachmentButton.getAttribute("aria-haspopup")).toBeNull();
    expect(attachmentButton.querySelector('[data-slot="attachment-plus-icon"]')).toBeTruthy();
    fireEvent.click(attachmentButton);

    expect(onAttach).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-slot="attachment-plus-icon"]')).toBeTruthy();
    expect(screen.queryByRole("listbox", { name: "Add" })).toBeNull();
    expect(screen.queryByText("Files and folders")).toBeNull();
  });

  it("does not expose the native picker for structured-reference-only harnesses", () => {
    const catalog = catalogFixture();
    catalog.instances.push({
      ...catalog.instances[2]!,
      id: "pi_default",
      driverKind: "pi",
      displayName: "Pi",
      supports: { ...catalog.instances[2]!.supports, attachments: ["structured_ref"] },
      defaultSelection: { instanceId: "pi_default", model: "gpt-5.6-sol" },
    });
    const selection = createCanonicalComposerSelection(catalog, "pi_default")!;
    render(
      <SharedChatComposer
        value=""
        onChange={() => undefined}
        onSubmit={() => undefined}
        busy={false}
        catalog={catalog}
        selection={selection}
        onSelectionChange={() => undefined}
        instanceLocked={false}
        onAttach={() => undefined}
      />,
    );

    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  });

  it("keeps resource references in the @ Add palette without routing the paperclip through it", async () => {
    const resourceSearch = vi.fn(async (query: string) => query === ""
      ? [{ kind: "file" as const, id: "readme", label: "README.md" }]
      : []);
    render(<Harness resourceSearch={resourceSearch} initialValue="@" />);

    const mentionPalette = await screen.findByRole("listbox", { name: "Add" });
    expect(mentionPalette.closest('[data-slot="shared-chat-composer"]')).toBeNull();
    expect(screen.getByRole("option", { name: "Attach files" })).toBeTruthy();
    expect(screen.getByRole("option", { name: /README.md/ })).toBeTruthy();
  });

  it("clears only a selected local action trigger so it can be selected again", async () => {
    const select = vi.fn();
    const watch = { label: "Watch a terminal", kind: "terminal", keywords: "screen", consumeTrigger: true, select } as const;
    const check = { label: "Check a terminal", kind: "terminal", keywords: "screen", select: vi.fn() } as const;
    render(<Harness initialValue="Keep this draft @watch" mentionActions={[watch, check]} />);
    const editor = screen.getByRole("textbox", { name: "Message chat" });
    const pickWatch = async () => fireEvent.click(await screen.findByRole("option", { name: "Watch a terminal" }));

    await pickWatch();
    await waitFor(() => expect(editor.textContent).toBe("Keep this draft "));
    await appendSharedComposerText(editor, "@");
    expect(screen.queryByRole("option", { name: "Check a terminal" })).toBeNull();
    await pickWatch();

    await waitFor(() => expect(editor.textContent).toBe("Keep this draft "));
    expect(select.mock.calls).toEqual([
      ["Keep this draft @watch", "Keep this draft "],
      ["Keep this draft @", "Keep this draft "],
    ]);
  });

  it("records a safe diagnostic when remote resource search fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const resourceSearch = vi.fn(async () => Promise.reject(new Error("private provider details")));
    render(<Harness resourceSearch={resourceSearch} initialValue="@read" />);

    await waitFor(() => expect(warn).toHaveBeenCalledWith("Chat resource search failed"));
    expect(screen.queryByRole("option", { name: /private provider details/ })).toBeNull();

    warn.mockRestore();
  });

  it.each([
    { label: "resource mention", initialValue: "@", open: () => undefined, menu: "Add" },
    { label: "slash command", initialValue: "/", open: () => undefined, menu: "Skills and commands" },
  ])("dismisses the $label menu when the user clicks outside the composer", async ({ initialValue, open, menu }) => {
    const resourceSearch = vi.fn(async () => [
      { kind: "file" as const, id: "readme", label: "README.md" },
    ]);
    render(<Harness resourceSearch={resourceSearch} initialValue={initialValue} />);

    open();
    expect(await screen.findByRole("listbox", { name: menu })).toBeTruthy();
    fireEvent.pointerDown(document.body);

    await waitFor(() => expect(screen.queryByRole("listbox", { name: menu })).toBeNull());
  });

  it("changes effort and permission through in-app menus", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Reasoning" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "High" }));
    expect(screen.getByRole("button", { name: "Reasoning" }).textContent).toContain("High");

    fireEvent.click(screen.getByRole("button", { name: "Permission mode" }));
    expect(screen.getByRole("menuitemradio", { name: "Supervised" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Full Access" }));
    expect(screen.getByRole("button", { name: "Permission mode" }).textContent).toContain("Full Access");
  });

  it("opens all Project Chat composer menus below the top composer", () => {
    render(<Harness menuSide="bottom" initialValue="/" />);

    expect(screen.getByRole("listbox", { name: "Skills and commands" }).getAttribute("data-preferred-side"))
      .toBe("bottom");

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    expect(screen.getByRole("listbox", { name: "Models and connections" })
      .closest('[data-slot="provider-model-picker"]')?.getAttribute("data-preferred-side"))
      .toBe("bottom");
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));

    fireEvent.click(screen.getByRole("button", { name: "Reasoning" }));
    expect(screen.getByRole("menu", { name: "Reasoning options" }).getAttribute("data-preferred-side"))
      .toBe("bottom");
    fireEvent.click(screen.getByRole("button", { name: "Reasoning" }));

    fireEvent.click(screen.getByRole("button", { name: "Permission mode" }));
    expect(screen.getByRole("menu", { name: "Permission mode options" }).getAttribute("data-preferred-side"))
      .toBe("bottom");
  });

  it("hides effort and permission controls when the Harness does not expose a choice", () => {
    const catalog = fixedHermesCatalogFixture();
    const selection = createCanonicalComposerSelection(catalog)!;
    render(
      <SharedChatComposer
        value=""
        onChange={() => undefined}
        onSubmit={() => undefined}
        busy={false}
        catalog={catalog}
        selection={selection}
        onSelectionChange={() => undefined}
        instanceLocked={false}
      />,
    );

    expect(screen.queryByRole("button", { name: "Reasoning effort" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Permission mode" })).toBeNull();
  });

  it("labels a system-harness model with its actual model provider", () => {
    const catalog = fixedHermesCatalogFixture();
    const selection = createCanonicalComposerSelection(catalog)!;
    render(
      <SharedChatComposer
        value=""
        onChange={() => undefined}
        onSubmit={() => undefined}
        busy={false}
        catalog={catalog}
        selection={selection}
        onSelectionChange={() => undefined}
        instanceLocked={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    const model = screen.getByRole("option", { name: /gpt-5.3-codex-spark/ });

    expect(model.textContent).toContain("OpenAI Codex");
    expect(model.textContent).toContain("Hermes");
    expect(model.querySelector('[data-provider-glyph="hermes"]')).toBeTruthy();
  });

  it("hides models that are not available from an otherwise available system harness", () => {
    const catalog = fixedHermesCatalogFixture();
    catalog.instances[0]!.models.push({
      id: "anthropic:claude-opus-4-6",
      displayName: "claude-opus-4.6",
      availability: "auth_required",
      capabilities: ["tools"],
      supportsVision: false,
      supportsToolUse: true,
    });
    const selection = createCanonicalComposerSelection(catalog)!;
    render(
      <SharedChatComposer
        value=""
        onChange={() => undefined}
        onSubmit={() => undefined}
        busy={false}
        catalog={catalog}
        selection={selection}
        onSelectionChange={() => undefined}
        instanceLocked={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));

    expect(screen.getByRole("option", { name: /gpt-5.3-codex-spark/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /claude-opus-4.6/ })).toBeNull();
  });

  it("searches models and switches Provider Instance before the first Turn", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(screen.getByRole("button", { name: "Claude — Personal agent, Available" }));
    expect(screen.getByRole("option", { name: /Claude Opus 4.6/ })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search models and connections" }), {
      target: { value: "opus" },
    });
    fireEvent.click(screen.getByRole("option", { name: /Claude Opus 4.6/ }));

    expect(screen.getByRole("button", { name: "Choose model and provider" }).textContent)
      .toContain("Claude Opus 4.6");
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
  });

  it("keeps unauthenticated harness setup discoverable inside the selector", () => {
    const onProviderSetup = vi.fn();
    render(<Harness onProviderSetup={onProviderSetup} />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(screen.getByRole("button", { name: "OpenCode agent, Authentication required" }));
    expect(screen.getByText("Authentication required")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect OpenCode" }));
    expect(onProviderSetup).toHaveBeenCalledWith("opencode_default", "opencode_connect");
  });

  it("offers system harness configuration and closes the catalog before navigation", () => {
    const onProviderSetup = vi.fn();
    render(<Harness onProviderSetup={onProviderSetup} />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(screen.getByRole("button", { name: "Hermes agent, Unavailable" }));
    fireEvent.click(screen.getByRole("button", { name: "Configure Hermes" }));

    expect(onProviderSetup).toHaveBeenCalledWith("hermes_default", "hermes_settings");
    expect(screen.queryByRole("listbox", { name: "Models and connections" })).toBeNull();
  });

  it("keeps unavailable agents in the provider rail instead of mixing them with model choices", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    expect(screen.getAllByRole("option").every((option) => !option.textContent?.includes("OpenCode"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "OpenCode agent, Authentication required" }));
    expect(screen.getByRole("button", { name: "Connect OpenCode" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hermes agent, Unavailable" }));
    expect(screen.getByRole("button", { name: "Configure Hermes" })).toBeTruthy();
  });

  it("keeps model selection available but explains the locked Instance", () => {
    const onNewChat = vi.fn();
    render(<Harness locked onNewChat={onNewChat} />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    expect(screen.getByText("This chat keeps its agent. Start a new chat to switch.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Claude — Personal agent, Available" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("option", { name: /GPT-5.6-Terra/ }));
    expect(screen.getByRole("button", { name: "Choose model and provider" }).textContent)
      .toContain("GPT-5.6-Terra");

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(onNewChat).toHaveBeenCalledOnce();
  });

  it("keeps unavailable harness setup reachable after the Instance locks", () => {
    const onProviderSetup = vi.fn();
    render(<Harness locked onProviderSetup={onProviderSetup} />);

    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    fireEvent.click(screen.getByRole("button", { name: "OpenCode agent, Authentication required" }));
    expect(screen.getByText("Authentication required")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Connect OpenCode" }));

    expect(onProviderSetup).toHaveBeenCalledWith("opencode_default", "opencode_connect");
    expect(screen.getByRole("button", { name: "Choose model and provider" }).textContent)
      .toContain("GPT-5.6-Sol");
  });

  it("turns a selected slash entry into an inline invocation token without an X control", async () => {
    render(<Harness initialValue="/" />);
    const input = screen.getByLabelText("Message chat");

    const menu = screen.getByRole("listbox", { name: "Skills and commands" });
    expect(menu).toBeTruthy();
    const review = screen.getByRole("option", { name: /Review/ });
    expect(review.querySelector('[data-slot="skill-command-icon"]')).toBeTruthy();
    expect(review.querySelector('[data-slot="skill-command-name"]')?.className)
      .toContain("whitespace-nowrap");
    fireEvent.click(review);
    await waitFor(() => expect(input.textContent).toBe("/review "));
    const token = await screen.findByTestId("composer-reference-token-skill-review");
    expect(token.textContent).toContain("/review");
    expect(token.querySelector('[data-slot="composer-reference-token-icon"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove skill /review" })).toBeNull();
  });

  it("removes an inline invocation token with Backspace at its trailing edge", async () => {
    render(<Harness
      initialValue="/review "
      initialReferenceTokens={[{
        type: "invocation",
        label: "Review",
        invocation: { kind: "skill", descriptorId: "review", invocation: "/review" },
      }]}
    />);

    const input = screen.getByRole("textbox", { name: "Message chat" });
    const token = screen.getByTestId("composer-reference-token-skill-review");
    const decorator = token.closest('[data-lexical-decorator="true"]');
    expect(decorator).toBeTruthy();

    const range = document.createRange();
    range.setStartAfter(decorator!);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.keyDown(input, { key: "Backspace", code: "Backspace" });

    await waitFor(() => expect(screen.queryByTestId("composer-reference-token-skill-review")).toBeNull());
  });

  it("moves the caret across inline tokens with the arrow keys", async () => {
    render(<Harness
      initialValue="A /review B"
      initialReferenceTokens={[{
        type: "invocation",
        label: "Review",
        invocation: { kind: "skill", descriptorId: "review", invocation: "/review" },
      }]}
    />);

    const input = screen.getByRole("textbox", { name: "Message chat" });
    const decorator = screen.getByTestId("composer-reference-token-skill-review")
      .closest('[data-lexical-decorator="true"]');
    expect(decorator).toBeTruthy();

    const range = document.createRange();
    range.setStartAfter(decorator!);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent(document, new Event("selectionchange"));

    fireEvent.keyDown(input, { key: "ArrowLeft", code: "ArrowLeft" });
    await insertSharedComposerTextAtSelection(input, "X");

    await waitFor(() => expect(input.textContent).toBe("A X/review B"));
  });

  it("preserves arbitrary text, resource, and skill order inside one editable prompt", () => {
    render(<Harness
      initialValue="Inspect [src/index.ts](src-index) with /review please"
      initialReferenceTokens={[
        { type: "resource", resource: { kind: "file", id: "src-index", label: "src/index.ts" } },
        {
          type: "invocation",
          label: "Review",
          invocation: { kind: "skill", descriptorId: "review", invocation: "/review" },
        },
      ]}
    />);

    const promptFlow = screen.getByRole("textbox", { name: "Message chat" });
    const skill = screen.getByTestId("composer-reference-token-skill-review");
    const resource = screen.getByTestId("composer-reference-token-file-src-index");

    expect(promptFlow).toBeTruthy();
    expect(promptFlow?.contains(skill)).toBe(true);
    expect(promptFlow?.contains(resource)).toBe(true);
    expect(promptFlow.textContent).toBe("Inspect src/index.ts with /review please");
    expect(resource.compareDocumentPosition(skill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(resource.className).not.toContain("border");
    expect(skill.className).not.toContain("border");
    expect(resource.className).toContain("text-md");
    expect(skill.className).toContain("text-md");
    expect(resource.className).toContain("align-baseline");
    expect(skill.className).toContain("align-baseline");
    expect(resource.className).not.toContain("align-[-0.08em]");
    expect(skill.className).not.toContain("align-[-0.08em]");
    expect(resource.className).not.toContain("text-[0.92em]");
    expect(screen.queryByRole("button", { name: "Remove file src/index.ts" })).toBeNull();
    expect(resource.querySelector('[data-file-kind="code"]')).toBeTruthy();
    expect(screen.queryByText("How can I help you today?")).toBeNull();
    expect(document.querySelector('[data-slot="composer-context-row"]')).toBeNull();

    expect(promptFlow.className).toContain("border-0");
    expect(promptFlow.className).toContain("ring-0");
    expect(promptFlow.className).toContain("pt-1");
  });

  it("aligns the empty placeholder with the editable prompt baseline", () => {
    const { container } = render(<Harness />);
    const prompt = screen.getByRole("textbox", { name: "Message chat" });
    const placeholder = container.querySelector<HTMLElement>('[data-slot="prompt-input-placeholder"]');

    expect(prompt.className).toContain("pt-1");
    expect(prompt.className).toContain("text-[14px]");
    expect(prompt.className).toContain("leading-[20px]");
    expect(placeholder?.className).toContain("top-1");
    expect(placeholder?.className).toContain("text-[14px]");
    expect(placeholder?.className).toContain("font-medium");
    expect(placeholder?.className).toContain("leading-[20px]");
    expect(placeholder?.className).not.toContain("top-4");
  });

  it("copies visible token text and restores structured tokens when pasted back", async () => {
    const first = render(<Harness
      initialValue="Use /review on [src/index.ts](src-index) now"
      initialReferenceTokens={[
        {
          type: "invocation",
          label: "Review",
          invocation: { kind: "skill", descriptorId: "review", invocation: "/review" },
        },
        { type: "resource", resource: { kind: "file", id: "src-index", label: "src/index.ts" } },
      ]}
    />);
    const input = screen.getByRole("textbox", { name: "Message chat" });
    const clipboard = new Map<string, string>();
    const setData = vi.fn((type: string, value: string) => clipboard.set(type, value));

    fireEvent.keyDown(input, { key: "a", code: "KeyA", ctrlKey: true });
    fireEvent.copy(input, { clipboardData: { setData } });

    await waitFor(() => expect(setData).toHaveBeenCalledWith(
      "text/plain",
      "Use /review on src/index.ts now",
    ));
    expect(clipboard.get("application/x-matrix-chat-composer+json")).toBeTruthy();
    expect(screen.getByTestId("composer-reference-token-skill-review").className)
      .toContain("select-text");
    expect(screen.getByTestId("composer-reference-token-file-src-index").className)
      .toContain("select-text");

    first.unmount();
    render(<Harness initialValue="" />);
    const target = screen.getByRole("textbox", { name: "Message chat" });
    fireEvent.paste(target, {
      clipboardData: { getData: (type: string) => clipboard.get(type) ?? "" },
    });

    await waitFor(() => expect(target.textContent).toBe("Use /review on src/index.ts now"));
    expect(screen.getByTestId("composer-reference-token-skill-review")).toBeTruthy();
    expect(screen.getByTestId("composer-reference-token-file-src-index")).toBeTruthy();
  });

  it("selects and preserves one structured token when it is double-clicked and copied", async () => {
    const first = render(<Harness
      initialValue="Inspect [src/index.ts](src-index)"
      initialReferenceTokens={[
        { type: "resource", resource: { kind: "file", id: "src-index", label: "src/index.ts" } },
      ]}
    />);

    const token = screen.getByTestId("composer-reference-token-file-src-index");
    fireEvent.doubleClick(token);
    await waitFor(() => expect(token.getAttribute("data-selected")).toBe("true"));

    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message chat" }), {
      key: "c",
      code: "KeyC",
      metaKey: true,
    });
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("src/index.ts"));
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");

    const clipboard = new Map<string, string>();
    const setData = vi.fn((type: string, value: string) => clipboard.set(type, value));
    fireEvent.copy(screen.getByRole("textbox", { name: "Message chat" }), {
      clipboardData: { setData },
    });

    await waitFor(() => expect(setData).toHaveBeenCalledWith("text/plain", "src/index.ts"));
    expect(clipboard.get("application/x-matrix-chat-composer+json")).toBeTruthy();

    first.unmount();
    render(<Harness initialValue="" />);
    const target = screen.getByRole("textbox", { name: "Message chat" });
    fireEvent.paste(target, {
      clipboardData: { getData: (type: string) => type === "text/plain" ? "src/index.ts" : "" },
    });

    await waitFor(() => expect(target.textContent).toBe("src/index.ts"));
    expect(screen.getByTestId("composer-reference-token-file-src-index")).toBeTruthy();
  });

  it("renders distinct T3-style file type glyphs for TypeScript and JSON references", () => {
    render(<Harness
      initialValue="Compare [apps/weather/src/main.tsx](tsx-file) and [apps/weather/tsconfig.json](json-file)"
      initialReferenceTokens={[
        { type: "resource", resource: { kind: "file", id: "tsx-file", label: "apps/weather/src/main.tsx" } },
        { type: "resource", resource: { kind: "file", id: "json-file", label: "apps/weather/tsconfig.json" } },
      ]}
    />);

    const tsxToken = screen.getByTestId("composer-reference-token-file-tsx-file");
    const jsonToken = screen.getByTestId("composer-reference-token-file-json-file");
    expect(tsxToken.querySelector('[data-file-icon-token="typescript"]')).toBeTruthy();
    expect(jsonToken.querySelector('[data-file-icon-token="json"]')).toBeTruthy();
  });

  it("submits selected invocations and resources as structured agent-readable context", () => {
    const onSubmit = vi.fn();
    render(<Harness
      onSubmit={onSubmit}
      initialValue="/review Inspect [src/index.ts](src-index)"
      initialReferenceTokens={[
        {
          type: "invocation",
          label: "Review",
          invocation: { kind: "skill", descriptorId: "review", invocation: "/review" },
        },
        { type: "resource", resource: { kind: "file", id: "src-index", label: "src/index.ts" } },
      ]}
    />);
    const input = screen.getByLabelText("Message chat");

    expect(input.textContent).toBe("/review Inspect src/index.ts");
    expect(screen.getByTestId("composer-reference-token-file-src-index").textContent)
      .toContain("src/index.ts");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith({
      text: "/review Inspect [src/index.ts](src-index)",
      agentPrompt: "/review Inspect [src/index.ts](src-index)",
      invocations: [{ kind: "skill", descriptorId: "review", invocation: "/review" }],
      resources: [{ kind: "file", id: "src-index", label: "src/index.ts" }],
    });
  });

  it("searches workspace files and folders for @ mentions", async () => {
    const resourceSearch = vi.fn(async (query: string) => query === "read"
      ? [{ kind: "file" as const, id: "readme", label: "README.md" }]
      : []);
    render(<Harness resourceSearch={resourceSearch} initialValue="Inspect @read" />);
    const input = screen.getByLabelText("Message chat");

    await waitFor(() => expect(resourceSearch).toHaveBeenCalledWith("read"));
    fireEvent.click(await screen.findByRole("option", { name: /README.md/ }));
    await waitFor(() => expect(input.textContent).toBe("Inspect README.md "));
    expect(screen.getByTestId("composer-reference-token-file-readme").textContent)
      .toContain("README.md");
  });

  it("browses workspace files and folders immediately when @ opens", async () => {
    const resourceSearch = vi.fn(async (query: string) => query === ""
      ? [{ kind: "file" as const, id: "readme", label: "README.md" }]
      : []);
    render(<Harness resourceSearch={resourceSearch} initialValue="@" />);
    const input = screen.getByLabelText("Message chat");

    await waitFor(() => expect(resourceSearch).toHaveBeenCalledWith(""));
    const readme = await screen.findByRole("option", { name: /README.md/ });
    expect(readme.querySelector('[data-file-kind="document"]')).toBeTruthy();
  });

  it("navigates slash suggestions with arrows and Enter", async () => {
    render(<Harness initialValue="/" />);
    const input = screen.getByLabelText("Message chat");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(input.textContent).toBe("/status "));
    expect(screen.getByTestId("composer-reference-token-command-status").textContent)
      .toContain("/status");
  });

  it("does not submit while an @ suggestion search is still resolving", async () => {
    let resolveSearch!: (resources: Array<{ kind: "file"; id: string; label: string }>) => void;
    const resourceSearch = vi.fn(() => new Promise<Array<{ kind: "file"; id: string; label: string }>>((resolve) => {
      resolveSearch = resolve;
    }));
    const onSubmit = vi.fn();
    render(<Harness resourceSearch={resourceSearch} initialValue="@read" onSubmit={onSubmit} onAttach={null} />);
    const input = screen.getByLabelText("Message chat");

    await waitFor(() => expect(resourceSearch).toHaveBeenCalledWith("read"));
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSubmit).not.toHaveBeenCalled();
    resolveSearch([{ kind: "file", id: "readme", label: "README.md" }]);
    await screen.findByRole("option", { name: /README.md/ });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input.textContent).toBe("README.md "));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("navigates the model picker from its search field", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
    const search = screen.getByRole("searchbox", { name: "Search models and connections" });

    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("option", { name: /GPT-5.6-Sol/ }));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("option", { name: /GPT-5.6-Terra/ }));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });

    expect(screen.getByRole("button", { name: "Choose model and provider" }).textContent)
      .toContain("GPT-5.6-Terra");
  });
});


it("keeps drive drafts unsent on unsupported routes and submits typed context only on an available drive route",async()=>{
 const catalog=catalogFixture(),instance=catalog.instances.find(item=>item.id==="claude_personal")!;
 const ref={kind:"organization_drive" as const,id:"00000000-0000-4000-8000-000000000001",label:"Authority",drive:{kind:"drive" as const,organizationId:"org_company",scopeId:"00000000-0000-4000-8000-000000000001"}};
 const onSubmit=vi.fn();const draft=chatAgentComposerDraft({id:1,text:"Summarize the plan",resources:[ref]});
 const props={value:draft.text,onChange:vi.fn(),referenceTokens:draft.referenceTokens,onSubmit,busy:false,catalog,selection:createCanonicalComposerSelection(catalog,"claude_personal"),onSelectionChange:vi.fn(),instanceLocked:false};
 const view=render(<SharedChatComposer {...props}/>);
 expect((screen.getByRole("button",{name:"Send"}) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.keyDown(screen.getByRole("textbox",{name:"Message chat"}),{key:"Enter"});expect(onSubmit).not.toHaveBeenCalled();
 const ready={...catalog,instances:catalog.instances.map(item=>item===instance?{...item,supports:{...item.supports,resources:["organization_drive" as const]}}:item)};
 view.rerender(<SharedChatComposer {...props} catalog={ready}/>);
 expect((screen.getByRole("button",{name:"Send"}) as HTMLButtonElement).disabled).toBe(false);
 fireEvent.click(screen.getByRole("button",{name:"Send"}));expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({text:draft.text,resources:[ref]}));
 cleanup();
});

it("fulfills a draft focus request once the composer becomes editable, without refocusing a consumed request", async () => {
 const catalog = catalogFixture();
 const props = {value:"", onChange:vi.fn(), onSubmit:vi.fn(), busy:false, catalog,
  selection:createCanonicalComposerSelection(catalog,"claude_personal"), onSelectionChange:vi.fn(), instanceLocked:false, focusRequestId:42};
 const view = render(<><button>Other focus</button><SharedChatComposer {...props} disabled /></>);
 const other = screen.getByRole('button',{name:'Other focus'});
 fireEvent.click(other); other.focus();
 view.rerender(<><button>Other focus</button><SharedChatComposer {...props} disabled={false}/></>);
 const editor = screen.getByRole('textbox');
 await waitFor(() => expect(document.activeElement).toBe(editor));
 other.focus();
 view.rerender(<><button>Other focus</button><SharedChatComposer {...props} disabled/></>);
 view.rerender(<><button>Other focus</button><SharedChatComposer {...props} disabled={false}/></>);
 expect(document.activeElement).toBe(other);
});

it.each(['none','control','blank'])('restores request-owned focus after a later loading blur unless the user acted elsewhere (action=%s)', async action => {
 const catalog=catalogFixture(); const props={value:"",onChange:vi.fn(),onSubmit:vi.fn(),busy:false,catalog,selection:createCanonicalComposerSelection(catalog,"claude_personal"),onSelectionChange:vi.fn(),instanceLocked:false,focusRequestId:77};
 const view=render(<><button>Another control</button><SharedChatComposer {...props}/></>);
 const editor=screen.getByRole('textbox'); await waitFor(() => expect(document.activeElement).toBe(editor));
 view.rerender(<><button>Another control</button><SharedChatComposer {...props} disabled/></>);
 // Chromium blurs a focused contenteditable when its loading gate disables it.
 editor.blur();
 const other=screen.getByRole('button',{name:'Another control'});
 if(action === "control") other.focus();
 if(action === "blank") fireEvent.pointerDown(document.body);
 view.rerender(<><button>Another control</button><SharedChatComposer {...props} disabled={false}/></>);
 await waitFor(() => expect(document.activeElement).toBe(action === "control" ? other : action === "blank" ? document.body : editor));
});

it('waits for the committed editable DOM before consuming focus when the browser rejects disabled roots', async () => {
 const nativeFocus=HTMLElement.prototype.focus;
 const focus=vi.spyOn(HTMLElement.prototype,'focus').mockImplementation(function(this:HTMLElement, options?:FocusOptions) {
  if(this.getAttribute('role')==='textbox' && this.getAttribute('contenteditable')!=='true') {return;}
  nativeFocus.call(this,options);
 });
 try {
  const catalog=catalogFixture(); const props={value:"",onChange:vi.fn(),onSubmit:vi.fn(),busy:false,catalog,selection:createCanonicalComposerSelection(catalog,"claude_personal"),onSelectionChange:vi.fn(),instanceLocked:false,focusRequestId:91};
  const view=render(<SharedChatComposer {...props} disabled/>);
  view.rerender(<SharedChatComposer {...props} disabled={false}/>);
  const editor=screen.getByRole('textbox');
  await waitFor(() => expect(editor.getAttribute('contenteditable')).toBe('true'));
  await waitFor(() => expect(document.activeElement).toBe(editor));
 } finally {focus.mockRestore();}
});

it("reopens narrow permission settings after closing the previous request", async () => {
  const measure = vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(function(this: HTMLElement) {
    return (this.closest('[data-slot="composer-secondary-controls"]') ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
  });
  try {
    const view = render(<Harness permissionModeRequest={1}/>);
    await screen.findByRole("dialog", { name: "Chat settings" });
    fireEvent.click(screen.getByRole("button", { name: "Chat settings" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Chat settings" })).toBeNull());
    view.rerender(<Harness permissionModeRequest={2}/>);
    await screen.findByRole("dialog", { name: "Chat settings" });
  } finally { measure.mockRestore(); cleanup(); }
});
it("exposes Attach files for a recipe Bot using shared capabilities while its private adapter stays out of the picker", () => {
  const onAttach = vi.fn();
  render(<SharedChatComposer value="" onChange={vi.fn()} onSubmit={vi.fn()} catalog={catalogFixture()}
    selection={{ instanceId: "matrix_bot_default", model: "auto", options: [], interactionMode: "default", permissionMode: "default" }} onSelectionChange={vi.fn()} instanceLocked={false}
    automaticRouting attachmentsEnabled onAttach={onAttach}/>);
  fireEvent.click(screen.getByRole("button", { name: "Attach files" })); expect(onAttach).toHaveBeenCalledOnce();
});
