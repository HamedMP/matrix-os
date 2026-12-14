# What owns what

A place answers where you are working. A session is the work.

| Noun                       | Meaning                                                                                                                | Rules                                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Computer**               | Runs sessions. Has a name, a connection type (local, SSH, cloud, relay) and availability.                              | "All computers" aggregates work. Changing a view never moves a running process.                                                                               |
| **Project**                | A folder with one identity and one or more **locations**: a computer plus a path, each with its own branch (checkout). | Project work includes every location and worktree.                                                                                                            |
| **Space**                  | A mental workspace across computers. Links projects and individual sessions independently.                             | A project or session can be in several Spaces. Linking a project does not import every session. A Space can set where new sessions start (folder + computer). |
| **Session**                | An agent, terminal or chat. Belongs to a computer and optionally a project.                                            | A tab references a session. Closing a tab never kills the process or deletes the conversation.                                                                |
| **Harness and AI account** | The harness (Claude Code, Codex, OpenCode, Pi…) runs the work; the account supplies provider access.                   | Harness, account, model and checkout stay separately selectable.                                                                                              |
| **Place**                  | Something you can open in a place tab: a computer, a project, a Space, Settings, All sessions.                         | Place tabs persist across restarts. ⌘1–9 selects, ⌘W closes, never quits.                                                                                     |

Settings and any other page that can differ per computer show a computer picker at the top of the
sidebar; the page's own items sit below it.
