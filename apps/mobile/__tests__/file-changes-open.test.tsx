import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import FileBrowserLayout from "../app/file-browser/_layout";
import { ToastHost } from "../components/ui/Toast";
import { AccountToastsProvider } from "../lib/account-toasts";

import { fileComputer } from "./file-computer-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

let mockParams: Record<string, string | undefined> = {};
let mockOpen = true;
const mockListeners = new Set<() => void>();
const mockShow = () => { for (const listener of mockListeners) listener(); };
const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  dismiss: jest.fn(),
  back: jest.fn(() => { mockOpen = false; mockShow(); }),
  canGoBack: () => true,
  setParams: jest.fn((params: Record<string, string | undefined>) => { mockParams = { ...mockParams, ...params }; mockShow(); }),
};

// The file browser with one screen, the file, which goes when the router goes back.
jest.mock("expo-router", () => {
  const { useReducer, useEffect } = jest.requireActual<typeof import("react")>("react");
  function Stack() {
    const [, redraw] = useReducer((count: number) => count + 1, 0);
    useEffect(() => { mockListeners.add(redraw); return () => { mockListeners.delete(redraw); }; }, []);
    const FileScreen = require("../app/file-browser/file").default;
    return mockOpen ? <FileScreen /> : null;
  }
  Stack.Screen = ({ options }: { options?: { title?: string; headerRight?: () => ReactNode } }) => options?.headerRight?.() ?? null;
  return {
    Stack,
    useRouter: () => mockRouter,
    usePathname: () => "/file-browser/file",
    useLocalSearchParams: () => mockParams,
    useGlobalSearchParams: () => mockParams,
  };
});
jest.mock("@expo/ui/swift-ui", () => require("./account-menu-test-utils").swiftUiMenuMock());
jest.mock("@/components/files/FileCreationControls", () => ({ FileCreationControls: () => null }));
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
const mockActiveComputer = async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" });
jest.mock("@/lib/requests", () => ({ ...jest.requireActual("@/lib/requests"), fetchActiveComputer: () => mockActiveComputer() }));
jest.mock("@/lib/requests/computers", () => ({ fetchActiveComputer: () => mockActiveComputer() }));

notifyManager.setNotifyFunction((notify) => { act(notify); });

const PROJECT = "proj_0f8fad5b-d9cb-469f-a165-70867728950e";
let client: QueryClient;
let computer: ReturnType<typeof fileComputer>;

beforeEach(() => {
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.clearAllMocks();
  mockOpen = true;
  computer = fileComputer();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  cleanup();
  await computer.dispose();
  await disposeTestQueryClient(client);
});

function open(path: string, params: Record<string, string> = {}) {
  mockParams = { name: path.split("/").at(-1)!, path, ...params };
  render(app(true));
}

const app = (browser: boolean) => (
  <QueryClientProvider client={client}>
    <AccountToastsProvider>{browser ? <FileBrowserLayout /> : null}</AccountToastsProvider>
    <ToastHost wakeSource={null} />
  </QueryClientProvider>
);

const options = () => screen.queryAllByRole("menuitem").map((item) => item.props.accessibilityLabel);
const choose = (name: string) => fireEvent.press(screen.getByRole("menuitem", { name }));
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));

it("offers its actions with the raw text switch first and Move to Trash last", async () => {
  computer.write("docs/plan.md", "# The plan");
  open("docs/plan.md");
  await screen.findByText("The plan");

  expect(options()).toEqual(["Show raw text", "Rename", "Move to Trash"]);
});

it("stays on the file under its new name", async () => {
  computer.write("docs/plan.txt", "the plan");
  open("docs/plan.txt");
  await screen.findByText("the plan");
  choose("Rename");
  fireEvent.changeText(screen.getByLabelText("New name"), "launch.txt");
  press("Save");

  await screen.findByText("File renamed");
  expect(mockParams).toMatchObject({ name: "launch.txt", path: "docs/launch.txt" });
  expect(await screen.findByText("the plan")).toBeTruthy();
  expect(computer.exists("docs/launch.txt")).toBe(true);
});

it("keeps the content on screen while it is read under the new name", async () => {
  computer.write("docs/plan.txt", "the plan");
  open("docs/plan.txt");
  await screen.findByText("the plan");
  let answer!: () => void;
  computer.slowReads = new Promise((resolve) => { answer = resolve; });
  choose("Rename");
  fireEvent.changeText(screen.getByLabelText("New name"), "launch.txt");
  press("Save");

  await screen.findByText("File renamed");
  expect(screen.getByText("the plan")).toBeTruthy();
  computer.write("docs/launch.txt", "a newer plan");
  answer();
  expect(await screen.findByText("a newer plan")).toBeTruthy();
});

it("goes back once the file is in Trash, and Undo still works", async () => {
  computer.write("docs/plan.txt", "the plan");
  open("docs/plan.txt");
  await screen.findByText("the plan");
  choose("Move to Trash");
  press("Move to Trash");

  await screen.findByText("Moved to Trash");
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(computer.exists("docs/plan.txt")).toBe(false);

  press("Undo");
  await screen.findByText("Restored from Trash");
  expect(computer.read("docs/plan.txt")).toBe("the plan");
});

it("keeps Undo when the whole file browser closes with the file", async () => {
  computer.write("docs/plan.txt", "the plan");
  open("docs/plan.txt");
  await screen.findByText("the plan");
  choose("Move to Trash");
  press("Move to Trash");
  await screen.findByText("Moved to Trash");
  screen.rerender(app(false));

  press("Undo");
  await screen.findByText("Restored from Trash");
  expect(computer.read("docs/plan.txt")).toBe("the plan");
});

it("follows a project's file into the home, where it is renamed", async () => {
  computer.projects = [{ id: PROJECT, slug: "site", name: "Site", kind: "folder", localPath: "/home/matrix/home/projects/site" }];
  computer.write("projects/site/plan.txt", "the plan");
  open("plan.txt", { projectId: PROJECT });
  await screen.findByText("the plan");
  choose("Rename");
  fireEvent.changeText(screen.getByLabelText("New name"), "launch.txt");
  press("Save");

  await screen.findByText("File renamed");
  expect(mockParams).toEqual({ name: "launch.txt", path: "projects/site/launch.txt", projectId: undefined, worktreeId: undefined });
  expect(await screen.findByText("the plan")).toBeTruthy();
});

it("says that a file is not there any more when it is gone before it is renamed", async () => {
  computer.write("docs/plan.txt", "the plan");
  open("docs/plan.txt");
  await screen.findByText("the plan");
  computer.remove("docs/plan.txt");
  choose("Rename");
  fireEvent.changeText(screen.getByLabelText("New name"), "launch.txt");
  press("Save");

  await screen.findByText("This file is no longer there.");
  expect(await screen.findByText("This file could not be found.")).toBeTruthy();
  await waitFor(() => expect(options()).toEqual([]));
});

it("lets a file that cannot be shown be renamed too", async () => {
  computer.write("docs/archive.zip", "PK\0");
  open("docs/archive.zip");
  await screen.findByText("This type of file cannot be previewed here.");

  expect(options()).toEqual(["Rename", "Move to Trash"]);
});

it.each([
  ["one the computer keeps for itself", "system/theme.json", {}],
  ["one in a project outside the home", "README.txt", { projectId: PROJECT }],
])("offers no change to %s", async (_case, path, params) => {
  computer.projects = [{ id: PROJECT, slug: "far", name: "Far", kind: "folder", localPath: "/srv/far" }];
  computer.projectFiles["far/README.txt"] = "shown";
  computer.write("system/theme.json", "shown");
  open(path, params);
  await screen.findByText("shown");

  expect(options()).toEqual([]);
});
