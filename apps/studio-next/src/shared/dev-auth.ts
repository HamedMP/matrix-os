import { z } from "zod/v4";

/**
 * Dev sign-in against the studio-v2 dev door (studio-v2-swarm/electron-auth-shim.mjs).
 * With DEVICE_AUTH=1 the door answers the device flow and returns its dev bearer;
 * without it, the gateway runs with MATRIX_AUTH_ALLOW_INSECURE_DEV and accepts the
 * shim's fixed dev token. Never used for a production sign-in.
 */
export const DEV_DOOR_FALLBACK_TOKEN = "studio-v2-dev-token";

const DeviceCodeSchema = z.object({ deviceCode: z.string().min(1).max(512) });
const DeviceTokenSchema = z.object({ accessToken: z.string().min(1).max(8192) });

export async function devDeviceBearer(origin: string, fetcher: typeof fetch = fetch): Promise<string> {
  const post = async (path: string, body: unknown) => {
    const response = await fetcher(`${origin}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`device auth ${path} ${response.status}`);
    return response.json() as Promise<unknown>;
  };
  try {
    const code = DeviceCodeSchema.parse(await post("/api/auth/device/code", { clientId: "matrix-studio-next" }));
    const token = DeviceTokenSchema.parse(await post("/api/auth/device/token", { deviceCode: code.deviceCode }));
    return token.accessToken;
  } catch (error: unknown) {
    console.warn("[studio] dev device sign-in unavailable, using the dev door token", error);
    return DEV_DOOR_FALLBACK_TOKEN;
  }
}
