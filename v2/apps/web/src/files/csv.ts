export const csvLimits = { rows: 2000, columns: 100, cellChars: 500 } as const;

export type Cell = { readonly id: string; readonly text: string };
export type Row = { readonly id: string; readonly cells: readonly Cell[] };
export type Table = { readonly rows: readonly Row[]; readonly truncated: boolean };

const identify = (rows: readonly (readonly string[])[], truncated: boolean): Table => ({
  rows: rows.map((cells, row) => ({
    id: `r${row}`,
    cells: cells.map((text, column) => ({ id: `c${column}`, text })),
  })),
  truncated,
});

const cell = (value: string) =>
  value.length > csvLimits.cellChars ? `${value.slice(0, csvLimits.cellChars)}…` : value;

export const parseDelimited = (source: string, delimiter: "," | "\t", maxRows: number = csvLimits.rows): Table => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let truncated = false;
  let index = 0;

  const endField = () => {
    if (row.length < csvLimits.columns) row.push(cell(field));
    else truncated = true;
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  while (index < source.length) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"';
        index += 2;
        continue;
      }
      if (char === '"') quoted = false;
      else field += char;
      index++;
      continue;
    }
    if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) endField();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index++;
      endRow();
      if (rows.length >= maxRows) {
        return identify(rows, truncated || index + 1 < source.length);
      }
    } else field += char;
    index++;
  }
  if (field !== "" || row.length > 0) endRow();
  return identify(rows, truncated);
};

export const delimiterFor = (mime: string | undefined): "," | "\t" | undefined => {
  if (mime === "text/csv") return ",";
  if (mime === "text/tab-separated-values") return "\t";
  return undefined;
};
