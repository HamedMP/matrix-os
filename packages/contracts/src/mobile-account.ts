/**
 * M12.10 Account (`3233:11519`) on phones, shared by Native and Web Mobile.
 * Identity comes from Clerk on each surface; export and deletion run on the
 * platform's account page, which downloads backed-up files and account records
 * (not a zip of every app's data, so the copy says what it does).
 */
export const ACCOUNT_SCREEN = {
  title: "Account",
  email: "Email",
  signInMethods: "Sign-in methods",
  devices: "Devices",
  yourData: "Your data",
  exportTitle: "Export everything",
  exportDetail: "Backed-up files and account records",
  deleteAccount: "Delete account",
} as const;

const PROVIDER_LABELS: Record<string, string> = {
  apple: "Apple", oauth_apple: "Apple",
  google: "Google", oauth_google: "Google",
  github: "GitHub", oauth_github: "GitHub",
  microsoft: "Microsoft", oauth_microsoft: "Microsoft",
};

/** "Apple, Google"; an account with no named provider or password signs in with an email code. */
export function signInMethodsLabel({ providers, hasPassword }: { providers: readonly string[]; hasPassword: boolean }): string {
  const labels = [...new Set(providers.map((provider) => PROVIDER_LABELS[provider]).filter((label): label is string => Boolean(label)))];
  if (hasPassword) labels.push("Password");
  return labels.length > 0 ? labels.join(", ") : "Email code";
}

export interface SessionDevice {
  deviceType?: string | null;
  browserName?: string | null;
  isMobile?: boolean | null;
}

const DEVICE_NAMES: Record<string, string> = { Macintosh: "Mac", "Windows": "Windows", Linux: "Linux", iPad: "iPad", iPhone: "iPhone" };

/** A Clerk session's device in a few words: "iPhone", "Chrome on Mac". */
export function sessionDeviceLabel({ deviceType, browserName, isMobile }: SessionDevice): string {
  const device = deviceType ? DEVICE_NAMES[deviceType] ?? deviceType : null;
  if (isMobile && device) return device;
  if (browserName && device) return `${browserName} on ${device}`;
  return device ?? browserName ?? "Unknown device";
}

const DEVICES_NAMED = 3;

/** The Devices row: how many are signed in, this one first, then a few more by name. */
export function accountDevicesRow(devices: readonly { current: boolean; label: string }[], thisDevice: string): { count: number; detail: string } {
  const others = devices.filter((device) => !device.current).map((device) => device.label);
  const named = [thisDevice, ...others].slice(0, DEVICES_NAMED);
  const rest = others.length + 1 - named.length;
  return { count: devices.length, detail: rest > 0 ? `${named.join(", ")}, ${rest} more` : named.join(", ") };
}

/** Sign out ends this device's session only, so it reads neutral, not destructive. */
export function signOutLabel(platform: "ios" | "android" | "web"): string {
  return platform === "ios" ? "Sign out of this iPhone" : platform === "android" ? "Sign out of this phone" : "Sign out of this device";
}
