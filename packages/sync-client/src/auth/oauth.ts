import { execFile } from "node:child_process";
import { hostname, platform } from "node:os";
import { z } from "zod/v4";
import { AuthDataSchema, saveAuth, type AuthData } from "./token-store.js";
import { cliError, cliFetchError } from "../cli/output.js";

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface OAuthConfig {
  platformUrl: string;
  clientId: string;
}

function verificationUrl(value: string): URL | null {
  // Reject characters URL parsing would silently trim or normalize away.
  if (value.length > 4096 || /[\s\u0000-\u001f\u007f-\u009f]/u.test(value)) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.username || parsed.password ? null : parsed;
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

const UserCodeSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9-]+$/);
const DeviceCodeResponseSchema = z.object({
  deviceCode: z.string().min(1).max(4096).regex(/^[^\s\u0000-\u001f\u007f-\u009f]+$/u),
  userCode: UserCodeSchema,
  // The platform may serve approval at a separately configured public origin.
  verificationUri: z.string().refine((value) => verificationUrl(value) !== null),
  expiresIn: z.number().int().min(1).max(86_400),
  interval: z.number().int().min(1).max(3600),
});

// Only this fixed script is interpreted; the verification URI is environment
// data assigned to the graphical shell's filename, never command/script text.
const WINDOWS_BROWSER_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$info = New-Object System.Diagnostics.ProcessStartInfo",
  "$info.FileName = $env:MATRIXOS_DEVICE_VERIFICATION_URI",
  "$info.UseShellExecute = $true",
  "[void][System.Diagnostics.Process]::Start($info)",
].join("; ");

export async function requestDeviceCode(
  config: OAuthConfig,
): Promise<DeviceCodeResponse> {
  const url = `${config.platformUrl}/api/auth/device/code`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Spec 2792 LC-2: what the approval page shows; older platforms ignore it.
      body: JSON.stringify({ clientId: config.clientId, client: cliClientMetadata() }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err: unknown) {
    throw cliFetchError(err, { timeout: "request_timeout", network: "platform_unreachable" });
  }

  if (!res.ok) {
    throw Object.assign(new Error("Request failed"), { code: "login_failed" });
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch (err: unknown) {
    if (err instanceof SyntaxError) throw cliError("login_failed");
    throw cliFetchError(err, {
      timeout: "request_timeout", network: "platform_unreachable", fallback: "login_failed",
    });
  }
  const parsed = DeviceCodeResponseSchema.safeParse(body);
  if (!parsed.success) throw cliError("login_failed");
  return parsed.data;
}

export function openBrowser(url: string, userCode?: string): void {
  const parsed = verificationUrl(url);
  if (!parsed || (userCode !== undefined && !UserCodeSchema.safeParse(userCode).success)) {
    throw cliError("login_failed");
  }
  const browserUrl = parsed.href;
  const onOpen = (err: Error | null) => {
    if (err) {
      console.error(`Could not open browser. Visit: ${browserUrl}${userCode ? `\nEnter code: ${userCode}` : ""}`);
    }
  };
  const os = platform();
  if (os === "win32") {
    execFile("powershell.exe", [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand",
      Buffer.from(WINDOWS_BROWSER_SCRIPT, "utf16le").toString("base64"),
    ], {
      shell: false,
      windowsHide: true,
      timeout: 10_000,
      env: { ...process.env, MATRIXOS_DEVICE_VERIFICATION_URI: browserUrl },
    }, onOpen);
    return;
  }
  execFile(os === "darwin" ? "open" : "xdg-open", [browserUrl], onOpen);
}

/**
 * Poll the platform for a device-code grant. Implements RFC 8628 §3.5
 * polling rules: respect the server's interval, extend on `slow_down`,
 * give up on `expired_token`. Persists the resulting AuthData via
 * `saveAuth`; pass `tokenStorePath` to override the default
 * `~/.matrixos/auth.json` location (used by tests).
 */
export async function pollForToken(
  config: OAuthConfig,
  deviceCode: string,
  intervalSec: number,
  expiresInSec: number,
  tokenStorePath?: string,
): Promise<AuthData> {
  const deadline = Date.now() + expiresInSec * 1000;
  const pollUrl = `${config.platformUrl}/api/auth/device/token`;
  let interval = intervalSec;

  while (Date.now() < deadline) {
    await sleep(interval * 1000);

    let res: Response;
    try {
      res = await fetch(pollUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceCode, clientId: config.clientId }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err: unknown) {
      throw cliFetchError(err, { timeout: "request_timeout", network: "platform_unreachable" });
    }

    if (res.ok) {
      const data = AuthDataSchema.parse(await res.json());
      await saveAuth(data, tokenStorePath);
      return data;
    }

    if (res.status === 428) {
      // authorization_pending -- keep polling.
      continue;
    }

    if (res.status === 429) {
      // slow_down -- per RFC 8628 §3.5, MUST increase the polling interval.
      interval = interval + 5;
      continue;
    }

    if (res.status === 400 && await isAccessDenied(res)) {
      // The owner pressed Deny on the approval page (spec 2792 LC-2).
      throw cliError("login_failed", "Sign-in denied.");
    }

    if (res.status === 410) {
      throw Object.assign(new Error("Device code expired before authorization completed"), { code: "login_failed" });
    }

    throw Object.assign(new Error(`Token polling failed with status ${res.status}`), { code: "login_failed" });
  }

  throw cliError("login_failed", "Device authorization timed out");
}

/** The approval page's view of this CLI: kind, command and a sanitized host name, each at most 64 chars. */
export function cliClientMetadata(host: string = hostname()): { kind: "cli"; label: string; hostLabel?: string } {
  const hostLabel = host.replace(/[^\p{L}\p{N} ._:@()/+-]/gu, "").trim().slice(0, 64);
  return { kind: "cli", label: "matrix login", ...(hostLabel ? { hostLabel } : {}) };
}

async function isAccessDenied(res: Response): Promise<boolean> {
  try {
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null && (body as { error?: unknown }).error === "access_denied";
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return false;
    throw err;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface LoginOptions extends OAuthConfig {
  tokenStorePath?: string;
  quiet?: boolean;
}

export async function login(options: LoginOptions): Promise<AuthData> {
  const deviceCode = await requestDeviceCode(options);

  if (!options.quiet) {
    console.log(`\nVisit: ${deviceCode.verificationUri}`);
    console.log(`Enter code: ${deviceCode.userCode}\n`);
  }

  openBrowser(deviceCode.verificationUri, deviceCode.userCode);

  return pollForToken(
    options,
    deviceCode.deviceCode,
    deviceCode.interval,
    deviceCode.expiresIn,
    options.tokenStorePath,
  );
}
