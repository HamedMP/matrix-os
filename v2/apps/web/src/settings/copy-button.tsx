import { Button } from "@mos/ui/components/button";
import { Check, Copy } from "lucide-react";
import { useState } from "react";

type State = "idle" | "copied" | "failed";

const write = async (text: string): Promise<State> => {
  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch (error) {
    if (error instanceof DOMException || error instanceof TypeError) return "failed";
    throw error;
  }
};

const labels: Record<State, string> = { idle: "Copy", copied: "Copied", failed: "Copy failed" };

export const CopyButton = ({ text, label = "Copy" }: { readonly text: string; readonly label?: string }) => {
  const [state, setState] = useState<State>("idle");
  return (
    <Button
      variant="ghost"
      size="md"
      aria-label={state === "idle" ? `${label}: ${text}` : labels[state]}
      onClick={() =>
        void write(text).then((next) => {
          setState(next);
          window.setTimeout(() => setState("idle"), 1600);
        })
      }
    >
      {state === "copied" ? <Check /> : <Copy />}
      {state === "idle" ? label : labels[state]}
    </Button>
  );
};
