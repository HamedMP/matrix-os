/**
 * Blocks read theme tokens only (spec 2797 → Component registry). This finds
 * hex colour literals inside string or template literals. Enforced by
 * `scripts/review/check-patterns.sh` section 10 and `tests/blackboard/blocks/lint.test.ts`.
 */
const HEX_IN_STRING = /(["'`])#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\1/g;
const HEX_IN_CSS = /:\s*#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;

export interface HexHit {
  line: number;
  match: string;
}

export function findHexColors(source: string): HexHit[] {
  const hits: HexHit[] = [];
  source.split("\n").forEach((text, index) => {
    for (const pattern of [HEX_IN_STRING, HEX_IN_CSS]) {
      for (const match of text.matchAll(pattern)) {
        const hex = match[0].match(/#[0-9a-fA-F]+/)?.[0];
        if (hex && !hits.some((hit) => hit.line === index + 1 && hit.match === hex)) hits.push({ line: index + 1, match: hex });
      }
    }
  });
  return hits;
}
