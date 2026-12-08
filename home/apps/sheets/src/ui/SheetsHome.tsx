/**
 * The Sheets home on the Studio v2 design (Figma H.2 `3166:134864`), shown
 * when `studio_v2 && studio_v2_office` is on. With the flag off or undecided
 * Sheets renders the shipped `StartScreen` (REF.2) instead.
 */
import { Grid2x2, Plus, Table } from "lucide-react";
import { useEffect, useMemo } from "react";
import type { MatrixOSOfficeHome } from "../../../_shared/matrix-os";
import { OfficeHome, importSlotOnce, useOfficeHome, type SlotImportBridge, type StartTemplate } from "../../../_shared/office-ui";
import type { RecentFiles } from "../session";
import { templateArt } from "./template-art";
import { SHEETS_TEMPLATES, type SheetsTemplateId } from "./templates";

const TEMPLATES: readonly StartTemplate[] = SHEETS_TEMPLATES.map((template) => ({
  id: template.id, label: template.label, description: template.description, preview: templateArt(template.id),
}));

export interface SheetsHomeScreenProps {
  officeHome: MatrixOSOfficeHome;
  bridge: SlotImportBridge;
  recents: RecentFiles;
  opening: boolean;
  onOpenPath: (path: string) => void;
  onOpenPicker: () => void;
  onTemplate: (id: SheetsTemplateId) => void;
  onImport: () => void;
}

export function SheetsHomeScreen({ officeHome, bridge, recents, opening, onOpenPath, onOpenPicker, onTemplate, onImport }: SheetsHomeScreenProps) {
  const home = useOfficeHome(officeHome, "sheets");
  const { reload } = home;
  const slotImport = useMemo(() => ({ ...bridge, officeHome }), [bridge, officeHome]);
  useEffect(() => {
    let live = true;
    void importSlotOnce(slotImport, () => recents.list()).then((imported) => {
      if (live && imported !== null && imported > 0) reload();
    });
    return () => { live = false; };
  }, [slotImport, recents, reload]);
  return (
    <OfficeHome
      appName="Sheets"
      titleIcon={<Table size={18} />}
      kind="workbook"
      newLabel="New workbook"
      noun="workbooks"
      home={home}
      templates={TEMPLATES}
      busy={opening}
      empty={{
        icon: <Grid2x2 size={24} />,
        headline: "No workbooks yet",
        description: "Start blank, import a CSV, or open an .xlsx from any source.",
        primary: { label: "New workbook", icon: <Plus size={15} aria-hidden="true" />, onClick: () => onTemplate("blank") },
        secondary: { label: "Import CSV", onClick: onImport },
      }}
      onOpen={(item) => onOpenPath(item.path)}
      onOpenPicker={onOpenPicker}
      onNew={() => onTemplate("blank")}
      onTemplate={(id) => {
        const template = SHEETS_TEMPLATES.find((entry) => entry.id === id);
        if (template) onTemplate(template.id);
      }}
    />
  );
}
