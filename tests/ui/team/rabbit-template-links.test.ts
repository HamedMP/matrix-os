import { describe, expect, it, vi } from "vitest";
import { createRabbitTemplateLinks } from "../../../packages/client/src/account/rabbit-template-links.js";

const origin = "https://app.example.test";
const path = "/api/store/v2/rabbit-templates/links";
const link = {
  kind: "rabbit_template", id: "help-desk", title: "Help desk", access: "Team",
  expiresAt: "2024-01-02T03:04:05.000Z", views: null,
};

function clientFor(fetchImpl: typeof fetch, session = { isCurrent: () => true, token: async () => "clerk-session" }) {
  return createRabbitTemplateLinks({ origin, session, fetchImpl });
}

describe("Rabbit template owner inventory", () => {
  it("loads the creator's page and follows the exact Store cursor on the app origin", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ links: [link], nextCursor: "page+/=" }))
      .mockResolvedValueOnce(Response.json({ links: [{ ...link, id: "starter", access: "Public · Sign-in required" }] }));
    const client = clientFor(fetchImpl);
    const signal = new AbortController().signal;
    const first = await client.list({ signal });
    expect(first).toEqual({ links: [link], nextCursor: "page+/=" });
    expect((await client.list({ cursor: first.nextCursor, signal })).links[0]?.access).toBe("Public · Sign-in required");
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      `${origin}${path}?limit=25`, `${origin}${path}?limit=25&cursor=page%2B%2F%3D`,
    ]);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({
      method: "GET", credentials: "omit", cache: "no-store", redirect: "error",
      headers: { authorization: "Bearer clerk-session" },
    });
  });

  it("revokes the exact creator slug through a bodyless DELETE and accepts only 204", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ error: "private detail" }, { status: 404 }));
    const client = clientFor(fetchImpl);
    await client.revoke(link.id);
    expect(fetchImpl).toHaveBeenNthCalledWith(1, `${origin}${path}/help-desk`, expect.objectContaining({ method: "DELETE" }));
    expect(fetchImpl.mock.calls[0]?.[1]?.body).toBeUndefined();
    await expect(client.revoke(link.id)).rejects.toThrow("Rabbit template links are unavailable");
    await expect(client.revoke("../help-desk")).rejects.toThrow("Rabbit template links are unavailable");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects unexpected link kinds and refuses an unauthenticated response", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ links: [{ ...link, kind: "run_page" }] }))
      .mockResolvedValueOnce(Response.json({ error: "private detail" }, { status: 401 }));
    const client = clientFor(fetchImpl);
    const signal = new AbortController().signal;
    await expect(client.list({ signal })).rejects.toThrow("Rabbit template links are unavailable");
    await expect(client.list({ signal })).rejects.toThrow("Rabbit template links are unavailable");
  });

  it("discards a replaced session during token acquisition or before a page arrives", async () => {
    const token = Promise.withResolvers<string>();
    const response = Promise.withResolvers<Response>();
    let current = true;
    const session = { isCurrent: () => current, token: vi.fn().mockReturnValueOnce(token.promise).mockResolvedValue("clerk-session") };
    const fetchImpl = vi.fn<typeof fetch>().mockReturnValue(response.promise);
    const client = clientFor(fetchImpl, session);
    const staleRevoke = client.revoke(link.id);
    current = false;
    token.resolve("old-token");
    await expect(staleRevoke).rejects.toThrow("Rabbit template links are unavailable");
    expect(fetchImpl).not.toHaveBeenCalled();

    current = true;
    const lateRead = client.list({ signal: new AbortController().signal });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    current = false;
    response.resolve(Response.json({ links: [link] }));
    await expect(lateRead).rejects.toThrow("Rabbit template links are unavailable");
  });

  it("propagates the caller's cancellation into the HTTP read", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      controller.abort();
      expect(init?.signal?.aborted).toBe(true);
      init?.signal?.throwIfAborted();
      throw new Error("Cancellation did not reach fetch");
    });
    await expect(clientFor(fetchImpl).list({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
