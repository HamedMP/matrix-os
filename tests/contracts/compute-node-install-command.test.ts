// The "Add a computer" one-line command (spec 2798 §3.3, Figma 87.1), built once for the gateway
// and the platform issuer. Fault caught: a code issued by a dev or self-hosted platform pairs the
// machine against app.matrix-os.com, where that code does not exist.
import { describe, expect, it } from "vitest";
import { buildComputeNodeInstallCommand } from "@matrix-os/contracts/compute-nodes";

const request = { os: "linux", footprint: "lightweight", transport: "tailscale", browserSidecar: false, keepAwake: true } as const;

describe("compute node install command", () => {
  it("targets Matrix's own platform without naming it", () => {
    expect(buildComputeNodeInstallCommand("K7M4-P9Q2", request))
      .toBe("curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair K7M4-P9Q2 --tailscale --keep-awake-ac");
    expect(buildComputeNodeInstallCommand("K7M4-P9Q2", request, "https://app.matrix-os.com"))
      .toBe("curl -fsSL https://get.matrix-os.com | sh -s -- --join --pair K7M4-P9Q2 --tailscale --keep-awake-ac");
  });

  it("points the node at the platform that issued the code", () => {
    expect(buildComputeNodeInstallCommand("K7M4-P9Q2", { ...request, transport: "ssh", footprint: "full", keepAwake: false }, "https://matrix.example"))
      .toBe("curl -fsSL https://get.matrix-os.com | MATRIX_PLATFORM_URL=https://matrix.example sh -s -- --join --pair K7M4-P9Q2 --full");
  });

  it("refuses an origin that is not a bare https origin", () => {
    for (const origin of ["http://matrix.example", "https://matrix.example/path", "https://matrix.example/", "https://a b", "https://x.example;rm -rf ~"]) {
      expect(() => buildComputeNodeInstallCommand("K7M4-P9Q2", request, origin), origin).toThrow();
    }
  });

  it("uses HTTP only for an explicitly enabled bare dev loopback origin", () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
      const origin = `http://${host}:4782`;
      expect(() => buildComputeNodeInstallCommand("K7M4-P9Q2", request, origin)).toThrow();
      expect(buildComputeNodeInstallCommand("K7M4-P9Q2", request, origin, { allowHttpLoopback: true }))
        .toContain(`MATRIX_PLATFORM_URL=${origin} sh -s`);
    }
    for (const origin of ["http://node.example", "http://localhost.example", "http://127.0.0.2", "http://127.1",
      "http://localhost/path", "http://localhost/", "http://localhost?x=1", "http://localhost#fragment", "http://user@localhost"]) {
      expect(() => buildComputeNodeInstallCommand("K7M4-P9Q2", request, origin, { allowHttpLoopback: true }), origin).toThrow();
    }
  });

  it("refuses a malformed pair code", () => {
    expect(() => buildComputeNodeInstallCommand("k7m4-p9q2; id", request)).toThrow();
  });
});
