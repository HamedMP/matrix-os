"use client";

export const GUARDIAN_NOTICE_COPY =
  "Matrix watches for setup problems and may send you tips. You can turn this off in Settings.";

/** One-line notice that the Onboarding Guardian may send setup tips. */
export function GuardianNotice() {
  return (
    <p
      role="note"
      className="w-full max-w-sm rounded-md border border-forest/15 bg-page-bg/95 px-3 py-2 text-left text-xs leading-5 text-forest/75 shadow-sm"
    >
      {GUARDIAN_NOTICE_COPY}
    </p>
  );
}
