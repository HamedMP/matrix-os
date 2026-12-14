import { ComputerId } from "@mos/contracts";
import { expect, test, vi } from "vite-plus/test";

import { createDesktopFiles } from "./desktop.ts";
import { type DesktopFilesBridge } from "./port.ts";

test("the Files bridge distinguishes local and remote folder requests", async () => {
  const request = vi.fn(async (_input: unknown) => ({ ok: false, error: "unavailable" }));
  const bridge: Record<keyof DesktopFilesBridge, typeof request> = {
    list: request,
    create: request,
    stat: request,
    readText: request,
    writeText: request,
    mediaUrl: request,
    openWithSystem: request,
    rename: request,
    trash: request,
    transfer: request,
    duplicate: request,
    reveal: request,
    upload: request,
    download: request,
  };
  const files = createDesktopFiles(bridge);
  const computerId = ComputerId.parse("cmp_remote");

  await files.list({ path: "~", hidden: true, cursor: "500" });
  await files.list({ path: "~", computerId, hidden: true, cursor: "500" });
  await files.create({ folder: "~", computerId, name: "work", kind: "folder" });
  await files.create({ folder: "~", computerId, name: "notes", kind: "file" });
  await files.rename({ path: "~/work", computerId, name: "renamed" });

  await files.readText({ path: "~/notes", computerId });
  await files.writeText({ path: "~/notes", computerId, expected: { size: 0, mtimeMs: 0 }, text: "hello" });
  expect(request.mock.calls).toEqual([
    [{ path: "~", hidden: true, cursor: "500" }],
    [{ path: "~", computerId, hidden: true, cursor: "500" }],
    [{ folder: "~", computerId, name: "work", kind: "folder" }],
    [{ folder: "~", computerId, name: "notes", kind: "file" }],
    [{ path: "~/work", computerId, name: "renamed" }],
    [{ path: "~/notes", computerId }],
    [{ path: "~/notes", computerId, expected: { size: 0, mtimeMs: 0 }, text: "hello" }],
  ]);
});
