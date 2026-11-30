import { CollaborationIdSchema } from "@matrix-os/contracts";
import { notFound } from "next/navigation";
import { SharedWhiteboardViewer } from "@/components/SharedWhiteboardViewer";

export default async function SharedWhiteboardPage({ params }: { params: Promise<{ scopeId: string }> }) {
  const scope = CollaborationIdSchema.safeParse((await params).scopeId);
  if (!scope.success) notFound();
  if (process.env.MATRIX_SELF_HOSTED === "1") {
    return <p role="alert" className="m-auto p-8">Shared Whiteboards require a Matrix account.</p>;
  }
  return <main className="h-dvh w-screen overflow-hidden"><SharedWhiteboardViewer scopeId={scope.data} /></main>;
}
