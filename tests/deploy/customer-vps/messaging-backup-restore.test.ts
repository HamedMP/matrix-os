import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("customer VPS messaging backup and restore helpers", () => {
  it("backs up homeserver, bridge DBs, mappings, and permission tables", async () => {
    const backup = await readFile("distro/customer-vps/host-bin/matrix-messaging-backup", "utf8");

    expect(backup).toContain("synapse");
    expect(backup).toContain("mautrix-telegram");
    expect(backup).toContain("mautrix-whatsapp");
    expect(backup).toContain("messaging_permissions");
    expect(backup).toContain("messaging_conversation_mappings");
    expect(backup).toContain("messaging_event_cursors");
    expect(backup).toContain("messaging_hermes_work_items");
    expect(backup).toContain("messaging_audit_events");
    expect(backup).toContain("--data-only");
    expect(backup).toContain("--column-inserts");
    expect(backup).toContain("--clean --if-exists");
    expect(backup).toContain("MATRIX_HOST_ENV_FILE");
    expect(backup).toContain("/opt/matrix/env/host.env");
    expect(backup).toContain("MATRIX_MESSAGING_ENV_FILE");
    expect(backup).toContain("load_env_file \"$HOST_ENV_FILE\"");
    expect(backup).toContain("load_env_file \"$MESSAGING_ENV_FILE\"");
    expect(backup).toContain("systemctl stop $MESSAGING_SERVICES");
    expect(backup).toContain("trap restart_services EXIT INT TERM");
    expect(backup).toContain("systemctl start $MESSAGING_SERVICES");
    expect(backup).toContain("SYNAPSE_DATABASE_URL");
    expect(backup).toContain("MAUTRIX_TELEGRAM_DATABASE_URL");
    expect(backup).toContain("MAUTRIX_WHATSAPP_DATABASE_URL");
    expect(backup).toContain("dump_database synapse-db");
    expect(backup).toContain("dump_database mautrix-whatsapp-db");
  });

  it("restore helper reports WhatsApp relink when backups are stale", async () => {
    const restore = await readFile("distro/customer-vps/host-bin/matrix-messaging-restore", "utf8");

    expect(restore).toContain("WHATSAPP_RELINK_AFTER_HOURS=24");
    expect(restore).toContain("relink_required");
    expect(restore).toContain("RTO_MINUTES=15");
    expect(restore).toContain("MATRIX_MESSAGING_ENV_FILE");
    expect(restore).toContain("MATRIX_HOST_ENV_FILE");
    expect(restore).toContain("/opt/matrix/env/host.env");
    expect(restore).toContain("load_env_file \"$HOST_ENV_FILE\"");
    expect(restore).toContain("load_env_file \"$MESSAGING_ENV_FILE\"");
    expect(restore).toContain("systemctl stop $MESSAGING_SERVICES");
    expect(restore).toContain("trap restart_services EXIT INT TERM");
    expect(restore).toContain("systemctl start $MESSAGING_SERVICES");
    expect(restore).toContain("psql --set ON_ERROR_STOP=1 --single-transaction");
    expect(restore).toContain("restore_matrix_os_database");
    expect(restore).toContain("TRUNCATE TABLE");
    expect(restore).toContain("-c '");
    expect(restore).toContain("-f \"$file\"");
    expect(restore).toContain("messaging_event_cursors");
    expect(restore).toContain("messaging_hermes_work_items");
    expect(restore).toContain("restore_tree()");
    expect(restore).toContain("tar -C \"$tmp\" -xzf \"$archive\"");
    expect(restore).toContain("mv \"$ROOT/$name\" \"$old\"");
    expect(restore).toContain("mv \"$tmp/$name\" \"$ROOT/$name\"");
    expect(restore).toContain("restore_database synapse-db");
    expect(restore).toContain("restore_database mautrix-telegram-db");
    expect(restore).toContain("restore_database mautrix-whatsapp-db");
  });

  it("rebinds restored bridge database settings to the destination and preserves other configuration", () => {
    const run = spawnSync("python3", ["-B", "-c", [
      "import json, runpy",
      "rewrite = runpy.run_path('distro/customer-vps/host-bin/matrix-messaging-prepare-upgrade')['localize_database']",
      "common = ('matrix', 'new/password', 'matrix_upgrade_bridge')",
      "synapse = {'server_name': 'owner.example', 'database': {'name':'psycopg2', 'args': {'host':'source.example', 'user':'source', 'password':'old', 'database':'old', 'cp_min':2}}}",
      "telegram = {'appservice': {'database': 'postgresql://source:old@source.example/old', 'as_token':'existing'}}",
      "whatsapp = {'database': {'type': 'postgres', 'uri': 'postgresql://source:old@source.example/old'}}",
      "for name, config in [('synapse', synapse), ('mautrix-telegram', telegram), ('mautrix-whatsapp', whatsapp)]: rewrite(name, config, *common)",
      "print(json.dumps([synapse, telegram, whatsapp]))",
    ].join("\n")], { encoding: "utf8", timeout: 5000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual([
      { server_name: "owner.example", database: { name: "psycopg2", args: {
        user: "matrix", password: "new/password", host: "127.0.0.1", port: 5432, database: "matrix_upgrade_bridge", cp_min: 2,
      } } },
      { appservice: { as_token: "existing", database: "postgresql://matrix:new%2Fpassword@127.0.0.1:5432/matrix_upgrade_bridge?sslmode=disable" } },
      { database: { type: "postgres", uri: "postgresql://matrix:new%2Fpassword@127.0.0.1:5432/matrix_upgrade_bridge?sslmode=disable" } },
    ]);
  });

  it("installs the Python messaging runtime with service-readable paths under a private worker umask", () => {
    const run = spawnSync("python3", ["-B", "-c", [
      "import json, os, runpy, tempfile",
      "from pathlib import Path",
      "install = runpy.run_path('distro/customer-vps/host-bin/matrix-messaging-prepare-upgrade')['install_runtime']",
      "with tempfile.TemporaryDirectory() as temp:",
      "    runtime, uv = Path(temp) / 'runtime', Path(temp) / 'uv'",
      "    uv.write_text('#!/usr/bin/python3\\nimport sys\\nfrom pathlib import Path\\nif \\'venv\\' in sys.argv:\\n    bin_dir = Path(sys.argv[-1]) / \\'bin\\'\\n    bin_dir.mkdir(parents=True, exist_ok=True)\\n    (bin_dir / \\'python\\').touch(mode=0o755)\\n')",
      "    uv.chmod(0o700)",
      "    install.__globals__.update(RUNTIME=runtime, UV=str(uv))",
      "    os.umask(0o077)",
      "    (runtime / 'bin').mkdir(parents=True)",
      "    install('mautrix-telegram', True)",
      "    relative = ['.', 'bin', 'bin/mautrix-telegram', 'mautrix-telegram', 'mautrix-telegram/bin', 'mautrix-telegram/bin/python']",
      "    print(json.dumps({entry: (runtime / entry).stat().st_mode & 0o777 for entry in relative}))",
    ].join("\n")], { encoding: "utf8", timeout: 5000 });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      ".": 0o755, bin: 0o755, "bin/mautrix-telegram": 0o755,
      "mautrix-telegram": 0o755, "mautrix-telegram/bin": 0o755, "mautrix-telegram/bin/python": 0o755,
    });
  });

  it("documents the generic data root default and volume override", async () => {
    const docs = await readFile("docs/platform/dev/messaging-bridge.md", "utf8");

    expect(docs).toContain("/var/lib/matrix-messaging");
    expect(docs).toContain("/etc/matrix/messaging.env");
    expect(docs).not.toContain("HC_Volume_104683898");
  });

  it("health helper emits single-token service states for JSON output", async () => {
    const health = await readFile("distro/customer-vps/host-bin/matrix-messaging-health", "utf8");

    expect(health).toContain("systemctl is-active --quiet");
    expect(health).toContain("printf active");
    expect(health).toContain("printf unknown");
    expect(health).not.toContain("systemctl is-active \"$1\" 2>/dev/null || printf unknown");
  });
});
