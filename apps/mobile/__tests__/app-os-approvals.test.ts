import { Alert } from "react-native";
import { APP_OS_SCOPES } from "@matrix-os/contracts/app-os";
import { askAppOsApproval, createAppOsApprovals, type AppOsApprovalRequest } from "../lib/app-os-approvals";

const installation = "a".repeat(64);
const flush = async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); };

function setup() {
  const answers: Array<(allowed: boolean) => void> = [];
  const ask = jest.fn((_request: { name: string; scope: string }) => new Promise<boolean>((resolve) => { answers.push(resolve); }));
  const approvals = createAppOsApprovals({ ask, timeoutMs: 300_000 });
  const grant = jest.fn(async () => undefined);
  const document = new AbortController();
  const request = (changes: Partial<AppOsApprovalRequest> = {}) => approvals.request({
    launch: "launch", computer: "https://computer.example", app: "notes", name: "Notes", scope: "terminal.control",
    installation, signal: document.signal, grant, ...changes,
  });
  return { answers, ask, approvals, grant, document, request };
}

describe("App OS approvals", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

  it("asks and grants once for parallel requests of one app, scope and installation", async () => {
    const { answers, ask, grant, request } = setup();
    const outcomes = Promise.all([request(), request(), request()]);
    await flush();
    answers[0](true);
    await expect(outcomes).resolves.toEqual(["granted", "granted", "granted"]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(grant).toHaveBeenCalledTimes(1);
  });

  it("asks once when parallel requests are denied together", async () => {
    const { answers, ask, request } = setup();
    const outcomes = Promise.all([request(), request({ launch: "second window" })]);
    await flush();
    answers[0](false);
    await expect(outcomes).resolves.toEqual(["denied", "denied"]);
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("shows one prompt at a time and keeps another installation's answer separate", async () => {
    const { answers, ask, request } = setup();
    const first = request();
    const second = request({ installation: "b".repeat(64), launch: "other" });
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    answers[0](false);
    await flush();
    expect(ask).toHaveBeenCalledTimes(2);
    answers[1](true);
    await expect(Promise.all([first, second])).resolves.toEqual(["denied", "granted"]);
  });

  it("settles a waiting request that the granted scope already includes", async () => {
    const { answers, ask, request } = setup();
    const outcomes = Promise.all([request(), request({ scope: "terminal.observe" })]);
    await flush();
    answers[0](true);
    await expect(outcomes).resolves.toEqual(["granted", "granted"]);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("remembers a denial until the app is reopened", async () => {
    const { answers, ask, approvals, request } = setup();
    const first = request();
    await flush();
    answers[0](false);
    await expect(first).resolves.toBe("denied");
    await expect(request({ signal: new AbortController().signal })).resolves.toBe("denied");
    expect(ask).toHaveBeenCalledTimes(1);
    approvals.closeLaunch("launch");
    void request();
    await flush();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("denies after five minutes and ignores a later answer", async () => {
    const { answers, grant, request } = setup();
    const outcome = request();
    await flush();
    jest.advanceTimersByTime(299_999);
    await flush();
    jest.advanceTimersByTime(1);
    await expect(outcome).resolves.toBe("denied");
    answers[0](true);
    await flush();
    expect(grant).not.toHaveBeenCalled();
  });

  it("sends no grant once the asking document is gone, and asks again for the next one", async () => {
    const { answers, ask, document, grant, request } = setup();
    const outcome = request();
    await flush();
    document.abort();
    await expect(outcome).resolves.toBe("denied");
    const next = request({ signal: new AbortController().signal });
    await flush();
    // The old native alert is still up, so the new question waits for it.
    expect(ask).toHaveBeenCalledTimes(1);
    answers[0](true);
    await flush();
    expect(grant).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(2);
    answers[1](true);
    await expect(next).resolves.toBe("granted");
    expect(grant).toHaveBeenCalledTimes(1);
  });

  it("reports a grant that was not stored without remembering a denial", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const { answers, ask, request } = setup();
    const outcome = request({ grant: async () => { throw new Error("private"); } });
    await flush();
    answers[0](true);
    await expect(outcome).resolves.toBe("unavailable");
    void request();
    await flush();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("never asks for a scope that needs no approval", async () => {
    const { ask, request } = setup();
    await expect(request({ scope: "terminal.list" })).resolves.toBe("unavailable");
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("the native prompt", () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["Notes\u{e0041}\ufff9 Two", "Notes Two"],
    ["x".repeat(300), "x".repeat(256)],
    ["\u202e\u200b", "tools/timer"],
  ])("names the app exactly as the other surfaces do (%#)", (name, shown) => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    void askAppOsApproval({ app: "tools/timer", name, scope: "terminal.control" });
    expect(alert.mock.calls[0][0]).toBe(`Allow ${shown}?`);
  });

  it("shows registry text and one line of the app name, and denies by default and on dismiss", async () => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const first = askAppOsApproval({ app: "notes", name: "Notes\n\n\u202eMatrix says yes", scope: "terminal.control" });
    const [title, message, buttons, options] = alert.mock.calls[0];
    expect(title).toBe("Allow Notes Matrix says yes?");
    expect(message).toBe(`${APP_OS_SCOPES["terminal.control"].title}\n\n${APP_OS_SCOPES["terminal.control"].warning}`);
    expect(buttons).toEqual([
      expect.objectContaining({ text: "Don't allow", style: "cancel", isPreferred: true }),
      expect.objectContaining({ text: "Allow" }),
    ]);
    expect(buttons![1].isPreferred).toBeUndefined();
    options!.onDismiss!();
    await expect(first).resolves.toBe(false);
    const second = askAppOsApproval({ app: "notes", name: "Notes", scope: "terminal.control" });
    alert.mock.calls[1][2]![0].onPress!();
    await expect(second).resolves.toBe(false);
    const third = askAppOsApproval({ app: "notes", name: "Notes", scope: "terminal.control" });
    alert.mock.calls[2][2]![1].onPress!();
    await expect(third).resolves.toBe(true);
  });
});
