import { ComputerId, Selection, type StreamItem } from "@mos/contracts";
import { expect, test } from "vite-plus/test";
import { createSimulatedClient } from "../simulated/index.ts";
import { draftImages } from "./drafts.ts";

test("the selected computer owns images and approvals even while a second chat is open locally", async () => {
  const { chats } = createSimulatedClient({ storage: null });
  const here = ComputerId.parse("cmp_this");
  const remote = ComputerId.parse("cmp_test-remote");
  const local = chats(here);
  const host = chats(remote);
  const selection = Selection.parse({ harness: "codex", model: "gpt-6-luna", effort: "low", accountId: "acc_local" });
  const start = {
    computerId: remote,
    selection,
    cwd: "~/project",
    text: "pwd",
    forkFrom: null,
    projectId: null,
    clientRequestId: "remote",
    attachments: [],
  };
  const images = draftImages(chats);
  const image = await images.stage({ name: "sample.png", mimeType: "image/png", data: "iVBORw0KGgo=" });
  const ref = await images.send(remote, [image.id], async (attachments) => {
    const [id] = attachments;
    if (!id) throw new Error("Missing image");
    await expect(local.readAttachment(id)).rejects.toThrow();
    expect((await host.readAttachment(id)).data).toBe("iVBORw0KGgo=");
    return host.startChat({ ...start, attachments });
  });
  const localRef = await local.startChat({ ...start, computerId: here, clientRequestId: "local" });
  expect((await local.listSessions()).map((s) => s.id)).toEqual([localRef.sessionId]);
  expect((await host.listSessions()).map((s) => s.id)).toEqual([ref.sessionId]);
  const frames: StreamItem[] = [];
  const unsubscribe = host.subscribe(ref.sessionId, { afterSeq: () => null, onItem: (frame) => frames.push(frame) });
  const snapshot = frames.find((f) => f.kind === "snapshot");
  const prompt = snapshot?.items.find((i) => i.type === "approval");
  if (!prompt) throw new Error("Missing approval");
  const answer = { sessionId: ref.sessionId, requestId: prompt.requestId, decision: "approve" as const };
  await expect(local.answerRequest(answer)).rejects.toThrow();
  await host.answerRequest(answer);
  expect(frames.findLast((f) => f.kind === "snapshot")?.items.find((i) => i.type === "approval")?.state).toBe(
    "approved",
  );
  await host.stopTurn(ref);
  await local.stopTurn(localRef);
  unsubscribe();
});
