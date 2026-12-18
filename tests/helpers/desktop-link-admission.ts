import { createHmac } from "node:crypto";
import { DESKTOP_LINK_ADMISSION_HEADER, desktopLinkAdmissionMessage } from "@matrix-os/contracts/desktop-link";

/** Add the trusted assertion an isolated fixture would otherwise receive from Platform. */
export function testDesktopLinkAdmissionHeaders(key: string, ownerId: string, machineId: string): Record<string, string> {
  const expiresAt = Date.now() + 300_000;
  const signature = createHmac("sha256", key)
    .update(desktopLinkAdmissionMessage(ownerId, machineId, expiresAt)).digest("hex");
  return { [DESKTOP_LINK_ADMISSION_HEADER]: `${expiresAt}.${signature}` };
}
