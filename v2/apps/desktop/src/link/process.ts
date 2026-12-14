import { PortRole } from "@mos/contracts";
import { z } from "zod";

import { superviseCore } from "../engine/supervisor.ts";
import { serveAttachment } from "./attachment.ts";
import { serveControl } from "./control.ts";
import { CoreLink } from "./core-link.ts";
import { createRemoteLinks } from "../computers/link-side.ts";

const ParentMessage = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("configure"),
    packaged: z.boolean(),
    resourcesPath: z.string().startsWith("/").max(4096),
    appDir: z.string().startsWith("/").max(4096),
    home: z.string().startsWith("/").max(4096),
  }),
  z.strictObject({ kind: z.literal("retry") }),
  z.strictObject({ kind: z.literal("stop") }),
  z.strictObject({ kind: z.literal("port"), role: PortRole }),
]);

const maxPorts = 64;
const controls = new Set<{ status: () => void; facts: () => void; close: () => void }>();
let attachments = 0;
let supervisor: ReturnType<typeof superviseCore> | null = null;

const tellParent = (kind: "stopped") => {
  const port = process.parentPort;
  port.postMessage({ kind });
};

const link = new CoreLink(
  () => {
    for (const control of controls) control.status();
  },
  () => void supervisor?.boot(false),
  () => {
    for (const control of controls) control.facts();
  },
);

const remotes = createRemoteLinks();

const adopt = (role: PortRole, port: Electron.MessagePortMain) => {
  if (controls.size + attachments >= maxPorts) return port.close();
  if (role === "attach") {
    attachments++;
    serveAttachment(port, link, () => attachments--);
    return;
  }
  const control = serveControl(port, link, () => controls.delete(control));
  controls.add(control);
};

process.parentPort.on("message", (event) => {
  if (remotes.handle(event.data, event.ports)) return;
  const parsed = ParentMessage.safeParse(event.data);
  if (!parsed.success) return;
  const message = parsed.data;
  if (message.kind === "configure") {
    if (supervisor) return;
    const { kind: _kind, ...options } = message;
    supervisor = superviseCore({ ...options, env: process.env }, link);
    void supervisor.boot(true);
  } else if (message.kind === "retry") void supervisor?.boot(true);
  else if (message.kind === "stop") {
    remotes.stop();
    const stopping = supervisor?.stop() ?? Promise.resolve();
    stopping
      .catch((error: unknown) => {
        if (!(error instanceof Error)) throw error;
        console.error("terminals: matrix-core did not stop", error.message);
      })
      .finally(() => tellParent("stopped"));
  } else {
    const [port] = event.ports;
    if (port) adopt(message.role, port);
  }
});
