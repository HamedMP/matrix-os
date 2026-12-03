import { describe, expect, it, vi } from "vitest";
import { createGoogleDriveAction, GOOGLE_DRIVE_SCOPE } from "../../packages/gateway/src/integrations/google-workspace/drive.js";

const grant = { accessToken: "owned-drive-token", scopes: [GOOGLE_DRIVE_SCOPE] };

describe("Direct Google Drive actions", () => {
  it("preserves the reviewed file search and sends only the selected grant to Google", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ files: [{ id: "file_123" }] }));
    const call = createGoogleDriveAction({ fetcher });
    await expect(call(grant, { actionId: "list_files", params: { query: "today'", maxResults: 3 } })).resolves
      .toEqual({ data: { files: [{ id: "file_123" }] } });

    const [url, init] = fetcher.mock.calls[0]!;
    const target = new URL(String(url));
    expect(target.origin + target.pathname).toBe("https://www.googleapis.com/drive/v3/files");
    expect(target.searchParams.get("q")).toBe("trashed = false and name contains 'today\\''");
    expect(target.searchParams.get("pageSize")).toBe("3");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer owned-drive-token");
    expect(init).toMatchObject({ method: "GET", redirect: "error", signal: expect.any(AbortSignal) });
  });

  it("keeps content reads bounded and uses the existing raw Drive file shape", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("# Direct text", {
      headers: { "content-type": "text/markdown" },
    })).mockResolvedValueOnce(new Response("x", {
      headers: { "content-type": "text/markdown", "content-length": String(512 * 1024 + 1) },
    }));
    const call = createGoogleDriveAction({ fetcher });
    const input = { actionId: "read_file", params: { fileId: "file_123", mimeType: "text/markdown" } };
    await expect(call(grant, input)).resolves.toEqual({ data: { fileId: "file_123", mimeType: "text/markdown", content: "# Direct text", bytes: 13 } });
    await expect(call(grant, input)).rejects.toMatchObject({ code: "file_too_large" });
    expect(String(fetcher.mock.calls[0]![0])).toBe("https://www.googleapis.com/drive/v3/files/file_123?alt=media&supportsAllDrives=true");
  });

  it("waits for the provider outcome after an approved write reaches Drive", async () => {
    const caller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      caller.abort();
      expect(init?.signal?.aborted).toBe(false);
      return Response.json({ id: "permission_123" });
    });
    const call = createGoogleDriveAction({ fetcher });
    await expect(call(grant, { actionId: "share_file", signal: caller.signal,
      params: { fileId: "file_123", email: "member@example.com", role: "reader" },
    })).resolves.toEqual({ data: { id: "permission_123" } });
  });

  it("checks write admission before dispatch and preserves multipart upload framing", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "uploaded" }));
    const call = createGoogleDriveAction({ fetcher });
    const upload = { actionId: "upload_file", params: { name: "Notes.md", content: "# Notes", mimeType: "text/markdown", folderId: "folder_123" } };
    await expect(call(grant, { ...upload, beforeSend: async () => { throw new Error("denied"); } })).rejects.toThrow("denied");
    expect(fetcher).not.toHaveBeenCalled();
    await expect(call(grant, upload)).resolves.toEqual({ data: { id: "uploaded" } });

    const [url, init] = fetcher.mock.calls[0]!;
    const target = new URL(String(url));
    expect(target.pathname).toBe("/upload/drive/v3/files");
    expect(target.searchParams.get("uploadType")).toBe("multipart");
    expect(new Headers(init?.headers).get("content-type")).toMatch(/^multipart\/related; boundary=matrix_[0-9a-f]+$/);
    expect(init?.body).toContain('{"name":"Notes.md","parents":["folder_123"]}');
    expect(init?.body).toContain("\r\n\r\n# Notes\r\n");
    expect(fetcher).toHaveBeenCalledOnce();
  });
});
