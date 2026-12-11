import type { ReactNode } from "react";
import type { ReadChatApprovalDiff } from "@matrix-os/client";
import { supervisedToolApprovalContext, supervisedToolHarnessName, type CanonicalProviderDriverKind } from "@matrix-os/contracts";
import { ChatApprovalDockProvider } from "@matrix-os/ui";
import { useBoard } from "../../stores/board";
import { useConnectedComputerLabel } from "../files/use-active-computer-label";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";

/**
 * One Electron Chat's approval dock (Figma 4.2): in Studio the oldest waiting approval docks above the composer with
 * an "in <project> · <computer>" caption, from the same project and computer the Studio composer's context row shows,
 * and a "<harness> wants to …" title from the harness the Chat is bound to.
 * Wrap the transcript and the composer area; the classic Chat keeps its inline cards.
 */
export function DesktopChatApprovalScope({ projectId, driverKind, chatId, readApprovalDiff, children }: {
  projectId?: string | null;
  chatId?: string;
  readApprovalDiff?: ReadChatApprovalDiff;
  /** The Chat's bound harness (its provider binding); unknown says "Matrix". */
  driverKind?: CanonicalProviderDriverKind;
  children: ReactNode;
}) {
  const studio = useDesktopStudioV2Chat() === true;
  const projectName = useBoard((state) => studio && projectId
    ? state.projects.find((project) => project.id === projectId || project.slug === projectId)?.name
    : undefined);
  // The primary computer is "Main computer" even before the computer list loads (QA: the caption never arrived).
  const computerLabel = useConnectedComputerLabel(studio);
  return (
    <ChatApprovalDockProvider studio={studio} context={studio ? supervisedToolApprovalContext(projectName, computerLabel) : undefined}
      agent={studio ? supervisedToolHarnessName(driverKind) : undefined} chatId={chatId} readApprovalDiff={readApprovalDiff}>
      {children}
    </ChatApprovalDockProvider>
  );
}
