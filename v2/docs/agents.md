# Agents Matrix supports

Matrix supports every coding agent below in every feature, unless the table says otherwise. Adding an agent means a
row here, its icon in `packages/ui/src/assets/harnesses/`, and its entries in the terminal detection and chat layers.

| Agent              | Id            | Terminal: detect + status | Terminal: resume             | Chat driver |
| ------------------ | ------------- | ------------------------- | ---------------------------- | ----------- |
| Claude Code        | `claude`      | yes                       | `claude --resume <id>`       | yes         |
| Codex              | `codex`       | yes                       | `codex resume <id>`          | yes         |
| OpenCode           | `opencode`    | yes                       | `opencode --session <id>`    | yes         |
| Pi                 | `pi`          | yes                       | `pi --session <id or path>`  | yes         |
| Oh My Pi           | `omp`         | yes                       | `omp --session <path>`       | via Pi      |
| Cursor Agent       | `cursor`      | yes                       | `cursor-agent --resume <id>` | yes         |
| Antigravity        | `antigravity` | yes                       | n/a                          | yes         |
| Kiro               | `kiro`        | yes                       | n/a                          | yes         |
| Muse               | `muse`        | yes                       | n/a                          | yes         |
| Gemini CLI         | `gemini`      | yes                       | n/a                          | via ACP     |
| GitHub Copilot CLI | `copilot`     | yes                       | `copilot --resume=<id>`      | via ACP     |
| Grok CLI           | `grok`        | yes                       | yes                          | via ACP     |
| Kimi CLI           | `kimi`        | yes                       | `kimi --session <id>`        | via ACP     |
| Qwen Code          | `qwen`        | yes                       | `qwen --resume <id>`         | via ACP     |
| Factory Droid      | `droid`       | yes                       | `droid --resume <id>`        | via ACP     |
| Devin              | `devin`       | yes                       | yes                          | via ACP     |
| Amp                | `amp`         | yes                       | n/a                          | via ACP     |
| Cline              | `cline`       | yes                       | n/a                          | via ACP     |
| Kilo Code          | `kilo`        | yes                       | yes                          | via ACP     |
| Qoder CLI          | `qodercli`    | yes                       | yes                          | via ACP     |
| Hermes             | `hermes`      | yes                       | yes                          | via ACP     |
| Letta Code         | `letta`       | yes                       | yes                          | via ACP     |
| Mastra Code        | `mastracode`  | yes                       | yes                          | via ACP     |
| Maki               | `maki`        | yes                       | n/a                          | via ACP     |

"via ACP" means the chat layer talks to the agent through the Agent Client Protocol registry rather than a dedicated
driver. "n/a" resume means the agent has no resume flag; reopening starts it fresh in the same folder.

## Every feature, every agent

- Terminal: its own icon and status (working, needs you, idle, done) in sidebar rows, pane headers, place tabs, the
  Inbox and notifications; resume after a restart with the command above.
- Chat: pick it in the model picker when it has a chat driver; approvals, attachments, @ files, / commands and $ skills
  where the agent supports them.
- Settings › Agents: installed or not, signed in or not, version, install/update in a terminal tab.
