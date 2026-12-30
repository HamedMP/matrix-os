import { connection } from "next/server";
import { ShellBlockGallery } from "@/blackboard/gallery/ShellBlockGallery";

export default async function Page() {
  // The root layout picks Clerk or the self-hosted identity at runtime, so this page is never prerendered.
  await connection();
  return <ShellBlockGallery />;
}
