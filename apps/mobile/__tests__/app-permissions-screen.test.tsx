import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { APP_OS_SCOPES, appOsFailure } from "@matrix-os/contracts/app-os";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "owner", getToken: async () => "owner-token", isLoaded: true, isSignedIn: true }) }));
let mockGateway: object;
jest.mock("@/lib/queries/use-active-gateway", () => ({ useActiveGateway: () => mockGateway }));
import AppPermissionsScreen from "../app/settings-detail/app-permissions";

const gatewayUrl = "https://app.matrix-os.com/vm/fixture";
const list = (scopes = ["terminal.control", "agents.run"]) => ({ ok: true, result: { apps: scopes.length ? [{ app: "tools/timer", name: "Timer", scopes }] : [] } });
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let request: jest.SpyInstance;
let client: QueryClient;
const open = () => render(<QueryClientProvider client={client}><AppPermissionsScreen /></QueryClientProvider>);
const revokeLabel = `Revoke ${APP_OS_SCOPES["terminal.control"].title} for Timer`;
const deletes = () => request.mock.calls.filter(([, init]) => init?.method === "DELETE");

beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } } });
  mockGateway = { ready: true, gatewayUrl, userId: "owner", computerKey: "fixture:live", isComputerPending: false, isComputerError: false };
  request = jest.spyOn(global, "fetch").mockImplementation(async () => reply(list()));
});
afterEach(() => { cleanup(); client.clear(); jest.restoreAllMocks(); });

it("shows loading, then each app's approved powers", async () => {
  open();
  expect(screen.getByText("Loading app permissions…")).toBeTruthy();
  expect(await screen.findByText("Timer")).toBeTruthy();
  expect(screen.getByText(APP_OS_SCOPES["terminal.control"].title)).toBeTruthy();
  expect(screen.getByText(APP_OS_SCOPES["agents.run"].title)).toBeTruthy();
  expect(String(request.mock.calls[0][0])).toBe(`${gatewayUrl}/api/app-grants`);
});

it("lists an app whose name has no readable text by its identity", async () => {
  request.mockImplementation(async () => reply({ ok: true, result: { apps: [{ app: "tools/timer", name: "\u202e\u{e0041}", scopes: ["terminal.control"] }] } }));
  open();
  expect(await screen.findByText("tools/timer")).toBeTruthy();
});

it("says when no app has a permission", async () => {
  request.mockImplementation(async () => reply(list([])));
  open();
  expect(await screen.findByText("No apps have permissions yet")).toBeTruthy();
});

it.each([
  ["an HTTP refusal", () => reply({ error: "private" }, 503)],
  ["a logical failure", () => reply(appOsFailure("unavailable"))],
])("shows %s as an error, not as an empty list, and can retry", async (_name, failure) => {
  request.mockImplementation(async () => failure());
  open();
  expect(await screen.findByText("App permissions could not be loaded.")).toBeTruthy();
  expect(screen.queryByText("No apps have permissions yet")).toBeNull();
  request.mockImplementation(async () => reply(list()));
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Timer")).toBeTruthy();
});

it("shows an error when the computer is unavailable", () => {
  mockGateway = { ...mockGateway, ready: false, gatewayUrl: null, isComputerError: true };
  open();
  expect(screen.getByText("App permissions could not be loaded.")).toBeTruthy();
});

it("revokes only after confirmation, and only the chosen power", async () => {
  open();
  fireEvent.press(await screen.findByRole("button", { name: revokeLabel }));
  expect(screen.getByText(/Timer has to ask again/)).toBeTruthy();
  expect(deletes()).toEqual([]);
  fireEvent.press(screen.getByText("Cancel"));
  expect(deletes()).toEqual([]);
  fireEvent.press(screen.getByRole("button", { name: revokeLabel }));
  request.mockImplementation(async (_url, init) => reply(init?.method === "DELETE" ? { ok: true, result: null } : list(["agents.run"])));
  await act(async () => { fireEvent.press(screen.getByText("Revoke permission")); });
  await waitFor(() => expect(screen.queryByRole("button", { name: revokeLabel })).toBeNull());
  expect(deletes().map(([url]) => String(url))).toEqual([`${gatewayUrl}/api/app-grants/tools%2Ftimer/terminal.control`]);
  expect(screen.getByText(APP_OS_SCOPES["agents.run"].title)).toBeTruthy();
});

it("keeps the permission listed when revoking fails", async () => {
  open();
  fireEvent.press(await screen.findByRole("button", { name: revokeLabel }));
  request.mockImplementation(async () => reply(appOsFailure("unavailable")));
  await act(async () => { fireEvent.press(screen.getByText("Revoke permission")); });
  expect(await screen.findByText("The permission could not be revoked. Try again.")).toBeTruthy();
  fireEvent.press(screen.getByText("Cancel"));
  expect(screen.getByRole("button", { name: revokeLabel })).toBeTruthy();
});
