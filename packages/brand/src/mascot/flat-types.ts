import type { mascotAccent } from "./tokens.js";

/** A part shape fills a mascot token role; `fur` and `inner` resolve per rabbit. */
export type MascotFillRole = keyof typeof mascotAccent | "fur" | "inner";
export interface MascotFlatShape {
  readonly d: string;
  readonly fill?: MascotFillRole;
  readonly stroke?: MascotFillRole;
  readonly strokeWidth?: number;
}
export type MascotFlatPart = readonly MascotFlatShape[];
