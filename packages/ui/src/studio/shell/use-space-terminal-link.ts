import { useEffect, useRef, useState } from "react";
import { studioSpaceItemKey } from "@matrix-os/contracts/studio";
import { sidebarTerminalKey } from "../model/sidebar-forest.js";
import type { SidebarSpaceItemFact } from "../model/sidebar-owner-spaces.js";
import type { StudioSpacesController } from "./studio-spaces.js";

interface Pending {
  authority: symbol;
  id: string;
  key: string;
  prior?: string;
  expires: number;
}

// A create reply supplies the address. Only inventory can prove its incarnation.
// Never infer ownership from the next selected tab or from an unrelated list change.
export function useSpaceTerminalLink(
  controller: StudioSpacesController,
  facts: readonly SidebarSpaceItemFact[],
  notify: (message: string) => void,
) {
  const queue = useRef<Pending[]>([]);
  const [revision, wake] = useState(0);
  const failure = "Terminal opened, but couldn’t add it to the Space. Use Add to Space to retry.";
  useEffect(() => {
    let next = Infinity;
    const ready: Pending[] = [];
    queue.current = queue.current.filter((entry) => {
      if (controller.captureAuthority() !== entry.authority) return false;
      if (entry.expires <= Date.now()) {
        notify(failure);
        return false;
      }
      const fact = facts.find((f) => f.rowKey === entry.key);
      if (fact && studioSpaceItemKey(fact.item) !== entry.prior) {
        ready.push(entry);
        return false;
      }
      next = Math.min(next, entry.expires);
      return true;
    });
    async function link() {
      for (const entry of ready) {
        if (controller.captureAuthority() !== entry.authority) continue;
        const space = controller.getSnapshot().spaces.find((s) => s.id === entry.id);
        const fact = facts.find((f) => f.rowKey === entry.key);
        if (!space || !fact) continue;
        try {
          await controller.setMembership({ id: entry.id, baseRevision: space.revision, item: fact.item, present: true });
        } catch (error: unknown) {
          if (controller.captureAuthority() === entry.authority) {
            console.warn("[studio] Space membership failed", error instanceof Error ? error.name : "UnknownError");
            notify(failure);
          }
        }
      }
    }
    void link();
    if (Number.isFinite(next)) {
      const timer = setTimeout(() => wake((n) => n + 1), Math.max(0, next - Date.now()));
      return () => clearTimeout(timer);
    }
  }, [revision, controller, facts, notify]);
  return (spaceId: string, computerId: string) => {
    const authority = controller.captureAuthority();
    const id = spaceId.slice("user:".length);
    return (address: string) => {
      if (!authority || !spaceId.startsWith("user:") || controller.captureAuthority() !== authority) return;
      if (queue.current.length >= 32) {
        notify(failure);
        return;
      }
      const key = sidebarTerminalKey(computerId, address);
      const old = facts.find((f) => f.rowKey === key);
      queue.current.push({ id, key, authority, prior: old && studioSpaceItemKey(old.item), expires: Date.now() + 20000 });
      wake((n) => n + 1);
    };
  };
}
