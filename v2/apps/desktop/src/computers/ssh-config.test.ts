import { describe, expect, it } from "vite-plus/test";

import { readSshHosts } from "./ssh-config.ts";

const files: Record<string, string> = {
  "/home/ada/.ssh/config": [
    "# personal",
    "Include config.d/*.conf",
    "Host build-server build",
    "  HostName build.example.com",
    "  User matrix",
    "  Port 2222",
    "Host *.internal !bastion",
    "  User nope",
    "Host *",
    "  ServerAliveInterval 30",
    "Match host foo",
    "  User ignored",
    "Host pi-home",
    '  HostName = "pi-home.local"',
    "Include ~/.ssh/loop",
  ].join("\n"),
  "/home/ada/.ssh/config.d/a.conf": "Host staging\n  HostName 203.0.113.7\n  User deploy\n",
  "/home/ada/.ssh/config.d/b.txt": "Host ignored-by-glob\n",
  "/home/ada/.ssh/loop": "Include ~/.ssh/loop\nHost -oProxyCommand=evil\nHost build\n  User other\n",
};

const reader = {
  read: async (file: string) => files[file] ?? null,
  list: async (dir: string) =>
    Object.keys(files)
      .filter((file) => file.startsWith(`${dir}/`))
      .map((file) => file.slice(dir.length + 1)),
};

describe("readSshHosts", () => {
  it("lists named hosts from the config and its includes, skipping patterns and unsafe names", async () => {
    const { hosts, configFound } = await readSshHosts("/home/ada", reader);
    expect(configFound).toBe(true);
    expect(hosts).toEqual([
      { alias: "staging", hostName: "203.0.113.7", user: "deploy", port: null },
      { alias: "build-server", hostName: "build.example.com", user: "matrix", port: 2222 },
      { alias: "build", hostName: "build.example.com", user: "matrix", port: 2222 },
      { alias: "pi-home", hostName: "pi-home.local", user: null, port: null },
    ]);
  });

  it("reports a missing config without failing", async () => {
    expect(await readSshHosts("/home/nobody", reader)).toEqual({ hosts: [], configFound: false });
  });
});
