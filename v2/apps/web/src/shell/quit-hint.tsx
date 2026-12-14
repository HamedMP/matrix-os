import { HoldHint } from "@mos/ui/components/hold-hint";
import { useEffect, useState } from "react";

const visibleMs = 1600;

export const QuitHint = () => {
  const [shownAt, setShownAt] = useState<number | null>(null);

  useEffect(
    () =>
      window.matrixDesktop?.onCommand((command) => {
        if (command === "quit-hint") setShownAt(Date.now());
      }),
    [],
  );

  useEffect(() => {
    if (shownAt === null) return;
    const timer = setTimeout(() => setShownAt(null), visibleMs);
    return () => clearTimeout(timer);
  }, [shownAt]);

  return <HoldHint label="Hold ⌘Q to quit" visible={shownAt !== null} />;
};
