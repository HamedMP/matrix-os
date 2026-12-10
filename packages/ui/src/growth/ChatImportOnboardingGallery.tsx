"use client";

import { useState } from "react";
import type { ExportSourceKind } from "@matrix-os/contracts/growth";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { ImportSourcesList } from "../chat-import/ImportSourcesList.js";
import "./chat-import-onboarding.css";

const fileIcon = new URL("../chat-import/import-file.svg", import.meta.url).href;
const archives: Record<ExportSourceKind, string> = {
  chatgpt_export: "chatgpt-export.zip · 184 MB",
  claude_export: "claude-export.zip",
  gemini_takeout: "gemini-takeout.zip",
};

/** Figma 81.10 (3210:185006), with a sample archive and no file access. */
export function ChatImportOnboardingGallery({ onContinue }: { onContinue: () => void }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<ExportSourceKind>("chatgpt_export");
  return (
    <section className="st-gallery-board" aria-label="81.10 Bring your chat history">
      <Button tone="studio" variant="outline" onClick={() => { setSource("chatgpt_export"); setOpen(true); }}>
        Preview chat import
      </Button>
      <Dialog tone="studio" className="growth-import-dialog ph-no-capture" aria-label="Bring your chat history"
        overlayStyle={{ marginBlockStart: "min(110px, 12vh)" }} open={open} onClose={() => setOpen(false)}>
        <header className="growth-import-heading">
          <h2>Bring your chat history</h2>
          <p>Import past chats. You review before saving.</p>
        </header>
        <ImportSourcesList library={null} exportsEnabled onboarding={{ selected: source, onSelect: setSource }} />
        <div className="growth-import-progress">
          <div>
            <img src={fileIcon} alt="" width={14} height={14} />
            <span>{archives[source]}</span><span>62%</span>
          </div>
          <progress aria-label="Sample archive progress" value={62} max={100} />
          <small>1,240 chats · sample processed locally, never uploaded</small>
        </div>
        <footer className="growth-import-dialog-actions">
          <Button tone="studio" variant="ghost" onClick={() => setOpen(false)}>Skip for now</Button>
          <Button tone="studio" onClick={() => { setOpen(false); onContinue(); }}>Continue</Button>
        </footer>
      </Dialog>
    </section>
  );
}
