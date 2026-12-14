export type Inline =
  | { readonly id: number; readonly type: "text"; readonly text: string }
  | { readonly id: number; readonly type: "code"; readonly text: string }
  | { readonly id: number; readonly type: "strong" | "em" | "del"; readonly children: readonly Inline[] }
  | { readonly id: number; readonly type: "link"; readonly href: string | null; readonly children: readonly Inline[] }
  | { readonly id: number; readonly type: "image"; readonly alt: string }
  | { readonly id: number; readonly type: "break" };

export type Ids = { next: number };

const safeSchemes = new Set(["http:", "https:", "mailto:"]);

export const safeHref = (raw: string): string | null => {
  try {
    const url = new URL(raw);
    return safeSchemes.has(url.protocol) ? url.href : null;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
};

const rules: readonly {
  readonly pattern: RegExp;
  readonly build: (match: RegExpExecArray, ids: Ids, depth: number) => Inline;
  readonly url?: boolean;
}[] = [
  { pattern: /\\([!-/:-@[-`{-~])/y, build: (m, ids) => ({ id: ids.next++, type: "text", text: m[1] ?? "" }) },
  {
    pattern: /(`{1,8})([\s\S]{0,2000}?[^`])\1(?!`)/y,
    build: (m, ids) => ({ id: ids.next++, type: "code", text: (m[2] ?? "").replace(/\n/g, " ").trim() }),
  },
  {
    pattern: /!\[([^\]]{0,500})\]\([^)]{0,2000}\)/y,
    build: (m, ids) => ({ id: ids.next++, type: "image", alt: m[1] ?? "" }),
  },
  {
    pattern: /\[([^\]]{1,500})\]\(\s*<?([^)\s>]{0,2000})>?(?:\s+"[^"]{0,200}")?\s*\)/y,
    build: (m, ids, depth) => ({
      id: ids.next++,
      type: "link",
      href: safeHref(m[2] ?? ""),
      children: parseInline(m[1] ?? "", ids, depth + 1),
    }),
  },
  {
    pattern: /<(https?:\/\/[^\s>]+|mailto:[^\s>]+)>/y,
    build: (m, ids) => ({
      id: ids.next++,
      type: "link",
      href: safeHref(m[1] ?? ""),
      children: [{ id: ids.next++, type: "text", text: m[1] ?? "" }],
    }),
  },
  {
    pattern: /https?:\/\/[^\s<]*[^\s<.,:;"')\]]/y,
    url: true,
    build: (m, ids) => ({
      id: ids.next++,
      type: "link",
      href: safeHref(m[0]),
      children: [{ id: ids.next++, type: "text", text: m[0] }],
    }),
  },
  {
    pattern: /(\*\*|__)(?=\S)([\s\S]{0,500}?\S)\1/y,
    build: (m, ids, depth) => ({ id: ids.next++, type: "strong", children: parseInline(m[2] ?? "", ids, depth + 1) }),
  },
  {
    pattern: /~~(?=\S)([\s\S]{0,500}?\S)~~/y,
    build: (m, ids, depth) => ({ id: ids.next++, type: "del", children: parseInline(m[1] ?? "", ids, depth + 1) }),
  },
  {
    pattern: /(\*|_)(?=\S)([\s\S]{0,500}?\S)\1(?![*_\w])/y,
    build: (m, ids, depth) => ({ id: ids.next++, type: "em", children: parseInline(m[2] ?? "", ids, depth + 1) }),
  },
  { pattern: /(?: {2,}|\\)\n/y, build: (_m, ids) => ({ id: ids.next++, type: "break" }) },
];

const maxDepth = 8;
const special = /[\\`![<h*_~ \n]/;

export const parseInline = (source: string, ids: Ids, depth = 0): Inline[] => {
  if (depth > maxDepth) return [{ id: ids.next++, type: "text", text: source }];
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ id: ids.next++, type: "text", text });
    text = "";
  };
  let at = 0;
  while (at < source.length) {
    const char = source[at] ?? "";
    let matched = false;
    if (special.test(char)) {
      const atWordStart = /[\s([{"']/.test(text.at(-1) ?? " ");
      for (const rule of rules) {
        if (rule.url && !atWordStart) continue;
        rule.pattern.lastIndex = at;
        const match = rule.pattern.exec(source);
        if (!match) continue;
        flush();
        out.push(rule.build(match, ids, depth));
        at += match[0].length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    text += char === "\n" ? " " : char;
    at += 1;
  }
  flush();
  return out;
};
