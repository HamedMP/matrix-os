import { ArrowLeft, FileText } from "lucide-react";
import { Cut, Icon } from "../ui/index.js";

export function FileView({ file, onBack }: { file: { path: string; computer: string; text: string }; onBack(): void }) {
  return <section className="st-lib-page st-lib-file-view ph-no-capture" aria-label="File preview">
    <header>
      <Icon label="Back to terminal" icon={ArrowLeft} action={onBack} /><FileText aria-hidden />
      <Cut>{file.path.split("/").at(-1) || "Open file"}</Cut><small>{file.computer}</small><span className="st-lib-page-spacer" /><small>Read only</small>
    </header>
    <div className="st-lib-file-path">{file.path}</div>
    <pre className="st-lib-source-viewer">{file.text}</pre>
  </section>;
}
