// A bounded reader for XML property lists (.itermcolors, iTerm2 exports).
// No DOMParser and no DTD processing: a DOCTYPE may only be Apple's standard
// one, any ENTITY declaration is refused, nesting is capped at 32.
import { assertImportSize, ThemeImportError } from "./common.js";

export type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };

const MAX_DEPTH = 32;
const MAX_NODES = 50_000;
const DECODE: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": "\"", "&apos;": "'" };

function decode(text: string): string {
  return text.replace(/&(lt|gt|amp|quot|apos);/g, (entity) => DECODE[entity]!);
}

export function parsePlistXml(text: string): PlistValue {
  assertImportSize(text);
  if (/<!ENTITY/i.test(text)) throw new ThemeImportError("unsafe");
  const body = text.replace(/<\?xml[^?]*\?>/, "").replace(/<!DOCTYPE\s+plist[^>]*>/i, "").replace(/<!--[\s\S]*?-->/g, "");
  if (/<!DOCTYPE/i.test(body)) throw new ThemeImportError("unsafe");
  // Tags lose their attributes (`<plist version="1.0">` reads as `<plist>`); text stays as is.
  const tokens = (body.match(/<\/?[A-Za-z]+(?:\s[^<>]*)?\/?>|[^<]+/g) ?? []).map((token) => {
    const tag = /^<(\/?)([A-Za-z]+)(?:\s[^<>]*?)?(\/?)>$/.exec(token);
    return tag ? `<${tag[1]}${tag[2]}${tag[3]}>` : token;
  });
  if (tokens.length > MAX_NODES) throw new ThemeImportError("too_large");
  let at = 0;
  const skipSpace = () => { while (at < tokens.length && /^\s+$/.test(tokens[at]!)) at += 1; };
  const expect = (tag: string) => { skipSpace(); if (tokens[at] !== tag) throw new ThemeImportError("invalid"); at += 1; };
  const textUntil = (close: string): string => {
    let out = "";
    while (at < tokens.length && tokens[at] !== close) { out += tokens[at]!; at += 1; }
    expect(close);
    return decode(out.trim());
  };
  const value = (depth: number): PlistValue => {
    if (depth > MAX_DEPTH) throw new ThemeImportError("unsafe");
    skipSpace();
    const tag = tokens[at++];
    switch (tag) {
      case "<dict>": {
        const dict: { [key: string]: PlistValue } = {};
        for (;;) {
          skipSpace();
          if (tokens[at] === "</dict>") { at += 1; return dict; }
          expect("<key>");
          const key = textUntil("</key>");
          dict[key] = value(depth + 1);
        }
      }
      case "<array>": {
        const list: PlistValue[] = [];
        for (;;) {
          skipSpace();
          if (tokens[at] === "</array>") { at += 1; return list; }
          list.push(value(depth + 1));
        }
      }
      case "<string>": return textUntil("</string>");
      case "<real>": case "<integer>": {
        const number = Number(textUntil(tag === "<real>" ? "</real>" : "</integer>"));
        if (!Number.isFinite(number)) throw new ThemeImportError("invalid");
        return number;
      }
      case "<true/>": return true;
      case "<false/>": return false;
      case "<dict/>": return {};
      case "<array/>": return [];
      case "<string/>": return "";
      default: throw new ThemeImportError("invalid");
    }
  };
  expect("<plist>");
  const root = value(0);
  expect("</plist>");
  return root;
}
