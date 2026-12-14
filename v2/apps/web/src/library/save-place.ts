import type { LibraryCommandInput } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";

import { useDispatch } from "../world";

export const useSavePlace = () => {
  const dispatch = useDispatch();
  const save = (command: LibraryCommandInput, error: string) => {
    if (dispatch(command).ok) return;
    toast({ title: error, tone: "failed", action: { label: "Retry", onSelect: () => save(command, error) } });
  };
  return save;
};
