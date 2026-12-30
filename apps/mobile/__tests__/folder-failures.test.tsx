import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { RefreshControl } from "react-native";

import { FolderWorkspace } from "../components/shell/FolderWorkspace";
import { ToastHost } from "../components/ui/Toast";

import { fileComputer } from "./file-computer-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

jest.mock("expo-router", () => ({ Stack: { Screen: () => null }, useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests", () => ({
  ...jest.requireActual("@/lib/requests"),
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" }),
}));

notifyManager.setNotifyFunction((notify) => { act(notify); });

let client: QueryClient;
let computer: ReturnType<typeof fileComputer>;

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  computer = fileComputer();
  computer.write("docs/plan.md", "# Plan");
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  cleanup();
  await computer.dispose();
  await disposeTestQueryClient(client);
});

function open(...segments: string[]) {
  render(
    <QueryClientProvider client={client}>
      <FolderWorkspace segments={segments} />
      <ToastHost wakeSource={null} />
    </QueryClientProvider>,
  );
}

const pullToRefresh = () => act(async () => { screen.UNSAFE_getByType(RefreshControl).props.onRefresh(); });

it("says that a folder is not there, without offering to try again", async () => {
  open("gone");

  expect(await screen.findByText("This folder could not be found.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it.each([["gives no answer", 0], ["is unavailable", 503]])("says that the computer did not answer when it %s, and lists the folder on Try again", async (_case, status) => {
  computer.refuse = status;
  open("docs");
  expect(await screen.findByText("Your computer did not answer.")).toBeTruthy();

  computer.refuse = null;
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByLabelText("Open plan.md file")).toBeTruthy();
});

it("keeps the list when reading it again fails, and says so", async () => {
  open("docs");
  await screen.findByLabelText("Open plan.md file");

  computer.refuse = 0;
  await pullToRefresh();

  expect(await screen.findByText("Could not refresh this folder.")).toBeTruthy();
  expect(screen.getByLabelText("Open plan.md file")).toBeTruthy();
});

it("says that a folder is gone when it was deleted meanwhile", async () => {
  open("docs");
  await screen.findByLabelText("Open plan.md file");

  computer.remove("docs");
  await pullToRefresh();

  expect(await screen.findByText("This folder could not be found.")).toBeTruthy();
  expect(screen.queryByLabelText("Open plan.md file")).toBeNull();
});
