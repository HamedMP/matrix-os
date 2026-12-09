import { ChatDefaultsProjectIdSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

const ProjectChoice = z.object({ id: ChatDefaultsProjectIdSchema, name: z.string().min(1) });
const Projects = z.object({ projects: z.array(ProjectChoice) });
export type ChatDefaultProject = z.infer<typeof ProjectChoice>;

/** Project choices visible to the authenticated owner on the selected runtime. */
export async function listChatDefaultProjects(read: (path: string, method: "GET") => Promise<unknown>, visibility: "active" | "archived" = "active"): Promise<ChatDefaultProject[]> {
  const data = await read(visibility === "active" ? "/api/workspace/projects" : "/api/workspace/projects?visibility=archived", "GET");
  return Projects.parse(data).projects;
}
