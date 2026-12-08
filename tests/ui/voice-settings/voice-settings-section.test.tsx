// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { DEFAULT_VOICE_PREFERENCES, type VoicePreferences } from "@matrix-os/contracts/voice-preferences";
import { VoiceSettingsSection } from "../../../packages/ui/src/voice-settings/VoiceSettingsSection";
import type { VoicePreferencesClient } from "../../../packages/ui/src/voice-settings/preferences-client";

afterEach(cleanup);

function client(overrides: Partial<VoicePreferencesClient> = {}) {
  const value = {
    get: vi.fn(async () => DEFAULT_VOICE_PREFERENCES),
    update: vi.fn(async (patch, revision): ReturnType<VoicePreferencesClient["update"]> => ({ status: "saved", preferences: { ...DEFAULT_VOICE_PREFERENCES, ...patch, voice: { ...DEFAULT_VOICE_PREFERENCES.voice, ...patch.voice }, privacy: { ...DEFAULT_VOICE_PREFERENCES.privacy, ...patch.privacy }, talk: { ...DEFAULT_VOICE_PREFERENCES.talk, ...patch.talk }, revision: revision + 1 } as VoicePreferences })),
    ...overrides,
  };
  return value as typeof value & VoicePreferencesClient;
}

describe("VoiceSettingsSection", () => {
  it("shows every 24.5 section, with the Web parity exceptions explained", async () => {
    render(<VoiceSettingsSection client={client()} platform="mac" surface="web" />);
    for (const title of ["Talk mode", "Voice and persona", "Dictation", "Speech model", "Microphone", "Privacy"]) {
      expect(await screen.findByRole("region", { name: title })).toBeInTheDocument();
    }
    expect(screen.getByRole("switch", { name: "Keep audio on this computer" })).toBeDisabled();
    expect(screen.getAllByText("On-device speech needs the Matrix desktop app.").length).toBeGreaterThan(0);
    expect(screen.getByRole("switch", { name: "System-wide talk" })).toBeDisabled();
    expect(screen.getByText("Later")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "On this computer" })).toBeDisabled();
  });

  it("holds the Dictation controls until dictation anywhere ships, and says so", async () => {
    render(<VoiceSettingsSection client={client()} platform="mac" surface="web" />);
    expect(await screen.findByRole("switch", { name: "Dictation" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Hold" })).toBeDisabled();
    expect(screen.getByText(/Dictation in any field is coming/)).toBeInTheDocument();
  });

  it("applies a toggle at once and saves it with the revision", async () => {
    const api = client();
    render(<VoiceSettingsSection client={api} platform="mac" surface="electron" />);
    const captions = await screen.findByRole("switch", { name: "Captions" });
    fireEvent.click(captions);
    expect(captions).toHaveAttribute("aria-checked", "false");
    await waitFor(() => expect(api.update).toHaveBeenCalledWith({ voice: { captions: false } }, 0, expect.anything()));
  });

  it("keeps the owner's value on a 409 and offers Use mine / Use theirs", async () => {
    const theirs = { ...DEFAULT_VOICE_PREFERENCES, revision: 3, talk: { ...DEFAULT_VOICE_PREFERENCES.talk, interruptBySpeaking: true } };
    const api = client({ update: vi.fn(async () => ({ status: "conflict" as const, current: theirs })) });
    render(<VoiceSettingsSection client={api} platform="other" surface="web" />);
    const interrupt = await screen.findByRole("switch", { name: "Interrupt by speaking" });
    fireEvent.click(interrupt);
    expect(await screen.findByText("Changed on another device.")).toBeInTheDocument();
    expect(interrupt).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(screen.getByRole("switch", { name: "Interrupt by speaking" })).toHaveAttribute("aria-checked", "true");
  });

  it("disables speaking speed with a reason when the voice cannot change pace", async () => {
    render(<VoiceSettingsSection client={client()} platform="mac" surface="web" supportsSpeed={false} />);
    expect(await screen.findByText("This voice speaks at its own pace for now.")).toBeInTheDocument();
  });

  it("says so when settings cannot load", async () => {
    render(<VoiceSettingsSection client={client({ get: vi.fn(async () => { throw new Error("down"); }) })} platform="mac" surface="web" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Voice settings are unavailable right now.");
  });
});
