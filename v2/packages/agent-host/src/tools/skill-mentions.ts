const scriptPunctuation = String.raw`(?=[　-〿＀-￯،؛؟۔])[\p{P}\p{S}]`;
const trailingPunctuation = `.,;:!?…)\\]}"'’”»`;
const trailingEnd = String.raw`\s|$|${scriptPunctuation}`;
const trailingBoundary = String.raw`(?=${trailingEnd}|[${trailingPunctuation}]+(?=${trailingEnd}))`;
const mentionSource = String.raw`(^|\s|${scriptPunctuation})\p{Sc}(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?![a-zA-Z0-9_-]|:[a-zA-Z0-9_-]))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9_-]*(?::[a-zA-Z0-9_-]+)*)`;

export const skillMentionPattern = () => new RegExp(`${mentionSource}${trailingBoundary}`, "gu");

export type SkillMention = { readonly name: string; readonly start: number; readonly end: number };

export function skillMentions(text: string, known: (name: string) => boolean): SkillMention[] {
  return [...text.matchAll(skillMentionPattern())].flatMap((match) => {
    const name = match[2] ?? "";
    if (!known(name)) return [];
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    return [{ name, start, end: (match.index ?? 0) + match[0].length }];
  });
}

export type ClaudeSkillDispatch = { readonly leadingText: string | undefined; readonly commandText: string };

export function planClaudeSkillDispatch(
  prompt: string,
  known: (name: string) => boolean,
): ClaudeSkillDispatch | undefined {
  const mentions = skillMentions(prompt, known);
  const last = mentions.at(-1);
  if (!last) return undefined;
  let inline = "";
  let cursor = 0;
  for (const mention of mentions) {
    inline += `${prompt.slice(cursor, mention.start)}/${mention.name}`;
    cursor = mention.end;
  }
  inline = `${inline}${prompt.slice(cursor)}`.trimEnd();
  const trailing = prompt.slice(last.end);
  const separator = trailing.length > 0 && !/^\s/.test(trailing) ? " " : "";
  return {
    leadingText: prompt.slice(0, last.start).trim().length > 0 ? inline : undefined,
    commandText: `/${last.name}${separator}${trailing}`.trimEnd(),
  };
}
