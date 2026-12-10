/** Use the first two words, or two letters of a single-word name. */
export function organizationInitials(name: string): string {
  const [first, second] = name.normalize("NFC").match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  if (!first) return "O";
  const initials = second ? [Array.from(first)[0], Array.from(second)[0]] : Array.from(first).slice(0, 2);
  return initials.join("").toUpperCase();
}
