import { searchFiles } from "../lib/requests/file-search";

const gatewayUrl = "https://app.matrix-os.com/vm/alice";
const match = (path: string, extra: object = {}) => ({ path, name: path.split("/").at(-1), type: "file", matches: [], ...extra });

function answer(results: unknown[], truncated = false) {
  return jest.spyOn(global, "fetch").mockResolvedValue({
    ok: true, status: 200, headers: { get: () => null }, json: async () => ({ query: "plan", results, truncated }),
  } as unknown as Response);
}

afterEach(() => jest.restoreAllMocks());

it("asks for names only, signed in, and sends the text as it was typed", async () => {
  const fetchMock = answer([]);
  await searchFiles("session-token", gatewayUrl, "a&b=c #1", { limit: 500 });

  const [url, init] = fetchMock.mock.calls[0]!;
  expect(url).toBe(`${gatewayUrl}/api/files/search?q=a%26b%3Dc+%231&limit=500`);
  expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer session-token");
  expect(init?.signal).toBeInstanceOf(AbortSignal);
});

it.each([
  ["one that leaves the home", match("../secrets/plan.md")],
  ["one from the top of the disk", match("/etc/plan.md")],
  ["a name that is not the path's", match("docs/plan.md", { name: "other.md" })],
  ["another type", match("docs/plan.md", { type: "socket" })],
])("leaves out %s and keeps the rest", async (_case, bad) => {
  answer([bad, match("docs/plan.md")]);

  await expect(searchFiles("t", gatewayUrl, "plan")).resolves.toEqual({
    matches: [{ path: "docs/plan.md", name: "plan.md", type: "file" }], cutShort: null,
  });
});

it("tells a full list from a search that ran out of time", async () => {
  answer([match("a/plan.md"), match("b/plan.md")], true);

  await expect(searchFiles("t", gatewayUrl, "plan", { limit: 2 })).resolves.toMatchObject({ cutShort: "limit" });
  await expect(searchFiles("t", gatewayUrl, "plan", { limit: 100 })).resolves.toMatchObject({ cutShort: "time" });
});

it("ends the request when it is called off", async () => {
  const controller = new AbortController();
  jest.spyOn(global, "fetch").mockImplementation((_input, init) => new Promise((_resolve, reject) => {
    const signal = init!.signal!;
    if (signal.aborted) reject(new Error("aborted"));
    signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const request = searchFiles("t", gatewayUrl, "plan", { signal: controller.signal });
  controller.abort();

  await expect(request).rejects.toThrow();
});
