import type { Metadata } from "next";
import { WebStudioGallery } from "@/components/studio/StudioGallery";

export const metadata: Metadata = {
  title: "Studio components | Matrix OS",
  description: "Studio design-system gallery for Figma comparison, behind the studio_v2 flags.",
};

export default function StudioGalleryPage() {
  return <WebStudioGallery />;
}
