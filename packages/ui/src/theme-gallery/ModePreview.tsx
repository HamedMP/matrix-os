import type { ThemeActive } from "@matrix-os/contracts/theme-file";

/** Miniature Studio chrome for the Appearance picker. System follows the OS. */
export function ModePreview({ mode }: { mode: ThemeActive["mode"] }) {
  return (
    <span
      aria-hidden="true"
      style={{ colorScheme: mode === "system" ? "light dark" : mode }}
      className="flex h-20 w-full gap-1.5 overflow-hidden rounded-lg border border-[light-dark(#e5e5e5,#282828)] bg-[light-dark(#f5f5f5,#161616)] pr-2 pt-2 @min-[530px]:h-[120px]"
    >
      <span className="flex w-[22%] max-w-[46px] flex-col gap-1 pl-1 pt-1.5">
        <span className="h-1.5 w-[90%] rounded-full bg-[light-dark(#e5e5e5,#2c2c2c)]" />
        <span className="h-1.5 w-[72%] rounded-full bg-[light-dark(#ececec,#222)]" />
        <span className="h-1.5 w-[81%] rounded-full bg-[light-dark(#ececec,#222)]" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[5px] rounded-md border border-[light-dark(#e5e5e5,#202020)] bg-[light-dark(white,#0c0c0c)] p-2">
        <span className="h-1.5 w-[70%] rounded-full bg-[light-dark(#a1a1a1,#6b6b6b)]" />
        <span className="h-1.5 w-[93%] rounded-full bg-[light-dark(#f5f5f5,#1f1f1f)]" />
        <span className="h-1.5 w-[54%] rounded-full bg-[light-dark(#f5f5f5,#1f1f1f)]" />
      </span>
    </span>
  );
}
