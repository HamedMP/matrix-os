export type ByteRange = { readonly start: number; readonly end: number };

const single = /^bytes=(\d{0,16})-(\d{0,16})$/;

export const parseRange = (header: string | null, size: number): ByteRange | "unsatisfiable" | null => {
  if (header === null) return null;
  const match = single.exec(header.trim());
  if (!match) return null;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return null;
  if (first === "") {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return "unsatisfiable";
  if (last === "") return { start, end: size - 1 };
  const end = Number(last);
  if (end < start) return null;
  return { start, end: Math.min(end, size - 1) };
};
