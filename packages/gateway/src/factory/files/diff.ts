/** A small line diff for version comparison (files are ≤ 64 KiB, so a bounded LCS is enough). */
const MAX_CELLS = 4_000_000;

/** Unified-style diff: lines prefixed with ` `, `-` or `+`, under a `--- vA` / `+++ vB` header. */
export function diffLines(a: string, b: string, labels: { a: string; b: string }): string {
  const left = a.split("\n");
  const right = b.split("\n");
  const header = [`--- ${labels.a}`, `+++ ${labels.b}`];
  if (left.length * right.length > MAX_CELLS) {
    return [...header, ...left.map((line) => `-${line}`), ...right.map((line) => `+${line}`)].join("\n");
  }
  const width = right.length + 1;
  const table = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      table[i * width + j] = left[i] === right[j]
        ? table[(i + 1) * width + j + 1]! + 1
        : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      out.push(` ${left[i]}`);
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      out.push(`-${left[i++]}`);
    } else {
      out.push(`+${right[j++]}`);
    }
  }
  while (i < left.length) out.push(`-${left[i++]}`);
  while (j < right.length) out.push(`+${right[j++]}`);
  return [...header, ...out].join("\n");
}
