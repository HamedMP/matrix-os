import { WebLinksAddon } from "@xterm/addon-web-links";
import type { Terminal } from "@xterm/xterm";
import type { StartTerminal } from "@mos/contracts";

type Location = NonNullable<StartTerminal["editor"]>;
type Open = (target: Location | URL) => void;

export const locationOf = (raw: string): Location | URL | undefined => {
  if (raw.length > 4096 || /\p{Cc}/u.test(raw)) return;
  if (/^https?:\/\//i.test(raw)) {
    if (!URL.canParse(raw)) return;
    const url = new URL(raw);
    if (!url.username && !url.password) return url;
    return;
  }
  let text = raw;
  if (raw.startsWith("file://")) {
    if (!URL.canParse(raw)) return;
    const url = new URL(raw);
    try {
      text = decodeURIComponent(url.pathname);
    } catch (error) {
      if (error instanceof URIError) return;
      throw error;
    }
  }
  const match = /^([^:\p{Cc}]+?)(?::([1-9]\d{0,7})(?::([1-9]\d{0,7}))?)?$/u.exec(text);
  const path = match?.[1];
  if (!path || path.startsWith("-") || path.endsWith("/") || (!path.includes("/") && !path.includes(".") && !match[2]))
    return;
  return { path, line: Number(match[2] ?? 1), column: Number(match[3] ?? 1) };
};

const words = /(?:^|[\s([<=])(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s()[\]<>"',;`]+))/gu;
export const pathsOnLine = (text: string) => {
  const links = [];
  for (const match of text.matchAll(words)) {
    const raw = match[1] ?? match[2] ?? match[3]?.replace(/[.:!?]+$/, "");
    if (!raw || (!raw.includes("/") && !/:\d+$/.test(raw) && !/\.[a-z][\w-]*$/i.test(raw))) continue;
    const target = locationOf(raw);
    if (!target || target instanceof URL) continue;
    const offset = match.index + match[0].indexOf(raw);
    links.push({ raw, target, offset });
  }
  return links;
};

export const activateLink = (open: Open) => (event: MouseEvent, raw: string) => {
  if (!event.metaKey || event.button !== 0) return;
  const target = locationOf(raw);
  if (target) open(target);
};

export const terminalLinks = (terminal: Terminal, open: Open) => {
  terminal.loadAddon(new WebLinksAddon(activateLink(open)));
  return terminal.registerLinkProvider({
    provideLinks(row, callback) {
      const buffer = terminal.buffer.active;
      let first = row - 1;
      while (first > 0 && row - first < 64 && buffer.getLine(first)?.isWrapped) first--;
      let text = "";
      const cells: { x: number; y: number }[] = [];
      for (let y = first; y < first + 128 && text.length <= 8192; y++) {
        const line = buffer.getLine(y);
        if (!line || (y > first && !line.isWrapped)) break;
        for (let x = 0; x < terminal.cols; x++) {
          const cell = line.getCell(x);
          if (!cell?.getWidth()) continue;
          const part = cell.getChars() || " ";
          for (let i = 0; i < part.length; i++) cells.push({ x: x + 1, y: y + 1 });
          text += part;
        }
      }
      callback(
        pathsOnLine(text).flatMap(({ raw, offset }) => {
          const start = cells[offset],
            end = cells[offset + raw.length - 1];
          return start && end && row >= start.y && row <= end.y
            ? [{ text: raw, range: { start, end }, activate: activateLink(open) }]
            : [];
        }),
      );
    },
  });
};
