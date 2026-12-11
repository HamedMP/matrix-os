import { useEffect, useEffectEvent } from "react";
import { studioKeyboardDefinition, type StudioCommandArgument, type StudioKeyboardCommandId } from "../model/keyboard-commands.js";
import { registerStudioCommand, studioCommands, type StudioCommand } from "../registry/registries.js";

type Operation = Pick<StudioCommand, "run" | "canRun">;
export type StudioKeyboardOperations = Partial<Record<StudioKeyboardCommandId, Operation>>;

/** Bind the host operations to the same command IDs that the sheet and both input paths resolve. */
export function useStudioKeyboardCommands(operations: StudioKeyboardOperations): void {
  const keys = Object.keys(operations).sort().join(" ");
  const canRun = useEffectEvent((id: StudioKeyboardCommandId) => operations[id]?.canRun?.() !== false);
  const run = useEffectEvent((id: StudioKeyboardCommandId, argument?: StudioCommandArgument) => operations[id]?.run(argument));
  useEffect(() => {
    const release = (keys ? keys.split(" ") as StudioKeyboardCommandId[] : []).flatMap((id) => {
      const entry = studioKeyboardDefinition(id);
      if (!entry || studioCommands.get(id)) return [];
      return [registerStudioCommand({
        id, title: entry.title, group: entry.group, keyboardOnly: true,
        canRun: () => canRun(id), run: (argument) => run(id, argument),
      })];
    });
    return () => { for (const unregister of release) unregister(); };
  }, [keys]);
}
