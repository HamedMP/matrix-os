import { Cloud, Columns3, Folder, FolderOpen, GalleryVertical, House, LayoutGrid, List, Paperclip, Server, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "../components/button";
import { ChipButton, DocThumb, FileCard, FileListHeader, FileRow, IconSegmented, NavRow, OutlineRow, Overline, ViaChip } from "../components/files";
import { Dot } from "../components/status";
import { Board, Row } from "./Board";

const COLUMNS = [
  { id: "kind", label: "Kind", width: 90 },
  { id: "size", label: "Size", width: 70 },
  { id: "modified", label: "Modified", width: 110 },
] as const;

/** Files, Browser and Office parts (sections 70, 71, 73). */
export function FilesBoards({ notify }: { notify(message: string): void }) {
  const [nav, setNav] = useState("main");
  const [view, setView] = useState<"icons" | "list" | "columns" | "gallery">("list");
  const [row, setRow] = useState("README.md");
  const [source, setSource] = useState("home");
  return (
    <>
      <Board title="Nav row · Overline" node="3151:102745" note="Files sidebar (24px, 12px) and Office home nav (30px, 13px). Muted until selected; selected = soft fill, primary label." surface="chrome">
        <div className="flex w-[204px] flex-col gap-0.5">
          <Overline className="px-0">Favorites</Overline>
          <NavRow label="Home" icon={House} selected={nav === "home"} onClick={() => setNav("home")} />
          <NavRow label="Main computer" icon={Cloud} selected={nav === "main"} onClick={() => setNav("main")} trail={<Dot tone="done" />} />
          <NavRow label="Finance" lead={<Dot tone="failed" size={8} />} selected={nav === "finance"} onClick={() => setNav("finance")} />
          <NavRow label="Trash" icon={Trash2} selected={nav === "trash"} onClick={() => setNav("trash")} />
          <NavRow size="md" label="Pinned" icon={Paperclip} trail={<span className="type-caption text-text-muted">3</span>} selected={nav === "pinned"} onClick={() => setNav("pinned")} />
        </div>
      </Board>
      <Board title="Files list · View switcher" node="3151:102624" note="Overline header, 28px rows, 16px icon. Selected = soft fill. View switcher: sunken track, selected segment on the base surface." className="col-span-2">
        <Row><IconSegmented<typeof view> label="View" value={view} onChange={setView} options={[{ value: "icons", label: "Icons", icon: LayoutGrid }, { value: "list", label: "List", icon: List }, { value: "columns", label: "Columns", icon: Columns3 }, { value: "gallery", label: "Gallery", icon: GalleryVertical }]} /></Row>
        <div role="grid" aria-label="Files" className="flex flex-col">
          <FileListHeader columns={COLUMNS} />
          {[
            { name: "docs", kind: "Folder", size: "—", at: "Dec 7 17:40", icon: Folder },
            { name: "README.md", kind: "Markdown", size: "6 KB", at: "Dec 6 10:12", icon: FolderOpen },
            { name: "spend.csv", kind: "CSV", size: "88 KB", at: "Dec 4", icon: Folder, dot: true },
          ].map((file) => (
            <FileRow key={file.name} tabIndex={0} icon={file.icon} name={file.name} columns={COLUMNS} cells={[file.kind, file.size, file.at]} selected={row === file.name} onClick={() => setRow(file.name)} dot={file.dot ? <Dot tone="failed" size={7} /> : null} />
          ))}
        </div>
      </Board>
      <Board title="Via chip · Chips · Accent button" node="3149:103656" note="Via chip names the computer a browser tab routes through. Chips: suggestions (regular) and Sources (medium, selected = soft fill + ring). Accent button for the Office primary." className="col-span-3">
        <Row>
          <ViaChip icon={Server} label="via build-server" />
          <ChipButton icon={Sparkles} label="Redline the Acme MSA" onClick={() => notify("suggestion")} />
          {["this", "home", "org"].map((id) => (
            <ChipButton key={id} weight="medium" icon={id === "org" ? Server : House} label={id === "this" ? "This computer" : id === "home" ? "Matrix home" : "Org drive"} selected={source === id} onClick={() => setSource(id)} />
          ))}
          <Button size="sm" variant="accent" icon={Sparkles} onClick={() => notify("accent")}>Draft it</Button>
        </Row>
      </Board>
      <Board title="Doc thumb · File card · Outline row" node="3166:134394" note="Office homes: page and sheet thumbnails on the sunken well, 200px Recent cards, hairline Pinned rows." className="col-span-3">
        <Row>
          <div className="w-[220px]"><DocThumb kind="doc" size="lg" /></div>
          <FileCard kind="doc" name="contract.docx" meta="Matrix home · 2h ago" onClick={() => notify("open contract")} />
          <FileCard kind="sheet" name="model.xlsx" meta="Org drive · yesterday" onClick={() => notify("open model")} />
          <div className="flex w-[300px] flex-col gap-2">
            <OutlineRow icon={Paperclip} label="contract.docx" meta="2h ago" onClick={() => notify("pinned")} />
            <OutlineRow icon={Paperclip} label="Board memo.docx" meta="Mon" onClick={() => notify("pinned")} />
          </div>
        </Row>
      </Board>
    </>
  );
}
