import type { Metadata } from "next";
import { MemoryApp } from "@/components/memory/MemoryApp";

export const metadata: Metadata = {
  title: "Memory | Matrix OS",
  description: "What Matrix remembers about you, behind the studio_v2 flags.",
};

export default function MemoryRoutePage() {
  return <MemoryApp />;
}
