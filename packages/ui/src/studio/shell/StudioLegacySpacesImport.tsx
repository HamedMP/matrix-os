import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../../Button.js";
import type { SidebarSpaceItemFact } from "../model/sidebar-owner-spaces.js";
import type { SidebarSources } from "../model/sidebar-model.js";
import { legacyStudioInventory, migrateLegacyStudioSpaces, readLegacyStudioSpaces } from "./studio-spaces-migration.js";
import { useStudioSpaceAuthority, type StudioSpacesController } from "./studio-spaces.js";

export function StudioLegacySpacesImport({ controller, authorityKey, deviceId, sources, items }: {
  controller: StudioSpacesController;
  authorityKey: string | null;
  deviceId: string | null;
  sources: SidebarSources;
  items: readonly SidebarSpaceItemFact[];
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [previous, setPrevious] = useState<ReturnType<typeof readLegacyStudioSpaces>>(null);
  const [confirmation, setConfirmation] = useState<symbol | null>(null);
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<{ authority: symbol; message: string; done: boolean } | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    try { setPrevious(readLegacyStudioSpaces(window.localStorage)); }
    catch (error: unknown) {
      console.warn("[studio-spaces] previous profile unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }, []);

  const authority = useStudioSpaceAuthority(controller);
  if (!previous || !authorityKey || !authority || !deviceId || snapshot.status !== "ready") return null;
  const outcome = result?.authority === authority ? result : null;
  const transfer = async () => {
    if (pending.current || confirmation !== authority || controller.captureAuthority() !== authority) return;
    pending.current = true;
    setWorking(true);
    try {
      const { unresolved } = await migrateLegacyStudioSpaces(controller, { ...previous, ...legacyStudioInventory(sources, items, deviceId), authority, deviceId });
      if (controller.captureAuthority() !== authority) return;
      const message = unresolved.length === 0 ? "Previous Spaces imported."
        : unresolved.length === 1 ? "1 saved item could not be matched. You can retry."
          : `${unresolved.length} saved items could not be matched. You can retry.`;
      setResult({ authority, message, done: unresolved.length === 0 });
    } catch (error: unknown) {
      if (controller.captureAuthority() !== authority) return;
      console.warn("[studio-spaces] import failed", error instanceof Error ? error.name : "UnknownError");
      setResult({ authority, message: "Couldn't import the previous Spaces. Try again.", done: false });
    } finally {
      pending.current = false;
      setWorking(false);
      setConfirmation(null);
    }
  };

  return <section className="ph-no-capture" aria-label="Previous Spaces">
    {outcome ? <p role="status">{outcome.message}</p> : null}
    {confirmation === authority ? <>
      <p>Import Spaces from this profile only if they belong to the signed-in account.</p>
      <Button tone="studio" variant="ghost" size="sm" disabled={working} onClick={() => setConfirmation(null)}>Cancel</Button>
      <Button tone="studio" size="sm" disabled={working} onClick={() => void transfer()}>Import to this account</Button>
    </> : !outcome?.done ? <Button tone="studio" variant="ghost" size="sm" onClick={() => setConfirmation(authority)}>Import previous Spaces</Button> : null}
  </section>;
}
