import { ReadableStream } from "node:stream/web";
import { TextEncoder } from "node:util";
import { act, cleanup, render, screen } from "@testing-library/react-native";
import { fetch as expoFetch } from "expo/fetch";
import { ROUTINE_ACTION_NOTICE, type RoutineActionView } from "@matrix-os/contracts";
import { NativeRoutineActionConfirmation } from "../components/RoutineActionConfirmation";
import { mockClerkAuth } from "./clerk-auth-test-utils";

const mockAuth = { getToken: jest.fn(async () => "fixture-owner-token"), userId: "owner", sessionId: "session" };
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => mockClerkAuth(mockAuth) }));
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));

afterEach(() => { cleanup(); jest.clearAllMocks(); jest.restoreAllMocks(); });

const challengeId = `rcact_${"a".repeat(32)}`;
const view: RoutineActionView = {
  challengeId, actionDigest: "d".repeat(64), sourceKind: "chat_run", operation: "pause",
  intent: { operation: "pause", requestId: "de000000-0000-4000-8000-000000000001", routineId: `rt_${"b".repeat(24)}`, baseRevision: 3 },
  target: { botId: "bot_target", chatId: "chat_target" }, sourceLabel: "Chat chat_source",
  expiresAt: new Date(Date.now() + 120_000).toISOString(), status: "pending", title: "Allow routine pause?",
  description: ROUTINE_ACTION_NOTICE,
};

function jsonResponse(body: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes); controller.close(); },
  });
  return { ok: true, status: 200, headers: { get: () => null }, body: stream } as unknown as Response;
}

it("reads the confirmation once and keeps it answerable while Clerk returns a new getToken every render", async () => {
  jest.mocked(expoFetch).mockImplementation(async () => jsonResponse(view) as never);

  render(<NativeRoutineActionConfirmation challengeId={challengeId} gatewayUrl="https://app.matrix-os.com/vm/fixture?runtime=primary" />);
  await screen.findByText("Allow routine pause?");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)); });

  expect(expoFetch).toHaveBeenCalledTimes(1);
  expect(expoFetch).toHaveBeenCalledWith(
    `https://app.matrix-os.com/vm/fixture/~runtime/primary/api/routine-cli/actions/${challengeId}`,
    expect.objectContaining({ method: "GET", headers: { authorization: "Bearer fixture-owner-token" } }),
  );
  expect(screen.getByText("Allow routine pause?")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Allow once" }).props.accessibilityState?.disabled).toBeFalsy();
});
