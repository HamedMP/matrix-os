import { createContext, useContext, useMemo, type CSSProperties, type ReactNode } from "react";
import {
  DEFAULT_STATUS_WORDS,
  resolveBlackboardTheme,
  type BlackboardStatusState,
  type BlackboardThemeInput,
} from "@matrix-os/brand/themes/blackboard/index";

interface BlockThemeValue {
  statusWords: Record<BlackboardStatusState, string>;
  locale: string;
  timeZone: string;
}

const BlockThemeContext = createContext<BlockThemeValue>({ statusWords: DEFAULT_STATUS_WORDS, locale: "en-US", timeZone: "UTC" });

export function useBlockTheme(): BlockThemeValue {
  return useContext(BlockThemeContext);
}

/** Sets the theme's CSS variables on a container; blocks inside read only those variables. */
export function BlockThemeProvider({
  theme,
  locale = "en-US",
  timeZone = "UTC",
  children,
}: {
  theme: BlackboardThemeInput;
  locale?: string;
  timeZone?: string;
  children: ReactNode;
}) {
  const key = JSON.stringify(theme);
  const resolved = useMemo(() => resolveBlackboardTheme(JSON.parse(key) as BlackboardThemeInput), [key]);
  const value = useMemo(() => ({ statusWords: resolved.statusWords, locale, timeZone }), [resolved, locale, timeZone]);
  const style = {
    ...(resolved.vars as CSSProperties),
    background: "var(--bg)",
    color: "var(--tx)",
    fontFamily: "var(--font)",
  } satisfies CSSProperties;
  return (
    <BlockThemeContext.Provider value={value}>
      <div data-blackboard-theme={theme.preset} style={style}>
        {children}
      </div>
    </BlockThemeContext.Provider>
  );
}
