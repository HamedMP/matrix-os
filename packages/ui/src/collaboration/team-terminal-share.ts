import {
  prepareStudioTeamTerminalShare as prepareStudioShare,
  prepareTeamTerminal as prepareShare,
  publishStudioTeamTerminalShare as publishStudioShare,
  type TeamTerminalPreparationApi, type TeamTerminalShareResource,
} from "@matrix-os/client";
import { randomUUID } from "../random-uuid.js";
import type { TeamShareSelection } from "../team/TeamSharePicker.js";

export { TeamShareError } from "@matrix-os/client";

export function prepareTeamTerminal(api: TeamTerminalPreparationApi, input: Parameters<typeof prepareShare>[1]) {
  return prepareShare(api, input, randomUUID);
}

export function prepareStudioTeamTerminalShare(api: TeamTerminalPreparationApi, selection: TeamTerminalShareResource, computerName: string) {
  return prepareStudioShare(api, selection, computerName, randomUUID);
}

export function publishStudioTeamTerminalShare(api: TeamTerminalPreparationApi, selection: TeamShareSelection, computerName: string) {
  return publishStudioShare(api, selection, computerName, randomUUID);
}
