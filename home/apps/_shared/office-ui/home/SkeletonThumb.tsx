/**
 * A card thumbnail from the gateway's skeleton (spec 2788 HOME-4): line
 * shapes for a document, a cell grid for a workbook. It draws shapes only;
 * the skeleton never carries text. Without one, a plain page is drawn.
 */
import type { OfficeHomeThumbnail } from "../../matrix-os";
import { FileThumb } from "../FileThumb";

const LINE_HEIGHT: Record<"title" | "heading" | "body", number> = { title: 5, heading: 4, body: 2.4 };

export function SkeletonThumb({ thumbnail, kind }: { thumbnail: OfficeHomeThumbnail | null | undefined; kind: "document" | "workbook" }) {
  if (!thumbnail) return <FileThumb kind={kind} />;
  if (thumbnail.kind === "document") {
    let y = 10;
    return (
      <svg className="oui-skeleton-thumb oui-skeleton-thumb--doc" viewBox="0 0 96 124" aria-hidden="true">
        <rect className="oui-skeleton-thumb__page" x="0.5" y="0.5" width="95" height="123" rx="2" />
        {thumbnail.lines.map((line, index) => {
          const height = LINE_HEIGHT[line.role];
          const top = y;
          y += height + (line.role === "body" ? 3.6 : 5);
          if (top + height > 118) return null;
          return <rect key={index} className={`oui-skeleton-thumb__line oui-skeleton-thumb__line--${line.role}`} x="10" y={top} width={Math.max(4, 76 * line.width)} height={height} rx="1" />;
        })}
      </svg>
    );
  }
  const cell = 10;
  const width = Math.max(1, thumbnail.cols) * cell;
  const height = Math.max(1, thumbnail.rows) * 7;
  return (
    <svg className="oui-skeleton-thumb oui-skeleton-thumb--sheet" viewBox={`0 0 ${width + 2} ${height + 2}`} aria-hidden="true">
      <rect className="oui-skeleton-thumb__page" x="0.5" y="0.5" width={width + 1} height={height + 1} rx="1.5" />
      {Array.from(thumbnail.filled, (bit, index) => {
        const row = Math.floor(index / thumbnail.cols);
        const col = index % thumbnail.cols;
        const header = thumbnail.headerRow && row === 0;
        return bit === "1"
          ? <rect key={index} className={header ? "oui-skeleton-thumb__header" : "oui-skeleton-thumb__cell"} x={1.5 + col * cell + 1} y={1.5 + row * 7 + 1.5} width={cell - 3} height="3.2" rx=".8" />
          : null;
      })}
    </svg>
  );
}
