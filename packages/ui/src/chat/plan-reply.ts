/** What the Plan card (Figma 83.5) shows of a Plan reply: a heading as the title and the numbered list as the steps. */
export interface PlanReplySummary {
  title?: string;
  steps?: string[];
}

const HEADING = /^#{1,6}\s+(.+?)\s*#*\s*$/;
const ITEM = /^\d{1,3}[.)]\s+(.*)$/;
const INTRO_MAX = 160;

function plain(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/\s+/g, " ").trim();
}

/**
 * Steps only when the reply is a plan list: an optional heading (the title), at most one short intro line ending with
 * ":", then a top-level numbered list and nothing after it. Anything else returns no steps, so the card shows the
 * whole reply and nothing is dropped.
 */
export function parsePlanReply(markdown: string): PlanReplySummary {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let index = 0;
  const skipBlank = () => { while (index < lines.length && !lines[index]!.trim()) index += 1; };
  skipBlank();
  const heading = lines[index]?.match(HEADING);
  const title = heading ? plain(heading[1]!) : undefined;
  if (heading) { index += 1; skipBlank(); }
  const intro = lines[index]?.trim();
  if (intro && !ITEM.test(intro) && intro.endsWith(":") && intro.length <= INTRO_MAX) { index += 1; skipBlank(); }

  const steps: string[] = [];
  let blankBefore = false;
  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (!line.trim()) { blankBefore = true; continue; }
    const item = line.match(ITEM);
    if (item) { steps.push(item[1]!); blankBefore = false; continue; }
    // Indented lines continue the item; an unindented line continues it only without a blank line between.
    if (steps.length === 0 || (blankBefore && !/^\s/.test(line))) return {};
    steps[steps.length - 1] += ` ${line.trim()}`;
  }
  if (steps.length === 0) return {};
  return { ...(title ? { title } : {}), steps: steps.map(plain) };
}
