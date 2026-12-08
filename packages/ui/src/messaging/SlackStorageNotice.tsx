/**
 * Spec 2795 R-S8, Figma 42.0 storage decision (3141:87643) and board note B8 (3161:111423).
 * Copy follows the 2026-12-08 decision: @mention only, so "a thread it is in" is not shown.
 */
export const SLACK_STORAGE_NOTICE_COPY = {
  title: "What Matrix stores from Slack",
  stored: "Matrix stores only messages sent to it: a DM to your rabbit or an @Matrix mention, plus its own replies.",
  transient: "It never stores Slack search results, channel history read for context, or other fetched messages. Those are used for that one run, then dropped.",
} as const;

export function SlackStorageNotice() {
  return (
    <section
      aria-labelledby="slack-storage-notice-title"
      style={{
        border: "1px solid var(--matrix-border, var(--border))",
        borderRadius: 14,
        padding: 16,
        marginBottom: 24,
      }}
    >
      <h3 id="slack-storage-notice-title" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600, margin: 0 }}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
          <path d="M9 12l2 2 4-4" />
        </svg>
        {SLACK_STORAGE_NOTICE_COPY.title}
      </h3>
      <p style={{ margin: "8px 0 0", fontSize: 13, lineHeight: 1.45 }}>{SLACK_STORAGE_NOTICE_COPY.stored}</p>
      <p style={{ margin: "4px 0 0", fontSize: 13, lineHeight: 1.45, color: "var(--matrix-muted-fg, var(--muted-foreground))" }}>
        {SLACK_STORAGE_NOTICE_COPY.transient}
      </p>
    </section>
  );
}
