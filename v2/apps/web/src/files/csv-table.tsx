import type { Table } from "./csv";

type CsvTableProps = { readonly table: Table; readonly limit?: number; readonly fill?: boolean };

export const CsvTable = ({ table, limit, fill = false }: CsvTableProps) => {
  const [header, ...rows] = table.rows;
  if (header === undefined) return <p className="text-small text-muted-foreground">This table is empty.</p>;
  const shown = limit === undefined ? rows : rows.slice(0, limit);
  const more = rows.length - shown.length;
  return (
    <div
      className={
        fill ? "min-h-0 w-full flex-1 overflow-auto" : "w-full overflow-hidden rounded-md border border-border"
      }
    >
      <table className="w-full border-collapse text-left text-small tabular-nums">
        <thead className={fill ? "sticky top-0 z-10" : undefined}>
          <tr className="border-b border-border bg-muted">
            {header.cells.map((cell) => (
              <th key={cell.id} scope="col" className="max-w-60 truncate px-2 py-1 font-medium whitespace-nowrap">
                {cell.text}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id} className="border-b border-border last:border-b-0">
              {header.cells.map((column, position) => (
                <td key={column.id} className="max-w-60 truncate px-2 py-1 whitespace-nowrap">
                  {row.cells[position]?.text ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {more > 0 || table.truncated ? (
        <p className="border-t border-border px-2 py-1 text-caption text-muted-foreground">
          {table.truncated ? "Showing the first rows of a large table." : `${more} more ${more === 1 ? "row" : "rows"}`}
        </p>
      ) : null}
    </div>
  );
};
