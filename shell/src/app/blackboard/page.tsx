import { connection } from "next/server";
import { ShellBlackboard } from "@/blackboard/ShellBlackboard";

export default async function Page() {
  // The root layout picks Clerk or the self-hosted identity at runtime, so this page is never prerendered.
  await connection();
  return <ShellBlackboard />;
}
