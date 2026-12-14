import type { ReactNode } from "react";

type FileIconKind =
  | "folder"
  | "markdown"
  | "document"
  | "text"
  | "code"
  | "web"
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "sheet"
  | "slides"
  | "archive"
  | "app"
  | "link";

const page = "M8 2h12l8 8v18a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z";
const fold = "M20 2v6a2 2 0 0 0 2 2h6";

const Line = ({ d, className }: { readonly d: string; readonly className: string }) => (
  <path d={d} className={className} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
);

const Badge = ({ label, className }: { readonly label: string | undefined; readonly className: string }) => (
  <>
    <rect x={3} y={17} width={20} height={9} rx={2} className={className} />
    {label ? (
      <text x={13} y={23.6} textAnchor="middle" fontSize={6} className="fill-background font-semibold tracking-wide">
        {label.slice(0, 4)}
      </text>
    ) : null}
  </>
);

const rows = [13, 17, 21] as const;

const glyphs: Readonly<Record<Exclude<FileIconKind, "folder">, (label: string | undefined) => ReactNode>> = {
  markdown: () => (
    <>
      <Line d="M10 24v-9l3.5 4.5L17 15v9" className="stroke-file-doc" />
      <Line d="M22 15v9m-3-3 3 3 3-3" className="stroke-file-doc" />
    </>
  ),
  document: () => (
    <>
      {rows.map((y) => (
        <rect key={y} x={10} y={y} width={y === 21 ? 9 : 14} height={2} rx={1} className="fill-file-doc" />
      ))}
    </>
  ),
  text: () => (
    <>
      {[13, 17, 21, 25].map((y) => (
        <rect key={y} x={10} y={y} width={y === 25 ? 8 : 14} height={1.6} rx={0.8} className="fill-muted-foreground" />
      ))}
    </>
  ),
  code: (label) =>
    label ? (
      <>
        <Line d="M13 12.5 10 15.5l3 3m8-6 3 3-3 3" className="stroke-file-code" />
        <text x={17} y={27} textAnchor="middle" fontSize={6.5} className="fill-file-code font-bold">
          {label.slice(0, 4)}
        </text>
      </>
    ) : (
      <Line d="M13 15l-3.5 4 3.5 4m8-8 3.5 4-3.5 4m-2.5-9.5-3 11" className="stroke-file-code" />
    ),
  web: () => (
    <>
      <circle cx={17} cy={19} r={6.5} className="stroke-file-doc" fill="none" strokeWidth={1.8} />
      <Line d="M10.5 19h13M17 12.5c-2.4 2.8-2.4 10.2 0 13m0-13c2.4 2.8 2.4 10.2 0 13" className="stroke-file-doc" />
    </>
  ),
  image: () => (
    <>
      <rect x={9} y={12} width={16} height={14} rx={2} className="fill-file-image" opacity={0.18} />
      <circle cx={13.5} cy={16} r={1.8} className="fill-file-image" />
      <path d="M9 26l5.5-6.5 3 3.5 2.5-3 5 6z" className="fill-file-image" />
    </>
  ),
  video: () => (
    <>
      <rect x={9} y={13} width={16} height={12} rx={2.5} className="fill-file-video" />
      <path d="M15.2 16.3v5.4l4.6-2.7z" className="fill-background" />
    </>
  ),
  audio: () => (
    <>
      <path d="M14 15.2 23 13v2.6l-9 2.2z" className="fill-file-audio" />
      <rect x={14} y={15} width={1.8} height={9} className="fill-file-audio" />
      <rect x={21.2} y={13} width={1.8} height={9} className="fill-file-audio" />
      <circle cx={12.6} cy={24.2} r={2.4} className="fill-file-audio" />
      <circle cx={19.8} cy={22.2} r={2.4} className="fill-file-audio" />
    </>
  ),
  pdf: (label) => <Badge label={label} className="fill-file-pdf" />,
  sheet: () => (
    <>
      {rows.flatMap((y) =>
        [9.5, 17.5].map((x) => (
          <rect key={`${x}-${y}`} x={x} y={y} width={7} height={3} rx={0.6} className="fill-file-sheet" />
        )),
      )}
    </>
  ),
  slides: () => (
    <>
      <rect x={9} y={12.5} width={16} height={10} rx={1.5} className="fill-file-slides" />
      <path d="M13 20v-2m4 2v-4m4 4v-3" className="stroke-background" strokeWidth={1.8} strokeLinecap="round" />
      <Line d="M17 22.5V26m-3 0h6" className="stroke-file-slides" />
    </>
  ),
  archive: () => (
    <>
      {[2.5, 6.5, 10.5, 14.5].map((y, step) => (
        <rect
          key={y}
          x={step % 2 === 0 ? 14 : 16}
          y={y}
          width={2.5}
          height={2}
          rx={0.5}
          className="fill-file-archive"
        />
      ))}
      <rect
        x={13.5}
        y={18}
        width={6}
        height={7}
        rx={1.5}
        className="stroke-file-archive"
        fill="none"
        strokeWidth={1.8}
      />
      <rect x={15.6} y={20.5} width={1.8} height={2} rx={0.5} className="fill-file-archive" />
    </>
  ),
  app: () => (
    <>
      <path d="M17 12.5l5.6 3.2v6.6L17 25.5l-5.6-3.2v-6.6z" className="fill-muted-foreground" />
      <circle cx={17} cy={19} r={2.1} className="fill-card" />
    </>
  ),
  link: () => (
    <Line
      d="M15.5 21.5 18.5 18.5M14 17.5l-1.5 1.5a2.8 2.8 0 0 0 4 4L18 21.5m2-1 1.5-1.5a2.8 2.8 0 0 0-4-4L16 16.5"
      className="stroke-muted-foreground"
    />
  ),
};

const Folder = () => (
  <>
    <path
      d="M3 8.5a2.5 2.5 0 0 1 2.5-2.5h6.3a2 2 0 0 1 1.4.6L15.6 9H26.5A2.5 2.5 0 0 1 29 11.5v13a2.5 2.5 0 0 1-2.5 2.5h-21A2.5 2.5 0 0 1 3 24.5z"
      className="fill-file-folder"
      opacity={0.6}
    />
    <path
      d="M3 14a2.5 2.5 0 0 1 2.5-2.5h21A2.5 2.5 0 0 1 29 14v10.5a2.5 2.5 0 0 1-2.5 2.5h-21A2.5 2.5 0 0 1 3 24.5z"
      className="fill-file-folder"
    />
    <path d="M5.5 13h21" className="stroke-background" strokeWidth={0.8} opacity={0.45} />
  </>
);

type FileIconProps = { readonly kind: FileIconKind; readonly label?: string };

const FileIcon = ({ kind, label }: FileIconProps) => (
  <svg viewBox="0 0 32 32" aria-hidden="true" data-file-icon={kind} className="shrink-0">
    {kind === "folder" ? (
      <Folder />
    ) : (
      <>
        <path
          d={page}
          className="fill-card stroke-input"
          strokeWidth={1.5}
          strokeDasharray={kind === "link" ? "3 2" : undefined}
        />
        <path d={fold} className="fill-muted stroke-input" strokeWidth={1.5} strokeLinejoin="round" />
        {glyphs[kind](label)}
      </>
    )}
  </svg>
);

export { FileIcon, type FileIconKind };
