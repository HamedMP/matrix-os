import { useMemo } from "react";
import { ArchivedChatsPage, type ChatArchiveClient } from "../../chat/ArchivedChatsPage.js";

const DAY = 86_400_000;
const row = (id: string, title: string, projectId: string | undefined, daysAgo: number) => {
  const at = new Date(Date.now() - daysAgo * DAY).toISOString();
  return { chat: { id, title, lifecycle: "archived", revision: 3, archivedAt: at, updatedAt: at, createdAt: at }, ...(projectId ? { projectId } : {}) };
};
const ROWS = [row("c1", "Release notes draft", "p1", 0), row("c2", "Pricing page ideas", "p2", 6), row("c3", "Vendor shortlist", undefined, 27)];
const PROJECTS = [{ id: "p1", slug: "matrix-os", name: "matrix-os" }, { id: "p2", slug: "kiki", name: "kiki" }];

/** Gallery-only client: three archived chats; restore and delete resolve without a server. */
function galleryClient(): ChatArchiveClient {
  const list = async () => ({ items: ROWS }) as unknown as Awaited<ReturnType<ChatArchiveClient["list"]>>;
  return { list, search: list, updateLifecycle: async (id) => ({ ...ROWS.find((r) => r.chat.id === id)!, chat: { ...ROWS.find((r) => r.chat.id === id)!.chat, lifecycle: "active", revision: 4 } }) as never, delete: async () => ({}) };
}

/** Figma L11.1 `3186:145936`: the Studio mode of ArchivedChatsPage with fixture chats (sessions and projects register later). */
export function ArchivedGallery() {
  const client = useMemo(galleryClient, []);
  return (
    <section className="st-gallery-board" aria-label="Archived">
      <h3>Archived</h3>
      <p>L11.1 3186:145936 · Studio mode of ArchivedChatsPage (chats only until sessions and projects register).</p>
      <div style={{ height: 480, border: "1px solid var(--studio-border-default)", borderRadius: 12, overflow: "hidden", background: "var(--studio-surface-base)" }} data-testid="archived-gallery">
        <ArchivedChatsPage client={client} projects={PROJECTS} studio={{ computerLabel: "Main computer" }} />
      </div>
    </section>
  );
}
