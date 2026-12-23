import { describe, expect, it, vi } from "vitest";
import {
  buildCommentMarkdown,
  contentTypeForPath,
  imageSize,
  main,
  parseArgs,
  resolveEndpoint,
  UsageError,
} from "../../scripts/lib/pr-evidence.mjs";
import { makeWorker, TOKEN } from "./helpers.js";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

describe("pr-evidence argument parsing", () => {
  it("parses files, commit, title, and --no-comment", () => {
    expect(parseArgs(["upload", "532", "a.png", "b.mp4", "--commit", "abcdef1", "--title", "Web Desktop", "--no-comment"])).toEqual({
      help: false,
      pr: 532,
      files: ["a.png", "b.mp4"],
      commit: "abcdef1",
      title: "Web Desktop",
      comment: false,
    });
    expect(parseArgs(["upload", "7", "a.png", "--title=Canvas"]).title).toBe("Canvas");
  });

  it.each([
    [["upload"], "PR number"],
    [["upload", "abc", "a.png"], "PR number"],
    [["upload", "1"], "file"],
    [["upload", "1", "a.png", "--commit", "xyz"], "--commit"],
    [["upload", "1", "a.png", "--title"], "--title"],
    [["upload", "1", "a.png", "--bogus"], "Unknown option"],
    [["upload", "1", ...Array.from({ length: 11 }, (_, i) => `${i}.png`)], "At most"],
    [["download", "1"], "Unknown command"],
  ])("rejects %j", (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError);
    expect(() => parseArgs(argv)).toThrow(message);
  });

  it("treats no command as help", () => {
    expect(parseArgs([])).toEqual({ help: true });
  });

  it("maps only allowlisted extensions", () => {
    expect(contentTypeForPath("x/Shot.PNG")).toBe("image/png");
    expect(contentTypeForPath("rec.mov")).toBe("video/quicktime");
    expect(contentTypeForPath("evil.svg")).toBeNull();
  });

  it("requires https except for localhost", () => {
    expect(resolveEndpoint({})).toBe("https://evidence.matrix-os.com");
    expect(resolveEndpoint({ MATRIX_PR_EVIDENCE_URL: "http://localhost:8787/x" })).toBe("http://localhost:8787");
    expect(() => resolveEndpoint({ MATRIX_PR_EVIDENCE_URL: "http://evil.example" })).toThrow(UsageError);
  });
});

function png(width: number, height: number): Uint8Array {
  const bytes = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return new Uint8Array(bytes);
}

describe("image size", () => {
  it("reads PNG, GIF, and JPEG headers", () => {
    expect(imageSize(png(1206, 2622))).toEqual({ width: 1206, height: 2622 });
    const gif = Buffer.from([...Buffer.from("GIF89a"), 0x04, 0x01, 0x34, 0x02]);
    expect(imageSize(gif)).toEqual({ width: 260, height: 564 });
    const jpeg = Buffer.from([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0, skipped
      0xff, 0xc4, 0x00, 0x04, 0x00, 0x00, // DHT, not a frame header
      0xff, 0xc2, 0x00, 0x0b, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x01, 0x00, 0x00, 0x00, // progressive frame
    ]);
    expect(imageSize(jpeg)).toEqual({ width: 1280, height: 720 });
  });

  it("returns null for truncated, zero-sized, or unknown bytes", () => {
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(imageSize(png(10, 10).slice(0, 20))).toBeNull();
    expect(imageSize(png(0, 10))).toBeNull();
    expect(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))).toBeNull();
    expect(imageSize(Buffer.from("RIFF0000WEBPVP8 0000"))).toBeNull();
  });
});

describe("comment markdown", () => {
  const url = (id: string) => `https://evidence.matrix-os.com/pr-1/0123456/${id}`;
  const phone = (name: string) => ({ name, contentType: "image/png", url: url(name), size: { width: 1206, height: 2622 } });
  const wide = (name: string) => ({ name, contentType: "image/png", url: url(name), size: { width: 2880, height: 1800 } });
  const build = (files: Parameters<typeof buildCommentMarkdown>[0]["files"]) =>
    buildCommentMarkdown({ title: null, commit: COMMIT, files });

  it("puts phone screenshots three to a captioned row", () => {
    const markdown = build(["a-1.png", "b_2.png", "c.png", "d.png"].map(phone));
    expect(markdown).toBe(
      [
        "### PR evidence",
        "",
        "Commit: `0123456789ab`",
        "",
        "| a 1 | b 2 | c |",
        "| --- | --- | --- |",
        `| <img width="230" alt="a-1.png" src="${url("a-1.png")}"> | <img width="230" alt="b 2.png" src="${url("b_2.png")}"> | <img width="230" alt="c.png" src="${url("c.png")}"> |`,
        "",
        "| d |",
        "| --- |",
        `| <img width="230" alt="d.png" src="${url("d.png")}"> |`,
        "",
      ].join("\n"),
    );
  });

  it("puts desktop screenshots and images of unknown size two to a row", () => {
    const markdown = build([wide("a.png"), { ...wide("b.png"), size: null }, wide("c.png")]);
    expect(markdown).toContain("| a | b |\n| --- | --- |\n");
    expect(markdown).toContain("| c |\n| --- |\n");
    expect(markdown.match(/<img width="360"/g)).toHaveLength(3);
  });

  it("keeps file order and never mixes phone and desktop screenshots in one row", () => {
    const markdown = build([phone("a.png"), wide("b.png"), wide("c.png"), phone("d.png")]);
    expect(markdown.match(/^\| [a-d].*\|$/gm)).toEqual(["| a |", "| b | c |", "| d |"]);
  });

  it("wraps long captions to the image width so they cannot squeeze the next screenshot", () => {
    const markdown = build([phone("Native-Mobile-Android-7.1-billing-app-store-max.png"), phone("b.png")]);
    expect(markdown).toContain("| Native Mobile Android 7.1<br>billing app store max | b |\n");
    const desktop = build([wide("Web-Desktop-billing-after-the-plan-change-is-scheduled.png")]);
    expect(desktop).toContain("| Web Desktop billing after the plan change<br>is scheduled |\n");
  });

  it("never enlarges an image past its own width", () => {
    expect(build([{ ...wide("icon.png"), size: { width: 64, height: 64 } }])).toContain('<img width="64"');
  });

  it("lists recordings as links above the screenshots", () => {
    const markdown = build([phone("a.png"), { name: "Sign-in-flow.mp4", contentType: "video/mp4", url: url("b.mp4"), size: null }]);
    expect(markdown).toContain(`**Recordings**\n\n- [Sign in flow](${url("b.mp4")})\n\n| a |`);
  });

  it("keeps file names from breaking the table, the image tag, or notifying people", () => {
    const markdown = buildCommentMarkdown({
      title: "Web Desktop + Web Canvas (build b714b18) <img>",
      commit: COMMIT,
      files: [{ ...phone("a.png"), name: 'x|y" onerror="z](javascript:q) @hamed #12 <b>.png' }],
    });
    expect(markdown).toContain("### PR evidence: Web Desktop + Web Canvas (build b714b18) img");
    expect(markdown).toContain("| x y onerror= z<br>javascript:q hamed 12 b |\n| --- |\n");
    expect(markdown).toContain(`alt="x y onerror= z javascript:q hamed 12 b .png" src="${url("a.png")}">`);
  });
});

describe("pr-evidence upload against the Worker", () => {
  function setup(options: { comment?: boolean } = {}) {
    const worker = makeWorker();
    const exec = vi.fn(async (command: string, args: string[], _opts?: { input?: string }) => {
      expect(command).toBe("gh");
      if (args[0] === "auth") return { stdout: `${TOKEN}\n` };
      if (args[0] === "pr" && args[1] === "view") return { stdout: `${COMMIT}\n` };
      if (args[0] === "pr" && args[1] === "comment") return { stdout: "" };
      throw new Error(`unexpected gh ${args.join(" ")}`);
    });
    const fetchImpl = vi.fn(async (input: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      if (init.body instanceof Uint8Array) headers.set("content-length", String(init.body.byteLength));
      return worker.handle(new Request(input, { ...init, headers }), worker.env);
    });
    const files: Record<string, Uint8Array> = {
      "shots/web-desktop.png": png(1440, 900),
      "shots/journey.webm": new Uint8Array([4, 5, 6, 7]),
    };
    const logs: string[] = [];
    const outputs: string[] = [];
    const deps = {
      exec,
      fetchImpl,
      env: {},
      readFile: async (path: string) => files[path]!,
      stat: async (path: string) => ({ isFile: () => path in files, size: files[path]?.byteLength ?? 0 }),
      log: (line: string) => logs.push(line),
      out: (text: string) => outputs.push(text),
    };
    return { worker, exec, fetchImpl, deps, logs, outputs, comment: options.comment };
  }

  it("uploads every file, defaults the commit to the PR head, and comments", async () => {
    const ctx = setup();
    const code = await main(["upload", "532", "shots/web-desktop.png", "shots/journey.webm", "--title", "Web Desktop"], ctx.deps);
    expect(code).toBe(0);
    expect(ctx.worker.bucket.objects.size).toBe(2);
    const keys = [...ctx.worker.bucket.objects.keys()];
    expect(keys.every((key) => key.startsWith("pr-532/0123456/"))).toBe(true);
    const commentCall = ctx.exec.mock.calls.find(([, args]) => args[1] === "comment")!;
    expect(commentCall[1]).toEqual(["pr", "comment", "532", "--repo", "HamedMP/matrix-os", "--body-file", "-"]);
    const viewCall = ctx.exec.mock.calls.find(([, args]) => args[1] === "view")!;
    expect(viewCall[1]).toContain("--repo");
    expect(viewCall[1][viewCall[1].indexOf("--repo") + 1]).toBe("HamedMP/matrix-os");
    const body = commentCall[2]!.input!;
    expect(body).toContain('| web desktop |\n| --- |\n| <img width="360" alt="web-desktop.png" src="https://evidence.matrix-os.com/pr-532/0123456/');
    expect(body).toMatch(/\n- \[journey\]\(https:\/\/evidence\.matrix-os\.com\/pr-532\/0123456\/[a-z2-7]{26}\.webm\)\n/);
  });

  it("reads each screenshot's size so phone captures get the phone layout", async () => {
    const ctx = setup();
    const read = ctx.deps.readFile;
    ctx.deps.readFile = async (path: string) => (await read(path)) && png(1206, 2622);
    await main(["upload", "532", "shots/web-desktop.png", "--no-comment"], ctx.deps);
    expect(ctx.outputs.join("")).toContain('<img width="230"');
  });

  it("requests each file's ticket right before uploading it so later files cannot expire", async () => {
    const ctx = setup();
    await main(["upload", "532", "shots/web-desktop.png", "shots/journey.webm"], ctx.deps);
    const sequence = ctx.fetchImpl.mock.calls.map(([, init]) => init.method);
    expect(sequence).toEqual(["POST", "PUT", "POST", "PUT"]);
  });

  it("refuses an upload URL that points away from the configured endpoint", async () => {
    const ctx = setup();
    ctx.worker.env.PUBLIC_ORIGIN = "https://elsewhere.example";
    const code = await main(["upload", "532", "shots/web-desktop.png"], ctx.deps);
    expect(code).toBe(1);
    expect(ctx.logs.join("\n")).toContain("unexpected upload URL");
  });

  it("prints markdown instead of commenting with --no-comment and honors --commit", async () => {
    const ctx = setup();
    const code = await main(["upload", "532", "shots/web-desktop.png", "--commit", "fedcba9", "--no-comment"], ctx.deps);
    expect(code).toBe(0);
    expect(ctx.exec.mock.calls.some(([, args]) => args[1] === "view" || args[1] === "comment")).toBe(false);
    expect(ctx.outputs.join("")).toContain("pr-532/fedcba9/");
  });

  it("never prints the GitHub token and reports coarse server refusals", async () => {
    const ctx = setup();
    ctx.worker.env.GITHUB_REPO = "HamedMP/matrix-os";
    ctx.exec.mockImplementation(async (_command: string, args: string[]) => {
      if (args[0] === "auth") return { stdout: "gho_" + "b".repeat(36) };
      return { stdout: COMMIT };
    });
    const code = await main(["upload", "532", "shots/web-desktop.png"], ctx.deps);
    expect(code).toBe(1);
    expect(ctx.logs.join("\n")).toContain("unauthorized");
    expect(ctx.logs.join("\n")).not.toContain("gho_");
  });

  it("rejects unsupported files before contacting GitHub", async () => {
    const ctx = setup();
    const code = await main(["upload", "532", "diagram.svg"], ctx.deps);
    expect(code).toBe(2);
    expect(ctx.exec).not.toHaveBeenCalled();
  });
});
