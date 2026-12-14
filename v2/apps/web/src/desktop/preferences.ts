import { defaultDesktopPreferences, type DesktopPreferences } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";

import { useDispatch, useWorld } from "../world";

export const useDesktopPreferences = () => {
  const desktop = useWorld().desktop ?? defaultDesktopPreferences;
  const dispatch = useDispatch();
  const update = (patch: Partial<DesktopPreferences>) => {
    const result = dispatch({ type: "updateDesktopPreferences", patch });
    if (!result.ok) {
      toast({ title: "Could not save your desktop changes", body: "Try again.", tone: "failed" });
      return false;
    }
    return true;
  };
  const undo = () => {
    const result = dispatch({ type: "undoDesktopPreferences" });
    if (!result.ok && result.error !== "nothing-to-undo") {
      toast({ title: "Could not undo the desktop change", tone: "failed" });
    }
  };
  return { desktop, update, undo };
};
