type ChatRevision = { chatId: string; revision: number };

export interface WorkArchiveUndo {
  chats: ChatRevision[];
  label: string;
  chatTitle?: string;
  projectId?: string;
  projectActionId?: string;
  lifecycle?: "active" | "archived";
}

export function mergeProjectArchiveUndo(previous: WorkArchiveUndo | null, input: {
  actionId: string;
  projectId: string;
  projectName: string;
  archived: ChatRevision[];
  skippedCount: number;
}): WorkArchiveUndo {
  const prior = previous?.projectId === input.projectId && previous.projectActionId === input.actionId ? previous.chats : [];
  // Temporary index bounded by the two input batches; discarded on return.
  const chats = [...new Map([...prior, ...input.archived].map(chat => [chat.chatId, chat])).values()];
  return { chats, projectId: input.projectId, projectActionId: input.actionId,
    label: `Archived ${chats.length} chats in ${input.projectName}${input.skippedCount ? `; ${input.skippedCount} running skipped` : ""}` };
}
