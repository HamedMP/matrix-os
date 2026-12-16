import type { ReactNode } from "react";

import type { PillTone } from "./primitive-model.js";

export interface PillProps {
  tone?: PillTone;
  children: ReactNode;
  title?: string;
}

/** Figma Pill `3030:34`. */
export function Pill({ tone = "neutral", children, title }: PillProps) {
  return <span className="st-pill" data-tone={tone} title={title}>{children}</span>;
}
