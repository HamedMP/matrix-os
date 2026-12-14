export type TriggerKind = "path" | "slash" | "skill";

export type Trigger = {
  readonly kind: TriggerKind;
  readonly query: string;
  readonly start: number;
  readonly end: number;
};

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

export const detectTrigger = (text: string, cursor: number): Trigger | null => {
  const end = Math.max(0, Math.min(text.length, cursor));
  let start = end;
  while (start > 0 && !isSpace(text[start - 1])) start--;
  const token = text.slice(start, end);
  const query = token.slice(1);
  if (token.startsWith("/")) {
    if (start !== 0 || query.includes("/")) return null;
    return { kind: "slash", query, start, end };
  }
  if (token.startsWith("$")) {
    if (/^\d/.test(query) || query.includes("$")) return null;
    return { kind: "skill", query, start, end };
  }
  if (token.startsWith("@")) {
    if (/^\d+(?::\d+)?$/.test(query) || query.includes("@")) return null;
    return { kind: "path", query, start, end };
  }
  return null;
};

export const mentionOf = (path: string) => (/\s|"/.test(path) ? `@"${path.replace(/"/g, '\\"')}"` : `@${path}`);

export const replaceTrigger = (text: string, trigger: Trigger, replacement: string) => {
  const after = text.slice(trigger.end);
  const glue = after.startsWith(" ") || replacement.endsWith(" ") ? "" : " ";
  const tail = replacement.endsWith(" ") && after.startsWith(" ") ? after.slice(1) : after;
  const value = `${text.slice(0, trigger.start)}${replacement}${glue}${tail}`;
  return { value, cursor: trigger.start + replacement.length + glue.length };
};
