import { fetchFilePreview } from "@/lib/requests/file-preview";

const GATEWAY = "https://app.matrix-os.com/vm/solar-vale?runtime=preview-1";
const base = "https://app.matrix-os.com/vm/solar-vale";

function stat(overrides: Record<string, unknown> = {}) {
  return Response.json({
    name: "readme.md", path: "projects/readme.md", type: "file", size: 14,
    modified: "2026-08-30T00:00:00.000Z", created: "2026-08-30T00:00:00.000Z", mime: "text/markdown",
    ...overrides,
  });
}

function descriptor(overrides: Record<string, unknown> = {}) {
  return Response.json({
    resource: { kind: "project", projectId: "lab", path: "src/app.ts" }, name: "app.ts",
    mimeType: "text/plain", sizeBytes: 12, kind: "text", version: "v1", canDownload: true,
    ...overrides,
  });
}

let fetchMock: jest.SpyInstance;
beforeEach(() => {
  fetchMock = jest.spyOn(global, "fetch");
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const read = (path: string) => fetchFilePreview("clerk-token", GATEWAY, { kind: "home", path });

describe("a preview of a file in the home", () => {
  it("reads Markdown as Markdown, at the size the computer names", async () => {
    fetchMock.mockResolvedValueOnce(stat()).mockResolvedValueOnce(new Response("# Hello"));

    await expect(read("projects/readme.md")).resolves.toEqual({ kind: "markdown", content: "# Hello" });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${base}/api/files/stat?runtime=preview-1&path=projects%2Freadme.md`,
      `${base}/api/files/blob?runtime=preview-1&path=projects%2Freadme.md`,
    ]);
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: { Authorization: "Bearer clerk-token" }, signal: expect.any(AbortSignal),
    }));
  });

  it.each([
    ["notes.txt", "text/plain"],
    ["LICENSE", "application/octet-stream"],
    ["logo.svg", "image/svg+xml"],
    ["page.html", "text/html"],
  ])("reads %s as text", async (name, mime) => {
    fetchMock.mockResolvedValueOnce(stat({ name, path: name, mime })).mockResolvedValueOnce(new Response("Hello"));

    await expect(read(name)).resolves.toEqual({ kind: "text", content: "Hello" });
  });

  it("gives a picture's address and version, without its bytes", async () => {
    fetchMock.mockResolvedValueOnce(stat({ name: "my photo.png", path: "images/my photo.png", size: 9_000_000, mime: "image/png" }));

    await expect(read("images/my photo.png")).resolves.toEqual({
      kind: "image",
      uri: `${base}/files/images/my%20photo.png?runtime=preview-1`,
      authorization: "Bearer clerk-token",
      version: "2026-08-30T00:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("says that a file is missing, also when it goes between the two reads", async () => {
    const missing = { kind: "unavailable", reason: "missing" };
    fetchMock.mockResolvedValueOnce(Response.json({ error: "Not found" }, { status: 404 }));
    await expect(read("gone.md")).resolves.toEqual(missing);

    fetchMock.mockResolvedValueOnce(stat()).mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(read("projects/readme.md")).resolves.toEqual(missing);
  });

  it("tells a folder from a file", async () => {
    fetchMock.mockResolvedValueOnce(stat({ name: "docs", path: "docs", type: "directory", size: undefined, mime: undefined }));

    await expect(read("docs")).resolves.toEqual({ kind: "folder" });
  });

  it("does not download text above the limit", async () => {
    fetchMock.mockResolvedValueOnce(stat({ name: "large.log", path: "large.log", size: 600 * 1024, mime: "text/plain" }));

    await expect(read("large.log")).resolves.toEqual({ kind: "unavailable", reason: "too-large", size: 600 * 1024 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("checks the limit again on what arrived", async () => {
    fetchMock.mockResolvedValueOnce(stat({ size: 10 })).mockResolvedValueOnce(new Response("é".repeat(300 * 1024)));

    await expect(read("projects/readme.md")).resolves.toEqual({ kind: "unavailable", reason: "too-large", size: 600 * 1024 });
  });

  it.each([
    ["report.pdf", "application/pdf", 20],
    ["clip.mp4", "video/mp4", 9_000_000],
    ["song.mp3", "audio/mpeg", 20],
    ["photo.heic", "image/heic", 20],
    ["backup.zip", "application/zip", 9_000_000],
  ])("does not download %s, which cannot be shown", async (name, mime, size) => {
    fetchMock.mockResolvedValueOnce(stat({ name, path: name, mime, size }));

    await expect(read(name)).resolves.toEqual({ kind: "unavailable", reason: "unsupported", size });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not show the bytes of a small file that is not text", async () => {
    fetchMock.mockResolvedValueOnce(stat({ name: "tool", path: "tool", mime: "application/octet-stream" }))
      .mockResolvedValueOnce(new Response("ab\0cd"));

    await expect(read("tool")).resolves.toEqual({ kind: "unavailable", reason: "unsupported", size: 5 });
  });

  it.each([503, 500, 401])("rejects with the status when the computer answers %i", async (status) => {
    fetchMock.mockImplementation(async () => new Response("secret detail", { status }));

    await expect(read("notes.txt")).rejects.toMatchObject({ status, message: "Files unavailable. Try again." });
  });

  it("asks for nothing outside the home", async () => {
    await expect(read("../etc/passwd")).rejects.toThrow("Files unavailable. Try again.");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a preview of a file in a project", () => {
  const place = { kind: "project" as const, projectId: "lab", worktreeId: "wt_1", path: "src/app.ts" };
  const query = "runtime=preview-1&kind=project&projectId=lab&worktreeId=wt_1&path=src%2Fapp.ts";

  it("is read from the project's own folder", async () => {
    fetchMock.mockResolvedValueOnce(descriptor()).mockResolvedValueOnce(new Response("export {};"));

    await expect(fetchFilePreview("clerk-token", GATEWAY, place)).resolves.toEqual({ kind: "text", content: "export {};" });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${base}/api/file-previews/metadata?${query}`,
      `${base}/api/file-previews/content?${query}`,
    ]);
  });

  it("says that a file is missing", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: "not_found" }, { status: 404 }));

    await expect(fetchFilePreview("clerk-token", GATEWAY, place)).resolves.toEqual({ kind: "unavailable", reason: "missing" });
  });

  it("gives a picture's address in the project", async () => {
    fetchMock.mockResolvedValueOnce(descriptor({ name: "logo.png", mimeType: "image/png", kind: "image" }));

    await expect(fetchFilePreview("clerk-token", GATEWAY, { ...place, path: "logo.png" })).resolves.toMatchObject({
      kind: "image", version: "v1",
      uri: `${base}/api/file-previews/content?runtime=preview-1&kind=project&projectId=lab&worktreeId=wt_1&path=logo.png`,
    });
  });
});
