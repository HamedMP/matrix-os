import { describe, expect, it } from "vitest";
import { displayUrl, isSecure, normalizeAddress, sandboxFor, titleForUrl } from "./browser-model";

describe("browser model", () => {
  it("turns address bar text into a URL, a search or nothing", () => {
    expect(normalizeAddress("localhost:5173/recipes")).toBe("http://localhost:5173/recipes");
    expect(normalizeAddress("matrix-os.com")).toBe("https://matrix-os.com/");
    expect(normalizeAddress("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(normalizeAddress("weeknight recipes")).toBe("https://duckduckgo.com/?q=weeknight%20recipes");
    expect(normalizeAddress("javascript:alert(1)")).toBeNull();
    expect(normalizeAddress("file:///etc/passwd")).toBeNull();
    expect(normalizeAddress("   ")).toBeNull();
  });

  it("shows URLs the way Figma 37.1 does", () => {
    expect(displayUrl("http://localhost:5173/recipes")).toBe("localhost:5173/recipes");
    expect(displayUrl("https://matrix-os.com/")).toBe("matrix-os.com");
    expect(titleForUrl("http://localhost:5173/recipes")).toBe("Recipes");
    expect(titleForUrl("https://grafana.example.com/")).toBe("Grafana");
  });

  it("treats https and local http as secure", () => {
    expect(isSecure("https://a.com")).toBe(true);
    expect(isSecure("http://localhost:3000/")).toBe(true);
    expect(isSecure("http://example.com")).toBe(false);
  });

  it("never gives a same-origin page both scripts and same-origin", () => {
    expect(sandboxFor("http://127.0.0.1:5300/apps/x", "http://127.0.0.1:5300")).toBe("allow-scripts allow-forms");
    expect(sandboxFor("https://example.com", "http://127.0.0.1:5300")).toContain("allow-same-origin");
    expect(sandboxFor("blob:http://127.0.0.1:5300/abc", "http://127.0.0.1:5300")).toBeUndefined();
  });
});
