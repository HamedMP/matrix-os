import type { ReactNode } from "react";
import { supervisedToolApprovalContext } from "@matrix-os/contracts";
import { ChatApprovalDockProvider } from "@matrix-os/ui";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useDesktopStudioV2Chat } from "./use-desktop-studio-v2-chat";

/**
 * One Electron Chat's approval dock (Figma 4.2): in Studio the oldest waiting approval docks above the composer with
 * an "in <project> · <computer>" caption, from the same project and computer the Studio composer's context row shows.
 * Wrap the transcript and the composer area; the classic Chat keeps its inline cards.
 */
export function DesktopChatApprovalScope({ projectId, children }: { projectId?: string | null; children: ReactNode }) {
  const studio = useDesktopStudioV2Chat() === true;
  const projectName = useBoard((state) => studio && projectId
    ? state.projects.find((project) => project.id === projectId || project.slug === projectId)?.name
    : undefined);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const computerLabel = useRuntimeComputers((state) => studio
    ? state.computers.find((computer) => computer.runtimeSlot === runtimeSlot)?.label
    : undefined);
  return (
    <ChatApprovalDockProvider studio={studio} context={studio ? supervisedToolApprovalContext(projectName, computerLabel) : undefined}>
      {children}
    </ChatApprovalDockProvider>
  );
}
