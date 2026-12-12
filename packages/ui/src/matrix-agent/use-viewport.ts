"use client";

import { useSyncExternalStore } from "react";
import type { Size } from "./placement.js";

let cached: Size = { width: 1280, height: 800 };
function read(): Size {
  if (typeof window === "undefined") return cached;
  if (cached.width !== window.innerWidth || cached.height !== window.innerHeight) cached = { width: window.innerWidth, height: window.innerHeight };
  return cached;
}
function subscribe(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}
const serverSize: Size = { width: 1280, height: 800 };

export function useViewport(): Size {
  return useSyncExternalStore(subscribe, read, () => serverSize);
}
