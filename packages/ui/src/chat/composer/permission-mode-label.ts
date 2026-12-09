/** Title-cases a provider permission mode id such as `full_access`. */
export function chatPermissionModeLabel(mode: string): string {
  return mode
    .split("_")
    .map((word) => `${word.charAt(0).toLocaleUpperCase()}${word.slice(1)}`)
    .join(" ");
}

/** Studio's wording (Figma 3b.2 context row): Supervised reads as what it does; other modes keep their names. */
export function studioPermissionModeLabel(mode: string): string {
  return mode === "supervised" ? "Ask before commands" : chatPermissionModeLabel(mode);
}
