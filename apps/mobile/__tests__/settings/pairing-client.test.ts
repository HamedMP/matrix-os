import { PairingCodeNotFoundError, PairingNetworkModeMismatchError, decideEnrollment, lookupEnrollment } from "../../lib/pairing-client";

const LOOKUP = {
  userCode: "K7M4-P9Q2", hostname: "old-thinkpad", os: "Ubuntu 24.04", arch: "x86_64", cpus: 4, ramGb: 8, diskFreeGb: 142,
  nonRoot: true, footprint: "lightweight", transport: "tailscale", fingerprint: "SHA256:9f8a…4c21",
  requesterPrefix: "82.114.22.0/24", requestedAt: "2026-12-08T19:00:00.000Z", expiresAt: "2026-12-08T19:15:00.000Z",
};

afterEach(() => jest.restoreAllMocks());

it("asks the platform for the code with the owner's session and parses the computer (spec 2798 §5.2)", async () => {
  const fetchSpy = jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify(LOOKUP), { status: 200 }));
  await expect(lookupEnrollment("K7M4P9Q2", async () => "clerk")).resolves.toMatchObject({ hostname: "old-thinkpad" });
  const [url, init] = fetchSpy.mock.calls[0]!;
  expect(new URL(String(url)).pathname).toBe("/api/auth/compute-enrollments/lookup");
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({ userCode: "K7M4P9Q2" });
  expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer clerk");
  expect(init?.signal).toBeInstanceOf(AbortSignal);
});

it("reads 404 and 410 as an unknown or expired code, and refuses a malformed computer", async () => {
  jest.spyOn(global, "fetch").mockResolvedValueOnce(new Response("{}", { status: 404 })).mockResolvedValueOnce(new Response("{}", { status: 410 }));
  await expect(lookupEnrollment("K7M4P9Q2", async () => "clerk")).rejects.toBeInstanceOf(PairingCodeNotFoundError);
  await expect(decideEnrollment("approve", { userCode: "K7M4P9Q2" }, async () => "clerk")).rejects.toBeInstanceOf(PairingCodeNotFoundError);
  jest.spyOn(global, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ ...LOOKUP, extra: true }), { status: 200 }));
  await expect(lookupEnrollment("K7M4P9Q2", async () => "clerk")).rejects.not.toBeInstanceOf(PairingCodeNotFoundError);
});

it("sends the consented network mode on Approve and reads 409 as a network mode mismatch (WS-15)", async () => {
  const fetchSpy = jest.spyOn(global, "fetch")
    .mockResolvedValueOnce(new Response("{}", { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "network_mode_mismatch" }), { status: 409 }));
  await decideEnrollment("approve", { userCode: "K7M4P9Q2", networkMode: "matrix_headscale" }, async () => "clerk");
  expect(JSON.parse(String(fetchSpy.mock.calls[0]![1]?.body))).toEqual({ userCode: "K7M4P9Q2", networkMode: "matrix_headscale" });
  await expect(decideEnrollment("approve", { userCode: "K7M4P9Q2" }, async () => "clerk")).rejects.toBeInstanceOf(PairingNetworkModeMismatchError);
});
