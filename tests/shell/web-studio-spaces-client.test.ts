import { afterEach, expect, it, vi } from "vitest";
import type { StudioSpace, StudioSpaceItem } from "@matrix-os/contracts/studio";
import { appOsFailure } from "@matrix-os/contracts/app-os";
import * as client from "../../shell/src/lib/web-studio-spaces-client";

const space: StudioSpace = {
  id: "fe34e9de-c642-4d97-a30b-12075d85f104", name: "Release", pinned: false, revision: 1,
  color: null, placement: { kind: "all" }, linkedProject: null, source: { kind: "created" }, updatedAt: "2026-12-13T10:00:00Z",
};
const item: StudioSpaceItem = { kind: "chat", computer: { kind: "runtime", runtimeSlot: "primary" }, chatId: "release" };
const envelope = (result: unknown) => Response.json({ ok: true, result });
const session = () => ({ key: "owner:session", isCurrent: vi.fn(() => true), token: vi.fn(async () => "test-owner-bearer") });

afterEach(() => vi.unstubAllGlobals());

it("uses the owner Platform routes and accepts the revisioned direct pin record", async () => {
  const saved = { ...space, revision: 2, pinned: true };
  const members = { memberships: [{ spaceId: space.id, item, present: true }] };
  const fetcher = vi.fn().mockResolvedValueOnce(envelope({ spaces: [space] })).mockResolvedValueOnce(envelope(members)).mockResolvedValueOnce(envelope(saved));
  vi.stubGlobal("fetch", fetcher);
  const port = client.createWebStudioSpacesPort(session());
  const options = { signal: new AbortController().signal };
  await expect(port.list({}, options)).resolves.toEqual({ spaces: [space] });
  await expect(port.members({ items: [item] }, options)).resolves.toEqual(members);
  await expect(port.update({ id: space.id, baseRevision: 1, pinned: true }, options)).resolves.toEqual(saved);
  expect(fetcher.mock.calls).toEqual([
    ["/api/v1/studio.spaces.list", expect.objectContaining({ body: "{}" })],
    ["/api/v1/studio.spaces.members", expect.objectContaining({ body: JSON.stringify({ items: [item] }) })],
    ["/api/v1/studio.spaces.update", expect.objectContaining({ method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
      body: JSON.stringify({ id: space.id, baseRevision: 1, pinned: true }), headers: expect.objectContaining({ Authorization: "Bearer test-owner-bearer" }), signal: expect.any(AbortSignal) })],
  ]);
});

it("does not dispatch a pin when the owner session changes during token lookup", async () => {
  const authority = session();
  authority.token.mockImplementationOnce(async () => {
    authority.isCurrent.mockReturnValue(false);
    return "retired-bearer";
  });
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(client.createWebStudioSpacesPort(authority).update({ id: space.id, baseRevision: 1, pinned: true }, { signal: new AbortController().signal }))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("drops a reply when the owner session changes while parsing its body", async () => {
  const authority = session();
  const response = envelope({ spaces: [space] });
  vi.spyOn(response, "json").mockImplementationOnce(async () => {
    authority.isCurrent.mockReturnValue(false);
    return { ok: true, result: { spaces: [space] } };
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response));
  await expect(client.createWebStudioSpacesPort(authority).list({}, { signal: new AbortController().signal }))
    .rejects.toMatchObject({ name: "AbortError" });
});

it("rejects malformed, refused and stale-revision pin acknowledgements", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(envelope({ space }))
    .mockResolvedValueOnce(Response.json(appOsFailure("conflict"), { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ok: true, result: space }, { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const port = client.createWebStudioSpacesPort(session());
  const input = { id: space.id, baseRevision: 1, pinned: true };
  const options = { signal: new AbortController().signal };
  await expect(port.update(input, options)).rejects.toThrow();
  await expect(port.update(input, options)).rejects.toMatchObject({ name: "WebStudioSpaceConflictError" });
  await expect(port.update(input, options)).rejects.toThrow();
});
