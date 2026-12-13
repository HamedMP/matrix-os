/** Home-relative Files exclusions shared by the gateway and the Electron owner profile. */
export function defaultFilesExclusions(platform: string): readonly string[] {
  const common = [
    ".ssh", ".gnupg", ".password-store", ".netrc", ".aws", ".config/gcloud", ".kube", ".docker/config.json",
    ".config/matrix-node", ".local/state/matrix-node", ".local/share/matrix-node",
  ];
  if (platform === "darwin") return [...common, "Library"];
  if (platform === "win32") {
    return [...common, "AppData/Roaming/Microsoft/Credentials", "AppData/Roaming/Microsoft/Protect", "AppData/Local/Microsoft/Credentials",
      "AppData/Local/Google/Chrome/User Data", "AppData/Local/Microsoft/Edge/User Data", "AppData/Roaming/Mozilla/Firefox/Profiles"];
  }
  return [...common, ".local/share/keyrings", ".mozilla", ".config/google-chrome", ".config/chromium", ".config/BraveSoftware", ".config/microsoft-edge"];
}
