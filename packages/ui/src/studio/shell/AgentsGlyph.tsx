/** Agents rail glyph `3179:177808`: three nodes joined, drawn in currentColor. */
export function AgentsGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden>
      <circle cx="4" cy="4" r="2" />
      <circle cx="12" cy="4" r="2" />
      <circle cx="8" cy="12" r="2" />
      <path d="M5.2 5.6 7 10.2M10.8 5.6 9 10.2M6 4h4" />
    </svg>
  );
}
