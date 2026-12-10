/**
 * The CLI map of Figma 39.1 (shipped, partial) and 39.2 (missing), kept in
 * code (spec 2773 C1). `tests/cli/cli-map-parity.test.ts` checks that every
 * shipped or partial command exists in the real command tree, and that every
 * missing row names its owner and the operation it waits for. A row flips to
 * `shipped` only in the change whose test exercises it.
 */
export type CliMapStatus = "shipped" | "partial" | "missing";
export interface CliMapRow {
  /** As Figma writes it. */
  command: string;
  journey: string;
  frames: string;
  status: CliMapStatus;
  note: string;
  /** Owning workstream: 2 for the generated commands, or the domain's. */
  owner: number;
  /** Command paths that must resolve, e.g. ["shell", "ls"]. Required unless missing. */
  paths?: readonly (readonly string[])[];
  /** For missing rows (and the missing half of partial rows): the operation it waits for. */
  blockedOn?: string;
}

export const CLI_MAP: readonly CliMapRow[] = Object.freeze([
  // 39.1 shipped and partial
  { command: "open [path] · project init [path]", journey: "J2 Delegate", frames: "95.11–95.16", status: "shipped",
    note: "Open a local folder in Matrix or register it as a project on the local gateway.", owner: 2,
    paths: [["open"], ["project", "init"]] },
  { command: "join (installed local node)", journey: "J1 Start", frames: "87.1, 87.2", status: "shipped", note: "Pair the installed local node with Studio using a code or QR", owner: 2, paths: [["join"]] },
  { command: "node status | health | capacity | device-policy | tailscale status", journey: "J1 Start", frames: "87.1, 87.2, 87.4", status: "shipped", note: "Inspect the installed compute node on this computer", owner: 2,
    paths: [["node", "status"], ["node", "health"], ["node", "capacity"], ["node", "device-policy"], ["node", "tailscale", "status"]] },
  { command: "node update | rollback | disconnect", journey: "J9 Recover", frames: "87.1, 87.2, 87.4", status: "shipped",
    note: "Update and roll back the local node. Disconnect requires confirmation.", owner: 2,
    paths: [["node", "update"], ["node", "rollback"], ["node", "disconnect"]] },
  { command: "login · logout · whoami · status · doctor · update · completion", journey: "J1 Start", frames: "3a.1–3a.8, 30.1", status: "shipped", note: "Device login in the same browser tab", owner: 2,
    paths: [["login"], ["logout"], ["whoami"], ["status"], ["doctor"], ["update"], ["completion"]] },
  { command: "setup (create / watch computer)", journey: "J1 Start", frames: "3a.1, 23.3", status: "shipped", note: "Creates and watches a Matrix computer", owner: 2, paths: [["setup"]] },
  { command: "profile ls | show | use | set", journey: "J1 Start", frames: "17.10, 3f.2", status: "shipped", note: "Local, cloud and self-hosted profiles", owner: 2, paths: [["profile"]] },
  { command: "instance info | restart | logs", journey: "J9 Recover", frames: "3f.4, 23.5", status: "shipped", note: "One computer at a time", owner: 2, paths: [["instance"]] },
  { command: "shell / sh ls | new | connect | rm | get | read | send | keys | interrupt | wait | run | templates | label | report | wait-children", journey: "J2, J3", frames: "3b.1, 3b.16, 13.4, 22.4", status: "shipped", note: "Agents driving terminals on other computers use the same verbs", owner: 1, paths: [["shell"], ["sh"]] },
  { command: "run (-it)", journey: "J2 Delegate", frames: "3b.16, 25.1", status: "shipped", note: "Creates a tab in the project workspace", owner: 1, paths: [["run"]] },
  { command: "port forward · forward", journey: "J5 Verify", frames: "20.1, 3b.15", status: "shipped", note: "Localhost of any computer", owner: 2, paths: [["port"], ["forward"]] },
  { command: "agent auth", journey: "Settings", frames: "3g.1", status: "shipped", note: "Sign in a harness", owner: 4, paths: [["agent"]] },
  { command: "chats discover | import", journey: "Settings", frames: "3g.7", status: "shipped", note: "Import chats from other tools", owner: 16, paths: [["chats", "discover"], ["chats", "import"]] },
  { command: "mcp serve | login | logout | bridge", journey: "Settings, J3", frames: "22.1–22.4", status: "shipped", note: "Matrix as an MCP server; tools generated from the registry", owner: 2,
    paths: [["mcp", "serve"], ["mcp", "login"], ["mcp", "logout"], ["mcp", "bridge"]] },
  { command: "preview start | update | list | destroy", journey: "J5, J7", frames: "20.x, 26.2", status: "shipped", note: "Preview environments", owner: 2, paths: [["preview"]] },
  { command: "core sync", journey: "—", frames: "—", status: "shipped", note: "Internal", owner: 2, paths: [["core"]] },
  { command: "sync [path | status | pause | resume] · upload · download · peers", journey: "Files", frames: "36.1, 36.5", status: "partial", note: "No copy between two remote computers yet", owner: 9,
    paths: [["sync"], ["upload"], ["download"], ["peers"]], blockedOn: "files.transfer" },
  { command: "routines list | show | request | propose | pause | resume | archive", journey: "J2 Delegate", frames: "3e.x, 27.1", status: "partial", note: "Rabbits and triggers are not covered", owner: 6,
    paths: [["routines"]], blockedOn: "rabbits.routine.*" },
  { command: "collaboration inbox | shared | accept | decline | open | discuss | requests | ask | cancel | retry | approve | terminal | project | terminal-watch | terminal-stop | resource-*", journey: "J4, J8", frames: "34.4, 15.x, 5.7", status: "partial", note: "Covers shared work, not the full activity inbox", owner: 4,
    paths: [["collaboration"]], blockedOn: "agents.inbox.list" },
  { command: "api describe | openapi", journey: "Settings", frames: "22.1", status: "shipped", note: "The public API of a computer", owner: 2, paths: [["api", "describe"], ["api", "openapi"]] },
  { command: "matrix views ls | install | enable | disable | uninstall | undo · matrix theme ls | show | set", journey: "Views & themes", frames: "21.x, 19.1", status: "shipped",
    note: "Sandboxed Git installs preview permissions before confirmation. Undo restores a recently uninstalled view.", owner: 2,
    paths: [["views", "ls"], ["views", "install"], ["views", "enable"], ["views", "disable"], ["views", "uninstall"], ["views", "undo"], ["theme", "ls"], ["theme", "show"], ["theme", "set"]] },

  // 39.2 missing (with the parts that shipped)
  { command: "matrix computers ls | add | rm | open", journey: "J1 Start", frames: "30.1, 3f.x, sidebar", status: "partial", note: "ls and show ship; add, rm and open wait for the 2707 enrollment operations", owner: 2,
    paths: [["computers", "ls"], ["computers", "show"]], blockedOn: "computers.enroll" },
  { command: "matrix chat new | send | ls | open | fork --on <computer>", journey: "J2 Delegate", frames: "3b.2, 34.12", status: "missing", note: "Chats as first-class CLI objects", owner: 5, blockedOn: "chats.create" },
  { command: "matrix agents ls | race | stop | logs", journey: "J2, J4", frames: "5.3b–5.3e, 3c.1", status: "missing", note: "See 39.3", owner: 4, blockedOn: "agents.races.start" },
  { command: "matrix rabbits ls | new --template | run | logs | share", journey: "J2, J4", frames: "34.1–34.8", status: "missing", note: "Template gallery from the CLI", owner: 6, blockedOn: "rabbits.list" },
  { command: "matrix triggers ls | add | test", journey: "J2 Delegate", frames: "27.1, 34.6", status: "missing", note: "Webhook key rotation included", owner: 6, blockedOn: "rabbits.triggers.list" },
  { command: "matrix factory ls | dispatch | merge", journey: "J7 Ship", frames: "26.1–26.3", status: "missing", note: "Merge cards from the terminal", owner: 11, blockedOn: "fleet.factory.list" },
  { command: "matrix apps ls | open | install-mac | uninstall | share | publish", journey: "Apps", frames: "A.1–A.3, 35.2, 40.2", status: "missing", note: "Releases and org apps", owner: 8, blockedOn: "store.installed.list" },
  { command: "matrix files ls | cp | mv (across computers)", journey: "Files", frames: "36.4, 36.5", status: "missing", note: "cp build-server:dist ./", owner: 9, blockedOn: "files.transfer" },
  { command: "matrix browser open <url> --via <computer>", journey: "Browser", frames: "20.1, 20.2", status: "missing", note: "See 39.4", owner: 9, blockedOn: "browser.tabs.open" },
  { command: "matrix usage · matrix tokens", journey: "J9, Settings", frames: "3g.2, 22.2", status: "partial", note: "tokens ls | create | revoke ship; usage waits for WS-15", owner: 2,
    paths: [["tokens", "ls"], ["tokens", "create"], ["tokens", "revoke"]], blockedOn: "usage.summary" },
  { command: "matrix policy show · matrix secrets ls | rotate", journey: "J3, Settings", frames: "28.2, 29.1", status: "missing", note: "Effective policy and vault", owner: 4, blockedOn: "vault.list" },

  { command: "matrix team ls | assign", journey: "J8 Collaborate", frames: "15.x", status: "missing", note: "People and AI employees", owner: 11, blockedOn: "team.members.list" },
  { command: "matrix fleet provision --template", journey: "J10 FDE", frames: "23.3–23.5", status: "missing", note: "Post-launch", owner: 11, blockedOn: "fleet.provision" },
  { command: "matrix discover · matrix voice", journey: "J11, Matrix agent", frames: "32.x, 24.x", status: "missing", note: "Later", owner: 12, blockedOn: "discovery.programmes.list" },
]);
