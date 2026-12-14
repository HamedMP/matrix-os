import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enrollDesktopMatrixNode, pairDesktopMatrixNode } from "../../desktop/src/main/matrix-node/pairing.ts";

const userCode = "K7M4-P9Q2";
const nodeId = "dc586819-930f-42ca-93fb-b6ef3a838e8e";

test("Desktop approves the enrollment reported by its child, with the original session", async () => {
  const calls = [];
  const session = { owner: "owner", generation: 1, token: "verified-desktop-token" };
  const id = await pairDesktopMatrixNode({
    session,
    current: () => session,
    origin: "https://app.matrix-os.com",
    platform: "darwin",
    signal: new AbortController().signal,
    request: async (url, init) => {
      calls.push([url.pathname, JSON.parse(init.body)]);
      assert.equal(init.headers.authorization, "Bearer verified-desktop-token");
      assert.equal(init.redirect, "error");
      return Response.json(url.pathname.endsWith("/pair-codes") ? { userCode } : { status: "approved" });
    },
    enroll: async (code, approve) => {
      assert.equal(code, userCode);
      await approve(userCode);
      return nodeId;
    },
  });
  assert.equal(id, nodeId);
  assert.deepEqual(calls, [
    ["/api/auth/compute-enrollments/pair-codes", { os: "macos", footprint: "lightweight", transport: "ssh", browserSidecar: false, keepAwake: false }],
    ["/api/auth/compute-enrollments/approve", { userCode: userCode }],
  ]);
});

test("a session change retires in-flight enrollment before approval", async () => {
  const session = { owner: "owner", generation: 1, token: "verified-desktop-token" };
  let current = session;
  let calls = 0;
  await assert.rejects(() => pairDesktopMatrixNode({
    session,
    current: () => current,
    origin: "https://app.matrix-os.com",
    platform: "linux",
    signal: new AbortController().signal,
    request: async () => { calls++; return Response.json({ userCode }); },
    enroll: async (_code, approve) => {
      current = { ...session, generation: 2 };
      await approve(userCode);
      return nodeId;
    },
  }), /session changed/);
  assert.equal(calls, 1);
});

test("Desktop refuses to approve a different enrollment returned by the child", async () => {
  const session = { owner: "owner", generation: 1, token: "verified-desktop-token" };
  let calls = 0;
  await assert.rejects(() => pairDesktopMatrixNode({
    session,
    current: () => session,
    origin: "https://app.matrix-os.com",
    platform: "linux",
    signal: new AbortController().signal,
    request: async () => { calls++; return Response.json({ userCode }); },
    enroll: async (_code, approve) => {
      await approve("V8J4-W3X2");
      return nodeId;
    },
  }), /unexpected enrollment/);
  assert.equal(calls, 1);
});

test("passes the enrollment code to a real child through stdin instead of arguments", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "matrix-node-pairing-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const bin = join(temp, "matrix-node");
  await writeFile(bin, [
    "#!/bin/sh",
    '[ "$*" = "pair --pair-stdin --json" ] || exit 1',
    'IFS= read -r code || exit 1',
    String.raw`printf '{"event":"code","userCode":"%s"}\n' "$code"`,
    `echo '{"event":"paired","nodeId":"${nodeId}"}'`,
  ].join("\n"), { mode: 0o700 });
  const approvals = [];
  const id = await enrollDesktopMatrixNode(bin, process.env, new AbortController().signal, userCode, async code => {
    approvals.push(code);
  });
  assert.equal(id, nodeId);
  assert.deepEqual(approvals, [userCode]);
});
