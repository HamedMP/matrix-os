/** The switch's track and knob, shared by the switch block and bot.card. */
export function SwitchTrack({ on }: { on: boolean }) {
  return (
    <span aria-hidden style={{ width: 44, height: 24, flex: "none", borderRadius: 12, background: on ? "var(--ok)" : "var(--s3)", display: "flex", alignItems: "center", justifyContent: on ? "flex-end" : "flex-start", padding: 3, boxSizing: "border-box" }}>
      <span style={{ width: 18, height: 18, borderRadius: 9, background: "var(--bg)" }} />
    </span>
  );
}
