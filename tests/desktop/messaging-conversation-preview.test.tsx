// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopStudioGalleryGate } from "@desktop/renderer/src/features/studio/StudioGallery";

const flags = vi.hoisted(() => ({ studio: true, messaging: true }));
vi.mock("@desktop/renderer/src/features/studio/use-desktop-studio-flags", () => ({
  useDesktopStudioGate: () => flags.studio,
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_messaging" && flags.messaging,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  history.replaceState(null, "", "/");
  flags.studio = true;
  flags.messaging = true;
});

it("keeps the reminder, voice transcription and reply together in both sample channel chats", () => {
  vi.stubEnv("DEV", true);
  history.replaceState(null, "", "/#studio-gallery");
  render(<DesktopStudioGalleryGate />);

  const preview = within(screen.getByRole("region", { name: "Messaging conversations" }));
  const whatsapp = preview.getByText("Chat · via WhatsApp +49 •••• 2210");
  expect(whatsapp.closest(".ph-no-capture")).toBeTruthy();
  expect(preview.getByText("Linked")).toBeTruthy();
  const transcription = "Voice note (0:07): “Yes, and ask him to bring the Q4 numbers.”";
  const replyText = "Done, I sent it. Also: 18 invoices filed, 2 need your OK.";
  const reminder = preview.getByText(/Reminder: your 15:00 with Theo/);
  const voice = preview.getByText(transcription);
  const reply = preview.getByText(replyText);
  expect(reminder.compareDocumentPosition(voice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(voice.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(preview.getAllByText("Opus 5 · 14s")).toHaveLength(2);

  fireEvent.click(preview.getByRole("tab", { name: "Telegram" }));
  const telegram = preview.getByText("Chat · via Telegram @northwind");
  expect(telegram.closest(".ph-no-capture")).toBeTruthy();
  expect(preview.getByText("Linked")).toBeTruthy();
  expect(preview.queryByText("Chat · via WhatsApp +49 •••• 2210")).toBeNull();
  expect(preview.getByText(transcription)).toBeTruthy();
  expect(preview.getByText(replyText)).toBeTruthy();
});

it.each([
  ["packaged build", false, true, true, "/#studio-gallery"],
  ["Messaging flag off", true, true, false, "/#studio-gallery"],
  ["Studio flag off", true, false, true, "/#studio-gallery"],
  ["regular Desktop", true, true, true, "/"],
] as const)("keeps sample conversations hidden on %s", (_label, dev, studio, messaging, url) => {
  vi.stubEnv("DEV", dev);
  flags.studio = studio;
  flags.messaging = messaging;
  history.replaceState(null, "", url);
  render(<DesktopStudioGalleryGate />);
  expect(screen.queryByRole("region", { name: "Messaging conversations" })).toBeNull();
});
