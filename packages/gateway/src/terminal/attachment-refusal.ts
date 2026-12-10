import { TerminalRuntimeError } from "@matrix-os/terminal-runtime";
import { ProjectFenceError } from "../collaboration/project-fence.js";
import { InvalidRequestPrincipalError, MissingRequestPrincipalError } from "../request-principal.js";
import { TerminalAttachmentRefusal } from "../session-runtime-bridge.js";

export function terminalFailureCloseCode(error: unknown): 4401 | 4403 | 4404 | 1013 {
  if (error instanceof MissingRequestPrincipalError || error instanceof InvalidRequestPrincipalError) return 4401;
  if (error instanceof TerminalAttachmentRefusal) return error.closeCode;
  if (error instanceof TerminalRuntimeError && error.code === "not_found") return 4404;
  if (error instanceof ProjectFenceError) {
    if (error.code === "not_found") return 4404;
    if (error.code === "scope_required") return 4403;
  }
  return 1013;
}
