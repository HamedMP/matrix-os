import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttachmentChip } from "./components/attachment";
import { Composer } from "./components/chat";

// People attach files to a chat message: they must see each file, whether it is still uploading or
// failed, remove it, and send with files alone. A regression in any of these shows here.
describe("AttachmentChip", () => {
  it("names the file and offers removal", () => {
    const html = renderToStaticMarkup(createElement(AttachmentChip, { name: "reconnect.log", meta: "48 KB", onRemove: () => undefined }));
    expect(html).toContain("reconnect.log");
    expect(html).toContain("48 KB");
    expect(html).toContain('aria-label="Remove reconnect.log"');
  });

  it("says Failed instead of the size when the upload failed", () => {
    const html = renderToStaticMarkup(createElement(AttachmentChip, { name: "a.csv", meta: "88 KB", state: "failed" }));
    expect(html).toContain("Failed");
    expect(html).not.toContain("88 KB");
    expect(html).toContain('data-state="failed"');
  });
});

describe("Composer with attachments", () => {
  const render = (canSendEmpty: boolean) => renderToStaticMarkup(createElement(Composer, {
    value: "", onChange: () => undefined, onSend: () => undefined, canSendEmpty,
    attachments: createElement(AttachmentChip, { name: "screenshot.png", image: true }),
  }));

  it("draws the files above the text", () => {
    const html = render(true);
    expect(html.indexOf("screenshot.png")).toBeLessThan(html.indexOf("<textarea"));
  });

  it("enables Send with files and no text only when allowed", () => {
    expect(render(true)).toMatch(/aria-label="Send"(?![^>]*disabled)/);
    expect(render(false)).toMatch(/aria-label="Send" disabled/);
  });
});
