import { Ellipsis } from "lucide-react";
import { defineFeature } from "@/platform/feature";

/**
 * More (Figma 91 `3453:239320`): only the rail entry. The shell's rail draws it as the
 * "Customize the rail" button (pin, unpin, reorder, reset), so it has no page of its own.
 */
export default defineFeature({
  id: "more",
  rail: { label: "More", icon: Ellipsis, order: 80 },
});
