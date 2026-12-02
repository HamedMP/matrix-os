import { describe, expect, it, vi } from "vitest";
import {
  controlTowerGatewayUrl, createClerkSessionProvisioner, isEmployeeComputerRoute, openEmployeeComputer, resolveEmployeeComputerPath, startControlTowerChat,
} from "../../../shell/src/components/control-tower/shell-control-tower-client";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("shell Control Tower provisioner", () => {
  it("posts to the platform with the Clerk session cookie, never a bearer token, and parses the contract", async () => {
    const fetch = vi.fn(async () => json({ machineId: "m_ada", runtimeSlot: "factory-ada", status: "provisioning", duplicate: false }));
    const provisioner = createClerkSessionProvisioner({ origin: "https://app.matrix-os.com", fetch });
    await expect(provisioner.provisionComputer({ clientRequestId: "hire_abcdef12", employeeName: "Ada" }))
      .resolves.toMatchObject({ runtimeSlot: "factory-ada" });
    const [url, init] = fetch.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://app.matrix-os.com/api/auth/factory/computers");
    expect(init.credentials).toBe("include");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init.headers).get("authorization")).toBeNull();
    expect(JSON.parse(String(init.body))).toMatchObject({ clientRequestId: "hire_abcdef12", employeeName: "Ada" });
  });

  it("maps refusals to fixed copy and hides anything else", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(json({ error: { code: "factory_computer_limit" } }, 409))
      .mockResolvedValueOnce(json({ error: "Hetzner API: server_limit_exceeded" }, 502))
      .mockResolvedValueOnce(json({ machineId: 7 }));
    const provisioner = createClerkSessionProvisioner({ origin: "https://app.matrix-os.com", fetch });
    const input = { clientRequestId: "hire_abcdef12", employeeName: "Ada" };
    await expect(provisioner.provisionComputer(input)).rejects.toMatchObject({ message: "You have reached the factory computer limit." });
    await expect(provisioner.provisionComputer(input)).rejects.toMatchObject({ message: "Something went wrong in the factory." });
    await expect(provisioner.provisionComputer(input)).rejects.toMatchObject({ message: "Something went wrong in the factory." });
  });
});

function computer(runtimeSlot: string) {
  return {
    handle: "hamed", runtimeSlot, label: runtimeSlot === "primary" ? "Main Computer" : "Additional Computer",
    availability: "available", kind: "customer", capabilities: [],
    gatewayPath: runtimeSlot === "primary" ? "/vm/hamed" : `/vm/hamed?runtime=${runtimeSlot}`,
  };
}
const inventory = { items: [computer("primary"), computer("factory-ada")], hasMore: false, limit: 20, selectedSlot: "primary" };

// Fault detected: Open computer used `/?runtime=<slot>`, which only routes the first page load;
// the new tab's API, file, and terminal calls then went back to the main computer.
describe("opening an employee's computer from Web Control Tower", () => {
  it("resolves the employee's explicit computer route from the account inventory", async () => {
    const fetch = vi.fn(async () => json(inventory));
    await expect(resolveEmployeeComputerPath("factory-ada", { fetch })).resolves.toBe("/vm/hamed?runtime=factory-ada");
    const [url, init] = fetch.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/computers");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("returns null for a slot the inventory does not list or an invalid inventory", async () => {
    await expect(resolveEmployeeComputerPath("factory-bob", { fetch: vi.fn(async () => json(inventory)) })).resolves.toBeNull();
    await expect(resolveEmployeeComputerPath("factory-ada", { fetch: vi.fn(async () => json({ items: 1 })) })).resolves.toBeNull();
    await expect(resolveEmployeeComputerPath("factory-ada", { fetch: vi.fn(async () => json({}, 503)) })).resolves.toBeNull();
  });

  it("opens the tab within the click and navigates it to the explicit route", async () => {
    const tab = { opener: {} as unknown, location: { href: "about:blank" }, close: vi.fn() };
    const open = vi.fn(() => tab as unknown as Window);
    await openEmployeeComputer("factory-ada", { fetch: vi.fn(async () => json(inventory)), open });
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe("/vm/hamed?runtime=factory-ada");
  });

  it("closes the placeholder tab when the computer cannot be resolved", async () => {
    const tab = { opener: {} as unknown, location: { href: "about:blank" }, close: vi.fn() };
    await openEmployeeComputer("factory-bob", { fetch: vi.fn(async () => json(inventory)), open: () => tab as unknown as Window });
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("about:blank");
  });

  // Fault detected: the inventory lists at most 20 computers (main first, newest employees next),
  // so an older employee fell outside it and Open computer closed the tab for a valid employee.
  it("derives an older employee's route from the main computer when the inventory is truncated", async () => {
    const truncated = { ...inventory, hasMore: true };
    await expect(resolveEmployeeComputerPath("factory-old", { fetch: vi.fn(async () => json(truncated)) }))
      .resolves.toBe("/vm/hamed?runtime=factory-old");
    await expect(resolveEmployeeComputerPath("Bad/Slot", { fetch: vi.fn(async () => json(truncated)) })).resolves.toBeNull();
  });
});

// Fault detected: Control Tower used the current computer's gateway, so opening it on an
// employee's computer (`/vm/<handle>?runtime=<slot>`) sent coordinator calls to the employee.
describe("Web Control Tower coordinator route", () => {
  const at = (path: string) => new URL(path, "https://app.matrix-os.com");
  it("pins coordinator calls to the main computer on an explicit computer route", () => {
    expect(controlTowerGatewayUrl(at("/vm/hamed?runtime=factory-ada"))).toBe("https://app.matrix-os.com/vm/hamed/~runtime/primary");
    expect(controlTowerGatewayUrl(at("/vm/hamed/"))).toBe("https://app.matrix-os.com/vm/hamed/~runtime/primary");
  });
  it("keeps the root route, which already reaches the default computer", () => {
    expect(controlTowerGatewayUrl(at("/?runtime=factory-ada"))).toBe("https://app.matrix-os.com");
  });
});

// Fault detected: on an employee's computer, Open card opened the main computer's card chat
// through the employee computer's Chat, which cannot load that conversation.
describe("Web Control Tower card chats on an employee's computer", () => {
  const at = (path: string) => new URL(path, "https://app.matrix-os.com");
  it("recognizes an explicit employee computer route", () => {
    expect(isEmployeeComputerRoute(at("/vm/hamed?runtime=factory-ada"))).toBe(true);
    expect(isEmployeeComputerRoute(at("/vm/hamed/?runtime=factory-ada"))).toBe(true);
  });
  it("treats the main computer and the root route as the main computer", () => {
    expect(isEmployeeComputerRoute(at("/vm/hamed"))).toBe(false);
    expect(isEmployeeComputerRoute(at("/vm/hamed?runtime=primary"))).toBe(false);
    expect(isEmployeeComputerRoute(at("/?runtime=factory-ada"))).toBe(false);
  });
});

// Fault detected: Open Chat and Edit in Chat put the factory prompt into whichever chat was
// selected, replacing that conversation's unfinished draft.
describe("starting a Control Tower chat", () => {
  it("starts a fresh chat before placing the prompt in the composer", async () => {
    const calls: string[] = [];
    const chat = {
      newChat: vi.fn(async () => { calls.push("newChat"); }),
      requestComposerDraft: vi.fn(() => { calls.push("draft"); }),
    };
    const openChatWindow = vi.fn(() => { calls.push("open"); });
    await startControlTowerChat(chat, "Set up a factory", openChatWindow);
    expect(calls).toEqual(["open", "newChat", "draft"]);
    expect(chat.requestComposerDraft).toHaveBeenCalledWith("Set up a factory", { merge: true });
  });
  it("does not place the prompt when a fresh chat cannot start", async () => {
    const chat = { newChat: vi.fn(async () => { throw new Error("stale"); }), requestComposerDraft: vi.fn() };
    await startControlTowerChat(chat, "Set up a factory", vi.fn());
    expect(chat.requestComposerDraft).not.toHaveBeenCalled();
  });
});
