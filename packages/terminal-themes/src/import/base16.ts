// Base16 schemes (YAML: base00…base0F), mapped to ANSI the way base16-shell does.
// Only flat `key: "value"` lines are read: no anchors, aliases, tags or nesting.
// Quoted values are plain text, so `scheme: "Ocean & Night"` is a name, not an anchor.
import { assertImportSize, buildImportedTheme, hex, ThemeImportError, type ImportedTheme } from "./common.js";

const MAX_LINES = 2_000;
const KEY_VALUE = /^([A-Za-z0-9_-]{1,32})\s*:\s*(.*)$/;
// YAML quoted scalars, then an optional comment.
const QUOTED = /^(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/;
// Anchors (&), aliases (*) and tags (!) are YAML features this reader never interprets.
const YAML_REFERENCE = /[&*!]/;

export function parseBase16(text: string, fallbackName: string): ImportedTheme {
  assertImportSize(text);
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/).slice(0, MAX_LINES)) {
    if (/^\s/.test(raw) && raw.trim().startsWith("-")) throw new ThemeImportError("unsupported");
    const line = raw.trim();
    if (!line || line.startsWith("#") || line === "---") continue;
    const entry = KEY_VALUE.exec(line);
    if (!entry) {
      if (YAML_REFERENCE.test(line.split(":")[1] ?? "")) throw new ThemeImportError("unsafe");
      continue;
    }
    const quoted = QUOTED.exec(entry[2]!);
    if (quoted) {
      values.set(entry[1]!.toLowerCase(), (quoted[1] ?? quoted[2] ?? "").trim());
      continue;
    }
    // A plain scalar: comments end it, and it may not use anchors, aliases or tags.
    const plain = entry[2]!.replace(/(^|\s+)#.*$/, "").trim();
    if (YAML_REFERENCE.test(plain)) throw new ThemeImportError("unsafe");
    if (plain && !/^["']/.test(plain)) values.set(entry[1]!.toLowerCase(), plain);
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
