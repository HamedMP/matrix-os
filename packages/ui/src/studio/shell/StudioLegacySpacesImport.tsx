import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "../../Button.js";
import type { SidebarSpaceItemFact } from "../model/sidebar-owner-spaces.js";
import type { SidebarSources } from "../model/sidebar-model.js";
import { legacyStudioInventory, migrateLegacyStudioSpaces, readLegacyStudioSpaces, readLegacyStudioSpacesExport } from "./studio-spaces-migration.js";
import { useStudioSpaceAuthority, type StudioSpacesController } from "./studio-spaces.js";

type PreviousSpaces = NonNullable<ReturnType<typeof readLegacyStudioSpaces>>;
type ExportSelection = { authority: symbol } & ({ status: "reading" | "invalid" } | { status: "ready"; spaces: PreviousSpaces });

export function StudioLegacySpacesImport({ controller, authorityKey, deviceId, sources, items, documentSource = "profile" }: {
  controller: StudioSpacesController;
  authorityKey: string | null;
  deviceId: string | null;
  sources: SidebarSources;
  items: readonly SidebarSpaceItemFact[];
  documentSource?: "profile" | "export";
}) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [fromProfile, setFromProfile] = useState<PreviousSpaces | null>(null);
  const [selection, selectExport] = useState<ExportSelection | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileRead = useRef<symbol | null>(null);
  const [confirmation, setConfirmation] = useState<symbol | null>(null);
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<{ authority: symbol; message: string; done: boolean } | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (documentSource !== "profile") return;
    try { setFromProfile(readLegacyStudioSpaces(window.localStorage)); }
    catch (error: unknown) {
      console.warn("[studio-spaces] previous profile unavailable", error instanceof Error ? error.name : "UnknownError");
    }
  }, [documentSource]);

  const authority = useStudioSpaceAuthority(controller);
  const selected = selection?.authority === authority ? selection : null;
  const previous = documentSource === "export" ? (selected?.status === "ready" ? selected.spaces : null) : fromProfile;
  if (!authorityKey || !authority || !deviceId || snapshot.status !== "ready" || (documentSource === "profile" && !previous)) return null;
  const outcome = result?.authority === authority ? result : null;
  const readFile = async (file: File) => {
    const read = Symbol("Selected Spaces export");
    fileRead.current = read;
    selectExport({ authority, status: "reading" });
    setResult(null);
    const spaces = await readLegacyStudioSpacesExport(file);
    if (fileRead.current !== read || controller.captureAuthority() !== authority) return;
    selectExport(spaces ? { authority, status: "ready", spaces } : { authority, status: "invalid" });
    setConfirmation(spaces ? authority : null);
  };
  const transfer = async () => {
    if (!previous || pending.current || confirmation !== authority || controller.captureAuthority() !== authority) return;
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
    {documentSource === "export" ? <input ref={fileInput} type="file" accept=".json,application/json" hidden aria-label="Studio Next Spaces export"
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void readFile(file);
      }} /> : null}
    {selected?.status === "invalid" ? <p role="status">Choose a valid Studio Next Spaces export.</p> : null}
    {outcome ? <p role="status">{outcome.message}</p> : null}
    {confirmation === authority && previous ? <>
      <p>{documentSource === "export"
        ? "Confirm that you exported these Spaces from Studio Next on this computer and they belong to the signed-in account."
        : "Import Spaces from this profile only if they belong to the signed-in account."}</p>
      <Button tone="studio" variant="ghost" size="sm" disabled={working} onClick={() => { setConfirmation(null); selectExport(null); }}>Cancel</Button>
      <Button tone="studio" size="sm" disabled={working} onClick={() => void transfer()}>Import to this account</Button>
    </> : !outcome?.done ? <Button tone="studio" variant="ghost" size="sm" disabled={selected?.status === "reading"}
      onClick={() => { if (previous) setConfirmation(authority); else fileInput.current?.click(); }}>Import previous Spaces</Button> : null}
  </section>;
}
