/**
 * The Docs home on the Studio v2 design (Figma H.1 `3166:134394`), shown when
 * `studio_v2 && studio_v2_office` is on. With the flag off or undecided Docs
 * renders the shipped `StartScreen` (REF.4) instead.
 */
import { FileText } from "lucide-react";
import { useEffect } from "react";
import type { MatrixOSOfficeHome } from "../../../_shared/matrix-os";
import { OfficeHome, importSlotOnce, useOfficeHome, type SlotImportBridge, type StartTemplate } from "../../../_shared/office-ui";
import type { RecentFile, SessionError } from "../session/index";
import { templateArt } from "./template-art";
import { DOCS_TEMPLATES, type DocsTemplateId } from "./templates";

const TEMPLATES: readonly StartTemplate[] = DOCS_TEMPLATES.map((template) => ({
  id: template.id, label: template.label, description: template.description, preview: templateArt(template.id),
}));

export interface DocsHomeScreenProps {
  officeHome: MatrixOSOfficeHome;
  /** Moves the old recents slot into the home once (spec 2788 §5). */
  slotImport: SlotImportBridge & { listRecents: () => Promise<readonly RecentFile[]> };
  loading: boolean;
  error: SessionError | null;
  onOpenPath: (path: string) => void;
  onOpenPicker: () => void;
  onNewBlank: () => void;
  onTemplate: (id: DocsTemplateId) => void;
}

export function DocsHomeScreen({ officeHome, slotImport, loading, error, onOpenPath, onOpenPicker, onNewBlank, onTemplate }: DocsHomeScreenProps) {
  const home = useOfficeHome(officeHome, "docs");
  const { reload } = home;
  useEffect(() => {
    let live = true;
    void importSlotOnce(slotImport, slotImport.listRecents).then((imported) => {
      if (live && imported !== null && imported > 0) reload();
    });
    return () => { live = false; };
  }, [slotImport, reload]);
  return (
    <OfficeHome
      appName="Docs"
      titleIcon={<FileText size={18} />}
      kind="document"
      newLabel="New document"
      noun="documents"
      home={home}
      templates={TEMPLATES}
      busy={loading}
      notice={error !== null && (
        <div role="alert" className="oui-start__alert">
          <strong>The document could not be opened.</strong>
          <span>{error.message} The file was not changed.</span>
        </div>
      )}
      onOpen={(item) => onOpenPath(item.path)}
      onOpenPicker={onOpenPicker}
      onNew={onNewBlank}
      onTemplate={(id) => {
        const template = DOCS_TEMPLATES.find((entry) => entry.id === id);
        if (template) onTemplate(template.id);
      }}
    />
  );
}
