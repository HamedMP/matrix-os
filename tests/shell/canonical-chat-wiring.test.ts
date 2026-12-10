import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("Canvas and web desktop canonical Chat wiring", () => {
  it("provides one canonical Chat state to every shared shell renderer", () => {
    const shellHome = readFileSync(join(process.cwd(), "shell/src/components/ShellHome.tsx"), "utf8");
    const canonicalState = readFileSync(join(process.cwd(), "shell/src/hooks/useCanonicalChatState.ts"), "utf8");
    const turnAdmission = readFileSync(join(process.cwd(), "shell/src/hooks/canonical-chat-turn-admission.ts"), "utf8");
    const providerState = readFileSync(join(process.cwd(), "shell/src/components/chat-app-provider-setup.tsx"), "utf8");
    const composerControls = readFileSync(join(process.cwd(), "shell/src/components/chat/WebChatComposerControls.tsx"), "utf8");
    const desktop = readFileSync(join(process.cwd(), "shell/src/components/Desktop.tsx"), "utf8");
    const mobile = readFileSync(join(process.cwd(), "shell/src/components/mobile/MobileShell.tsx"), "utf8");
    const sharedChat = readFileSync(join(process.cwd(), "shell/src/components/chat/ShellChatCollaboration.tsx"), "utf8");
    const sharedTerminal = readFileSync(join(process.cwd(), "shell/src/components/terminal/ShellSharedTerminal.tsx"), "utf8");
    const userButton = readFileSync(join(process.cwd(), "shell/src/components/UserButton.tsx"), "utf8");
    const providerChoices = readFileSync(join(process.cwd(), "packages/ui/src/compact-chat-provider-choices.tsx"), "utf8");

    expect(shellHome).toContain("const chatCollaborationView = terminalCollaborationView ? undefined : initialCollaborationView");
    expect(shellHome).toMatch(/useCanonicalChatState\(\{\s*initialDraft: recipePrompt,\s*initialCollaborationView: chatCollaborationView,\s*navigationScope:/);
    expect(shellHome).toContain("navigationGeneration: sessionId");
    expect(shellHome).not.toContain("useChatState()");
    // Web Mobile draws Chat through one wiring, shared by the classic launcher and the Studio v2 shell.
    const mobileChat = readFileSync(join(process.cwd(), "shell/src/components/mobile/MobileChatApp.tsx"), "utf8");
    expect(mobile).toContain("<MobileChatApp visible={visible} onOpenSharedApp={onOpenSharedApp} />");
    expect(mobileChat).toContain("collaborationView={chat.collaborationView}");
    expect(mobileChat).toContain("onOpenSharedChat={chat.openSharedChat}");
    expect(userButton).toContain("showSharedWithMe={!isMobile}");
    expect(canonicalState).toContain("admitShellChatTurn({");
    expect(turnAdmission).toContain("options.client.admitTurn(");
    expect(canonicalState).toContain("client.uploadAttachment(");
    expect(canonicalState).toContain("activeChatId && detailRef.current?.record.chat.id !== activeChatId");
    expect(canonicalState).not.toContain('type: "message"');
    expect(providerState).toMatch(/import\s*\{[^}]*\bcanonicalChatProviderCatalogPath\b[^}]*\}\s*from "@matrix-os\/ui";/);
    expect(providerState).toContain("canonicalChatProviderCatalogPath(forceRefresh)");
    // Keep authority invalidation and the forced refresh wired together while allowing
    // independent recovery bookkeeping, such as resetting the observation retry budget.
    const settingsChangeHandler = providerState.match(/const onSettingsChange = \(\) => \{([\s\S]*?)\n    \};/)?.[1];
    expect(settingsChangeHandler).toMatch(/authorityGeneration \+= 1;\s*authoritySuspended = true;\s*setHasTrustedCatalog\(false\);\s*void refresh\(true\);/);
    expect(providerState).toContain("window.addEventListener(PROVIDER_SETTINGS_CHANGED_EVENT, onSettingsChange)");
    expect(providerState).not.toContain("/api/ai/providers");
    // The setup action used to be invoked from an inline arrow in the shell component. It is now
    // handed to the shared composer model picker, which invokes it, so assert both halves. A mixed-funding
    // category can be available while the selected source needs recovery: its own setup actions
    // must receive that source, rather than the category's available representative instance.
    expect(composerControls).toContain("onSetupAction={onSetupAction}");
    expect(providerChoices).toContain("recoveryInstance.setupActions.map");
    expect(providerChoices).toContain("onSetupAction(recoveryInstance, action)");
    expect(providerChoices).not.toContain("onSetupAction(activeInstance, action)");
    expect(desktop).toContain("OPEN_PROVIDER_SETTINGS_EVENT");
    expect(desktop).toContain("OPEN_PROVIDER_TERMINAL_EVENT");
    expect(shellHome).toContain('terminalCollaborationView ? "__terminal__"');
    expect(desktop).not.toContain("__terminal__:shared:");
    expect(mobile).not.toContain("__terminal__:shared:");
    expect(sharedChat).toContain("SHELL_Z_INDEX.appDialog");
    expect(sharedChat).toContain("SHELL_Z_INDEX.popover");
    expect(sharedTerminal).toContain("SHELL_Z_INDEX.appDialog");
    expect(sharedTerminal).toContain("SHELL_Z_INDEX.popover");
  });
});
