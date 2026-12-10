import { loginCommand } from "./commands/login.js";
import { setupCommand } from "./commands/setup.js";
import { logoutCommand } from "./commands/logout.js";
import { syncCommand } from "./commands/sync.js";
import { peersCommand } from "./commands/peers.js";
import { shellCommand } from "./commands/shell.js";
import { profileCommand } from "./commands/profile.js";
import { doctorCommand } from "./commands/doctor.js";
import { instanceCommand } from "./commands/instance.js";
import { whoamiCommand } from "./commands/whoami.js";
import { statusCommand } from "./commands/status.js";
import { completionCommand } from "./commands/completion.js";
import { mcpCommand } from "./commands/mcp.js";
import { apiCommand } from "./commands/api.js";
import { computersCommand } from "./commands/computers.js";
import { viewsCommand } from "./commands/views.js";
import { themeCommand } from "./commands/theme.js";
import { uiCommand } from "./commands/ui.js";
import { tokensCommand } from "./commands/tokens.js";
import { coreCommand } from "./commands/core.js";
import { updateCommand } from "./commands/update.js";
import { previewCommand } from "./commands/preview.js";
import { runCommand } from "./commands/run.js";
import { uploadCommand } from "./commands/upload.js";
import { downloadCommand } from "./commands/download.js";
import { agentCommand } from "./commands/agent.js";
import { collaborationCommand } from "./commands/collaboration.js";
import { chatsCommand } from "./commands/chats.js";
import { forwardAliasCommand, portCommand } from "./commands/port.js";

/** Every top-level `matrix` command, for the entry point and the CLI map parity test (spec 2773 C1). */
export const subCommands = {
  mac: () => import("./commands/mac.js").then(module => module.macCommand),
  join: () => import("./commands/join.js").then(module => module.joinCommand),
  node: () => import("./commands/node.js").then(module => module.nodeCommand),
  open: () => import("./commands/open.js").then(module => module.openCommand),
  project: () => import("./commands/project.js").then(module => module.projectCommand),
  routines: () => import("./commands/routines.js").then(module => module.routinesCommand),
  login: loginCommand,
  setup: setupCommand,
  logout: logoutCommand,
  sync: syncCommand,
  peers: peersCommand,
  shell: shellCommand,
  sh: shellCommand,
  profile: profileCommand,
  whoami: whoamiCommand,
  status: statusCommand,
  run: runCommand,
  upload: uploadCommand,
  download: downloadCommand,
  agent: agentCommand,
  collaboration: collaborationCommand,
  chats: chatsCommand,
  port: portCommand,
  forward: forwardAliasCommand,
  doctor: doctorCommand,
  instance: instanceCommand,
  completion: completionCommand,
  mcp: mcpCommand,
  api: apiCommand,
  computers: computersCommand,
  views: viewsCommand,
  theme: themeCommand,
  ui: uiCommand,
  tokens: tokensCommand,
  core: coreCommand,
  preview: previewCommand,
  update: updateCommand,
};
