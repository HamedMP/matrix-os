// Base16 schemes (YAML: base00…base0F), mapped to ANSI the way base16-shell does.
// Only flat `key: "value"` lines are read: no anchors, aliases, tags or nesting.
import { assertImportSize, buildImportedTheme, hex, ThemeImportError, type ImportedTheme } from "./common.js";

const MAX_LINES = 2_000;

export function parseBase16(text: string, fallbackName: string): ImportedTheme {
  assertImportSize(text);
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/).slice(0, MAX_LINES)) {
    if (/^\s/.test(raw) && raw.trim().startsWith("-")) throw new ThemeImportError("unsupported");
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#") || line === "---") continue;
    if (/[&*!]/.test(line.split(":")[1] ?? "")) throw new ThemeImportError("unsafe");
    // YAML scalars: double-quoted, single-quoted or plain.
    const match = /^([A-Za-z0-9_-]{1,32})\s*:\s*(?:"([^"]*)"|'([^']*)'|([^"'\s][^"']*?))\s*$/.exec(line);
    if (match) values.set(match[1]!.toLowerCase(), (match[2] ?? match[3] ?? match[4] ?? "").trim());
  }
  const base = (n: string) => hex(values.get(`base0${n}`) ?? values.get(`base0${n.toLowerCase()}`));
  if (!base("0") || !base("5")) throw new ThemeImportError("unsupported");
  const b = (n: string) => base(n)!;
  return buildImportedTheme({
    name: values.get("scheme") ?? values.get("name") ?? fallbackName,
    background: b("0"),
    foreground: b("5"),
    cursor: b("5"),
    selection: b("2"),
    ansi: {
      black: b("0"), red: b("8"), green: b("B"), yellow: b("A"), blue: b("D"), magenta: b("E"), cyan: b("C"), white: b("5"),
      brightBlack: b("3"), brightRed: b("8"), brightGreen: b("B"), brightYellow: b("A"), brightBlue: b("D"), brightMagenta: b("E"), brightCyan: b("C"), brightWhite: b("7"),
    },
  });
}
