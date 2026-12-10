// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChannelChatHeader } from "../../../packages/ui/src/messaging/ChannelChatHeader.js";

afterEach(cleanup);

describe("C6 Chat channel origin", () => {
  it.each([
    ["whatsapp", "+49 •••• 2210", "WhatsApp"],
    ["telegram", "@northwind", "Telegram"],
  ] as const)("identifies a verified %s chat and its linked account", (channel, maskedSender, name) => {
    render(<ChannelChatHeader enabled origin={{ channel, maskedSender }} linked />);
    const title = screen.getByText(`Chat · via ${name} ${maskedSender}`);
    expect(title).toBeVisible();
    expect(title.closest(".ph-no-capture")).toContainElement(title);
    expect(screen.getByText("Linked")).toBeVisible();
  });

  it.each([false, null])("keeps the existing Chat header when the flag is %s", enabled => {
    const { container } = render(<ChannelChatHeader enabled={enabled} origin={{ channel: "telegram", maskedSender: "@northwind" }} linked />);
    expect(container).toBeEmptyDOMElement();
  });

  it("omits a badge for an unlinked chat while keeping the historical channel", () => {
    render(<ChannelChatHeader enabled origin={{ channel: "whatsapp", maskedSender: null }} />);
    expect(screen.getByText("Chat · via WhatsApp")).toBeVisible();
    expect(screen.queryByText("Linked")).toBeNull();
  });

  it.each([
    { channel: "whatsapp", maskedSender: "+4912345672210" },
    { channel: "telegram", maskedSender: "99238732123" },
    { channel: "telegram", maskedSender: "@northwind", sender: "99238732123" },
    null,
  ])("rejects absent or unsafe metadata before rendering the header", origin => {
    const { container } = render(<ChannelChatHeader enabled origin={origin} linked />);
    expect(container).toBeEmptyDOMElement();
  });
});
