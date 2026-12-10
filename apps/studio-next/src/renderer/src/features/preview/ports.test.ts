import { describe, expect, it } from "vitest";
import { portsLabel, readPorts, steadyPorts } from "./ports";

describe("ports (17.3, GET /api/studio/ports)", () => {
  it("lists a computer's dev servers in port order", () => {
    const ports = readPorts({
      ports: [
        { port: 5173, label: "vite", url: "http://localhost:5173" },
        { port: 4000, label: "node", url: "http://localhost:4000" },
      ],
      observedAt: "2026-12-10T02:00:00.000Z",
    });
    expect(ports.map((port) => port.port)).toEqual([4000, 5173]);
  });

  it("refuses a reply that names a non-localhost address", () => {
    expect(() => readPorts({ ports: [{ port: 5173, label: "vite", url: "http://evil.example:5173" }], observedAt: "2026-12-10T02:00:00.000Z" })).toThrow();
  });

  it("labels the status bar item and hides it when nothing listens", () => {
    expect(portsLabel(0)).toBeNull();
    expect(portsLabel(1)).toBe("1 port");
    expect(portsLabel(32)).toBe("32 ports");
  });

  it("counts only ports that were listening at the last two reads, so short-lived listeners don't make the count jump", () => {
    const port = (n: number) => ({ port: n, label: "node", url: `http://localhost:${n}` });
    expect(steadyPorts(null, [port(3000), port(5173)]).map((p) => p.port)).toEqual([3000, 5173]);
    expect(steadyPorts([port(3000), port(5173)], [port(3000), port(5173), port(41234)]).map((p) => p.port)).toEqual([3000, 5173]);
    expect(steadyPorts([port(3000), port(41234)], [port(5173)])).toEqual([]);
  });
});
