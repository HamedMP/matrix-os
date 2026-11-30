import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { matrixBootCopyStyles } from "../../packages/brand/src/boot-screen.js";
import { getVpsBootPage } from "../../packages/platform/src/auth-pages.js";

describe("platform Figma boot screen", () => {
  it.each(["provisioning", "starting", "recovering"])("keeps %s accessible and automatically retries", (status) => {
    const html = getVpsBootPage({ status });
    expect(html).toContain('http-equiv="refresh" content="8"');
    expect(html).toContain('class="matrix-boot-screen"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain(status === "recovering" ? "Restoring Matrix OS" : "Booting Matrix OS");
    expect(html).toContain("#0D0C0C");
    expect(html).toContain("data:image/svg+xml;base64,");
    expect(html).toContain("matrix-boot-gradient 4s linear infinite");
    expect(html).toContain("prefers-reduced-motion: reduce");
    expect(html).not.toContain('class="wordmark"');
    expect(html).not.toContain("Instance status:");
    expect(html).not.toContain("figma.com/api/mcp/asset");
  });

  it("does not interpolate untrusted status into markup", () => {
    const html = getVpsBootPage({ status: '<img src=x onerror="alert(1)">' });
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<img src=x");
  });
});

describe("platform boot screen for an on-demand computer (ENG-520)", () => {
  it("says a sleeping computer is waking, not booting, and checks back sooner", () => {
    const html = getVpsBootPage({ status: "waking" });
    expect(html).toContain("<title>Waking your Matrix computer</title>");
    expect(html).toContain("Matrix is waking your computer. It opens in a few seconds.");
    expect(html).toContain('http-equiv="refresh" content="3"');
    expect(html).not.toContain("couple of minutes");
  });

  it("says Matrix is at capacity when a wake cannot be placed", () => {
    const html = getVpsBootPage({ status: "busy" });
    expect(html).toContain("<title>Matrix is at capacity</title>");
    expect(html).toContain("Matrix is at capacity right now. Try again in a minute.");
    expect(html).not.toContain("Booting Matrix OS");
  });

  // Sighted owners must read why the page is waiting, not only a logo (ENG-520).
  function visibleText(html: string, text: string): boolean {
    const document = new JSDOM(html).window.document;
    const element = Array.from(document.querySelectorAll("h1, p, a")).find((node) => node.textContent?.trim() === text);
    return Boolean(element && !element.closest(".matrix-boot-sr-only"));
  }

  it.each([
    ["waking", "Waking your Matrix computer", "Matrix is waking your computer. It opens in a few seconds."],
    ["busy", "Matrix is at capacity", "Matrix is at capacity right now. Try again in a minute."],
  ])("shows the %s message on screen, not only to screen readers", (status, title, detail) => {
    const html = getVpsBootPage({ status });
    expect(visibleText(html, title)).toBe(true);
    expect(visibleText(html, detail)).toBe(true);
  });

  it("gives a full plan a Try again link that reloads the same address", () => {
    const document = new JSDOM(getVpsBootPage({ status: "busy" })).window.document;
    const link = Array.from(document.querySelectorAll("a")).find((node) => node.textContent?.trim() === "Try again");
    expect(link?.getAttribute("href")).toBe("");
    expect(link?.closest(".matrix-boot-sr-only")).toBeNull();
  });

  it.each(["waking", "busy"])("lays out the %s mark and message in one column so the text cannot cover the logo", (status) => {
    const html = getVpsBootPage({ status });
    const document = new JSDOM(html).window.document;
    const stack = document.querySelector(".matrix-boot-stack");
    expect(stack?.querySelector(".matrix-boot-mark")).toBeTruthy();
    expect(stack?.querySelector(".matrix-boot-copy")).toBeTruthy();
    // No absolutely positioned copy pinned to the bottom of the viewport.
    expect(html).not.toMatch(/\.matrix-boot-copy\s*\{[^}]*position:\s*absolute/);
    expect(html).not.toMatch(/\.matrix-boot-copy\s*\{[^}]*bottom:/);
  });

  it("styles the visible message with the shared brand boot copy styles", () => {
    expect(getVpsBootPage({ status: "busy" })).toContain(matrixBootCopyStyles);
  });
});
