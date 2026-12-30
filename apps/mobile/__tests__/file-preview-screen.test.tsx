import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { RefreshControl } from "react-native";

import FileDetailScreen from "../app/file-browser/file";
import { ToastHost } from "../components/ui/Toast";
import { mobileQueryKeys } from "../lib/requests/query-keys";

import { fileComputer } from "./file-computer-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() };
let mockParams: Record<string, string> = {};

jest.mock("expo-router", () => ({
  Stack: { Screen: ({ options }: { options?: { headerRight?: () => ReactNode } }) => options?.headerRight?.() ?? null },
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));
jest.mock("@expo/ui/swift-ui", () => require("./account-menu-test-utils").swiftUiMenuMock());
jest.mock("expo-image", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Image: (props: object) => <View testID="file-preview-image" {...props} /> };
});
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_a", getToken: async () => "session-token" }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests/computers", () => ({
  fetchActiveComputer: async () => ({ handle: "alice", runtimeSlot: "primary", gatewayPath: "/vm/alice" }),
}));

notifyManager.setNotifyFunction((notify) => { act(notify); });

const PROJECT = "proj_0f8fad5b-d9cb-469f-a165-70867728950e";
const PLAN = "# Launch plan\n\nSee [the notes](../notes/week.md), [the site](https://matrix-os.com) and `make test`.\n\n- first\n- second\n";

let client: QueryClient;
let computer: ReturnType<typeof fileComputer>;

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  Object.values(mockRouter).forEach((mock) => mock.mockReset());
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
  render(
    <QueryClientProvider client={client}>
      <FileDetailScreen />
      <ToastHost wakeSource={null} />
    </QueryClientProvider>,
  );
}

const pullToRefresh = () => act(async () => { screen.UNSAFE_getByType(RefreshControl).props.onRefresh(); });

describe("a Markdown file", () => {
  it("opens formatted, and shows its raw text on request", async () => {
    computer.write("docs/plan.md", PLAN);
    open("docs/plan.md");

    expect(await screen.findByText("Launch plan")).toBeTruthy();
    expect(screen.queryByText(/# Launch plan/)).toBeNull();

    fireEvent.press(screen.getByRole("menuitem", { name: "Show raw text" }));
    expect(screen.getByTestId("file-preview-text").props.children).toBe(PLAN);

    fireEvent.press(screen.getByRole("menuitem", { name: "Show formatted text" }));
    expect(screen.getByText("Launch plan")).toBeTruthy();
    expect(screen.queryByTestId("file-preview-text")).toBeNull();
  });

  it("opens a relative link from the file's own folder", async () => {
    computer.write("docs/plan.md", PLAN);
    open("docs/plan.md");

    fireEvent.press(await screen.findByRole("link", { name: "the notes" }));

    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: "/file-browser/file", params: { name: "week.md", path: "notes/week.md" },
    });
  });

  it("does not follow a link out of the home", async () => {
    computer.write("docs/plan.md", "[secret](../../../etc/passwd) and [other](file:///etc/hosts)");
    open("docs/plan.md");

    await screen.findByText(/secret/);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("shows an empty one as empty, with nothing to switch", async () => {
    computer.write("docs/empty.md", "");
    open("docs/empty.md");

    expect(await screen.findByTestId("empty-file-state")).toBeTruthy();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });
});

describe("a file that cannot be shown", () => {
  it("says that a file is not there, without offering to try again", async () => {
    open("docs/gone.md");

    expect(await screen.findByText("This file could not be found.")).toBeTruthy();
    expect(screen.getByText("It may have been moved, renamed or deleted.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says how large a file is that is too large, and does not download it", async () => {
    computer.write("logs/day.txt", "x".repeat(2 * 1024 * 1024));
    open("logs/day.txt");

    expect(await screen.findByText("This file is too large to preview here.")).toBeTruthy();
    expect(screen.getByText("It is 2 MB. The limit is 512 KB.")).toBeTruthy();
    expect(computer.requests.some((request) => request.includes("/blob"))).toBe(false);
  });

  it("says that a type has no preview", async () => {
    computer.write("archive.zip", "PK\u0003\u0004");
    open("archive.zip");

    expect(await screen.findByText("This type of file cannot be previewed here.")).toBeTruthy();
  });

  it.each([["gives no answer", 0], ["is unavailable", 503]])("says that the computer did not answer when it %s, and reads the file on Try again", async (_case, status) => {
    computer.write("notes.txt", "Hello");
    computer.refuse = status;
    open("notes.txt");

    expect(await screen.findByText("Your computer did not answer.")).toBeTruthy();
    expect(screen.getByRole("alert")).toBeTruthy();

    computer.refuse = null;
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Hello")).toBeTruthy();
    expect(screen.queryByText("Your computer did not answer.")).toBeNull();
  });

  it("keeps a file on screen when reading it again fails", async () => {
    computer.write("notes.txt", "Hello");
    open("notes.txt");
    await screen.findByText("Hello");

    computer.refuse = 0;
    await pullToRefresh();

    expect(await screen.findByText("Could not refresh this file.")).toBeTruthy();
    expect(screen.getByText("Hello")).toBeTruthy();
  });

  it("says that a file is gone when it was deleted meanwhile", async () => {
    computer.write("notes.txt", "Hello");
    open("notes.txt");
    await screen.findByText("Hello");

    computer.remove("notes.txt");
    await pullToRefresh();

    expect(await screen.findByText("This file could not be found.")).toBeTruthy();
    expect(screen.queryByText("Hello")).toBeNull();
  });
});

it("gives its place to the folder's own screen when the path is a folder", async () => {
  computer.write("docs/guides/one.md", "One");
  open("docs/guides");

  await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith({
    pathname: "/file-browser/[...path]", params: { path: ["docs", "guides"] },
  }));
});

it("reads a picture again when it was replaced under the same name", async () => {
  computer.write("photo.png", "one");
  open("photo.png");
  const before = (await screen.findByTestId("file-preview-image")).props.source;
  expect(before).toMatchObject({ uri: "https://app.matrix-os.com/vm/alice/files/photo.png", headers: { Authorization: "Bearer session-token" } });

  await new Promise((resolve) => setTimeout(resolve, 5));
  computer.write("photo.png", "two");
  await pullToRefresh();

  await waitFor(() => expect(screen.getByTestId("file-preview-image").props.source.cacheKey).not.toBe(before.cacheKey));
});

it("says when a picture could not be loaded, and loads it on Try again", async () => {
  computer.write("photo.png", "one");
  open("photo.png");
  fireEvent(await screen.findByTestId("file-preview-image"), "error", { error: "403" });

  expect(screen.getByText("This file could not be opened.")).toBeTruthy();
  expect(screen.queryByTestId("file-preview-image")).toBeNull();
  fireEvent.press(screen.getByText("Try again"));

  expect(await screen.findByTestId("file-preview-image")).toBeTruthy();
  expect(screen.queryByText("This file could not be opened.")).toBeNull();
});

describe("a file of a project", () => {
  it("is read from the project by its slug, and keeps the project in its links", async () => {
    computer.projects = [{ id: PROJECT, slug: "site", name: "Site", kind: "github", localPath: "/srv/projects/site" }];
    computer.projectFiles = { "site/README.md": "Read [the guide](docs/guide.md)." };
    open("README.md", { projectId: PROJECT });

    fireEvent.press(await screen.findByRole("link", { name: "the guide" }));

    expect(mockRouter.push).toHaveBeenCalledWith({
      pathname: "/file-browser/file", params: { name: "guide.md", path: "docs/guide.md", projectId: PROJECT },
    });
  });

  it("is read from the home when the project is kept there", async () => {
    computer.projects = [{ id: PROJECT, slug: "site", name: "Site", kind: "folder", localPath: "/home/matrix/home/projects/site" }];
    computer.write("projects/site/notes.txt", "Kept at home");
    open("notes.txt", { projectId: PROJECT });

    expect(await screen.findByText("Kept at home")).toBeTruthy();
  });

  it("is found when its project was made after the list was read", async () => {
    client.setQueryData(mobileQueryKeys.projects("user_a", "alice:primary"), []);
    computer.projects = [{ id: PROJECT, slug: "site", name: "Site", kind: "github", localPath: "/srv/projects/site" }];
    computer.projectFiles = { "site/README.md": "Hello" };
    open("README.md", { projectId: PROJECT });

    expect(screen.queryByText("This file could not be found.")).toBeNull();
    expect(await screen.findByText("Hello")).toBeTruthy();
  });

  it("is not found when its project is no longer there", async () => {
    open("README.md", { projectId: PROJECT });

    expect(await screen.findByText("This file could not be found.")).toBeTruthy();
  });

  it("says that the computer did not answer when its projects cannot be read, and reads both on Try again", async () => {
    computer.projects = [{ id: PROJECT, slug: "site", name: "Site", kind: "github", localPath: "/srv/projects/site" }];
    computer.projectFiles = { "site/README.md": "Hello" };
    computer.refuse = 0;
    open("README.md", { projectId: PROJECT });
    await screen.findByText("Your computer did not answer.");

    computer.refuse = null;
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Hello")).toBeTruthy();
  });
});
