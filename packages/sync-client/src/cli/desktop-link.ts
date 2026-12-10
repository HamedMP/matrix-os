import { execFile } from "node:child_process";
import { platform } from "node:os";

const WINDOWS_OPEN_LINK = Buffer.from(
  "Start-Process -FilePath $env:MATRIXOS_OPEN_URL -ErrorAction Stop",
  "utf16le",
).toString("base64");

/** Dispatch an app URL to the OS without passing it through a command shell. */
export function launchDesktopLink(url: string): Promise<boolean> {
  const os = platform();
  const options = { timeout: 5_000, windowsHide: true, shell: false };
  return new Promise((resolve) => {
    if (os === "win32") {
      execFile("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", WINDOWS_OPEN_LINK], {
        ...options,
        env: { ...process.env, MATRIXOS_OPEN_URL: url },
      }, (error) => resolve(error === null));
      return;
    }
    execFile(os === "darwin" ? "open" : "xdg-open", [url], options, (error) => resolve(error === null));
  });
}
