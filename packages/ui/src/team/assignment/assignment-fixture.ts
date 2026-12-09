import type { BoardMember, ProjectTask, TaskStatus } from "../../project-board/types.js";
import { galleryPeople } from "../gallery-people.js";

export interface Assignee extends BoardMember {
  kind: "person" | "rabbit";
  detail: string;
  open: number;
  avatarColor?: "purple" | "teal" | "rust";
}

export const members: Assignee[] = [
  { actor: "user:yuhan", handle: "yuhan", name: "Yuhan", kind: "person", detail: galleryPeople.user_yuhan.title, avatarColor: galleryPeople.user_yuhan.avatarColor, open: 4 },
  { actor: "user:nima", handle: "nima", name: "Nima", kind: "person", detail: galleryPeople.user_nima.title, avatarColor: galleryPeople.user_nima.avatarColor, open: 2 },
  { actor: "agent:nova", handle: "nova", name: "Nova", kind: "rabbit", detail: "Support · Nova’s computer", open: 3 },
  { actor: "agent:rex", handle: "rex", name: "Rex", kind: "rabbit", detail: "QA · Rex’s computer", open: 1 },
];

const createdAt = "2026-12-01T10:00:00Z";
export const boardPreviewTime = Date.parse(createdAt);
function ticket(key: string, title: string, status: TaskStatus, assignee: ProjectTask["assignee"], labels: string[]): ProjectTask {
  const number = Number(key.replace(/\D/g, ""));
  return {
    id: "task_fixture_" + number, projectId: "proj_matrix_os", number, key, title, status, assignee, labels,
    description: "", priority: "none", rank: number + "V", parentTaskId: null, blockedBy: [], dueAt: null, worktreeId: null,
    branch: null, externalLink: null, pullRequest: null, chatId: null, chatStatus: "idle", sessions: [], commentCount: 0,
    createdBy: "user:yuhan", createdAt, updatedAt: createdAt, archivedAt: null, revision: 1,
  };
}
export const tickets = [
  ticket("ENG-724", "Kiki: pantry sync on mobile", "backlog", null, ["mobile"]),
  ticket("#3770", "Palette shows stale tabs after reconnect", "backlog", null, ["bug"]),
  ticket("ENG-733", "First run without an account", "todo", "user:yuhan", ["desktop", "onboarding"]),
  ticket("ENG-745", "Usage segment in status bar", "todo", "agent:nova", ["studio"]),
  ticket("ENG-742", "Search terminal output across machines", "in_progress", "agent:rex", ["terminal"]),
  ticket("ENG-732", "Studio view and UI polish", "in_progress", "user:yuhan", ["studio"]),
  ticket("#3761", "Sidebar rows lose status after reconnect", "in_review", "user:nima", ["bug"]),
  ticket("ENG-711", "Agents window", "done", "user:yuhan", ["agents"]),
];
