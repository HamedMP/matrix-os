import { ComputerId } from "@mos/contracts";
import { expect, it, vi } from "vite-plus/test";

import { FileMessage, serveFiles } from "./remote-port.ts";

it("only routes Files to the computer identified by the link handshake", async () => {
  const computerId = ComputerId.parse("cmp_build");
  const params = { folder: "~", name: "docs", kind: "folder" };
  const request = vi.fn(async () => ({ ok: false, error: "exists" }));
  const port = { postMessage: vi.fn(), close: vi.fn() };
  const message = FileMessage.parse({ kind: "computers:files", computerId, method: "create", params });
  expect(FileMessage.safeParse({ ...message, method: "core.stop" }).success).toBe(false);
  await serveFiles(port, message, {
    status: { state: "ready", computerId: ComputerId.parse("cmp_other"), core: null },
    request,
  });
  expect(request).not.toHaveBeenCalled();
  expect(port.postMessage).toHaveBeenCalledWith({ ok: false, error: "unavailable" });
  await serveFiles(port, message, { status: { state: "ready", computerId, core: null }, request });
  expect(request).toHaveBeenCalledWith("files.create", params);
  expect(port.postMessage).toHaveBeenLastCalledWith({ ok: false, error: "exists" });
  expect(port.close).toHaveBeenCalledTimes(2);
});
