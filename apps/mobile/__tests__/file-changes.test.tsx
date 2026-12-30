import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { AccessibilityInfo, Text } from "react-native";

import FilesRoute from "../app/(drawer)/(tabs)/(apps)/files";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { ToastHost } from "../components/ui/Toast";
import { AccountToastsProvider } from "../lib/account-toasts";
import { mobileQueryKeys } from "../lib/requests";

import { menuAround, menuItem, menuItemLabels } from "./context-menu-test-utils";
import { fileComputer } from "./file-computer-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

jest.mock("@expo/ui/swift-ui", () => require("./context-menu-test-utils").swiftUiContextMenuModule());
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true }) }));
let mockUserId: string | null = "user_a";
let mockComputer = "alice";
jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: mockUserId !== null, userId: mockUserId, getToken: async () => (mockUserId ? "session-token" : null) }),
}));
jest.mock("@/lib/storage", () => ({ HOSTED_GATEWAY_URL: "https://app.matrix-os.com" }));
jest.mock("@/lib/requests", () => ({
  ...jest.requireActual("@/lib/requests"),
  fetchActiveComputer: async () => ({ handle: mockComputer, runtimeSlot: "primary", gatewayPath: `/vm/${mockComputer}` }),
}));

notifyManager.setNotifyFunction((notify) => { act(notify); });

let client: QueryClient;
let computer: ReturnType<typeof fileComputer>;

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(AccessibilityInfo, "isScreenReaderEnabled").mockResolvedValue(false);
  mockUserId = "user_a";
  mockComputer = "alice";
  computer = fileComputer();
  computer.write("plan.md", "the plan");
  computer.write("notes.txt", "the notes");
  computer.write("drafts/idea.md", "an idea");
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  cleanup();
  await computer.dispose();
  await disposeTestQueryClient(client);
});

/** The app: notes are drawn at its root, over the shell and over the sign-in screen alike. */
const app = () => (
  <QueryClientProvider client={client}>
    <AccountToastsProvider>{mockUserId ? <FilesRoute /> : <Text>Sign in</Text>}</AccountToastsProvider>
    <ToastHost wakeSource={null} />
  </QueryClientProvider>
);

async function openFiles() {
  render(app());
  await screen.findByLabelText("Open drafts folder");
}

const PLAN = "Open plan.md file";
const DRAFTS = "Open drafts folder";
const choose = (item: string, action: string) => fireEvent.press(menuItem(screen.getByLabelText(item), action));
const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
const shown = () => screen.queryAllByLabelText(/^Open .+ (file|folder)$/).map((tile) => tile.props.accessibilityLabel.slice(5));
const nameField = () => screen.getByLabelText("New name");
const dialogOpen = () => screen.queryByRole("button", { name: "Cancel" }) !== null;
const changes = () => computer.requests.filter((request) => request.startsWith("POST"));

function renameTo(item: string, name: string) {
  choose(item, "Rename");
  fireEvent.changeText(nameField(), name);
  press("Save");
}

function trash(item: string) {
  choose(item, "Move to Trash");
  press("Move to Trash");
}

describe("what a file offers", () => {
  it("offers Rename, then Move to Trash in red, on a long press and to a screen reader", async () => {
    await openFiles();
    for (const label of [PLAN, DRAFTS]) {
      const tile = screen.getByLabelText(label);
      expect(menuItemLabels(menuAround(tile))).toEqual(["Rename", "Move to Trash"]);
      expect(menuItem(tile, "Move to Trash").props.menuRole).toBe("destructive");
      expect(tile.props.accessibilityActions.map((action: { label: string }) => action.label)).toEqual(["Rename", "Move to Trash"]);
    }
  });

  it("offers neither on what the computer keeps for itself", async () => {
    computer.write("system/theme.json", "{}");
    computer.write("agents/one.md", "");
    computer.write("data/app.json", "{}");
    await openFiles();

    for (const name of ["system", "agents", "data"]) {
      expect(screen.getByLabelText(`Open ${name} folder`).props.accessibilityActions).toBeUndefined();
    }
  });
});

it("draws only the tiles near the screen of a large home", async () => {
  for (let index = 0; index < 300; index += 1) computer.write(`report-${index}.txt`, "");
  await openFiles();

  expect(screen.getByText("303 items")).toBeTruthy();
  expect(shown().length).toBeLessThan(60);
});

describe("renaming", () => {
  it("starts from the old name, and gives the file its new one", async () => {
    await openFiles();
    choose(PLAN, "Rename");
    expect(screen.getByText("Rename file")).toBeTruthy();
    expect(nameField().props.value).toBe("plan.md");
    // Typing replaces the name and leaves the extension.
    expect(screen.UNSAFE_getByType(ConfirmDialog).props.field.selectTo).toBe("plan".length);
    fireEvent.changeText(nameField(), "  launch.md ");
    press("Save");

    await screen.findByText("File renamed");
    expect(shown()).toEqual(["drafts folder", "launch.md file", "notes.txt file"]);
    expect(dialogOpen()).toBe(false);
    expect(computer.read("launch.md")).toBe("the plan");
    expect(computer.exists("plan.md")).toBe(false);
  });

  it("renames a folder with what is in it", async () => {
    await openFiles();
    renameTo(DRAFTS, "ideas");

    await screen.findByText("Folder renamed");
    expect(shown()).toContain("ideas folder");
    expect(computer.read("ideas/idea.md")).toBe("an idea");
  });

  it.each([
    ["nothing", "  ", "Enter a valid name without slashes or control characters."],
    ["a slash", "docs/plan.md", "Enter a valid name without slashes or control characters."],
    ["a backslash", "docs\\plan.md", "Enter a valid name without slashes or control characters."],
    ["a name the computer keeps for itself", "system", "This name is reserved. Choose another one."],
    ["the name of something in the folder", "notes.txt", "An item with this name already exists."],
  ])("does not send %s", async (_case, name, message) => {
    await openFiles();
    renameTo(PLAN, name);

    expect(screen.getByText(message)).toBeTruthy();
    expect(changes()).toEqual([]);
    fireEvent.changeText(nameField(), "other.md");
    expect(screen.queryByText(message)).toBeNull();
  });

  it("closes without a request when the name stays the same", async () => {
    await openFiles();
    renameTo(PLAN, "plan.md");

    expect(dialogOpen()).toBe(false);
    expect(changes()).toEqual([]);
  });

  it("never replaces a file that took the name since the folder was read", async () => {
    await openFiles();
    computer.write("launch.md", "made on another device");
    renameTo(PLAN, "launch.md");

    expect(await screen.findByText("An item with this name already exists.")).toBeTruthy();
    expect(dialogOpen()).toBe(true);
    expect(computer.read("launch.md")).toBe("made on another device");
    expect(computer.read("plan.md")).toBe("the plan");
    await waitFor(() => expect(shown()).toContain("launch.md file"));
  });

  it("says when the computer does not allow it", async () => {
    await openFiles();
    computer.refuseChanges = 409;
    renameTo(PLAN, "launch.md");

    expect(await screen.findByText("This file cannot be renamed here.")).toBeTruthy();
    expect(shown()).toContain("plan.md file");
  });

  it.each([["there is no connection", 0], ["the computer is not available", 503]])("keeps the name typed when %s, and tries again", async (_case, status) => {
    await openFiles();
    computer.refuse = status;
    renameTo(PLAN, "launch.md");
    expect(await screen.findByText("Could not rename this file. Check your connection and try again.")).toBeTruthy();
    expect(nameField().props.value).toBe("launch.md");
    expect(shown()).toContain("plan.md file");

    computer.refuse = null;
    press("Save");
    await screen.findByText("File renamed");
    expect(computer.read("launch.md")).toBe("the plan");
  });

  it("finds out that it was done when only the answer was lost", async () => {
    await openFiles();
    computer.loseNextAnswer = true;
    renameTo(PLAN, "launch.md");

    await screen.findByText("File renamed");
    expect(shown()).toEqual(["drafts folder", "launch.md file", "notes.txt file"]);
  });

  it("takes a file away that is gone from the computer", async () => {
    await openFiles();
    computer.remove("plan.md");
    renameTo(PLAN, "launch.md");

    await screen.findByText("This file is no longer there.");
    expect(dialogOpen()).toBe(false);
    expect(shown()).toEqual(["drafts folder", "notes.txt file"]);
  });
});

describe("moving to Trash", () => {
  it("asks first, and does nothing when cancelled", async () => {
    await openFiles();
    choose(DRAFTS, "Move to Trash");
    expect(screen.getByText("Move folder to Trash?")).toBeTruthy();
    expect(screen.getByText(/“drafts” and its contents/)).toBeTruthy();
    press("Cancel");

    expect(dialogOpen()).toBe(false);
    expect(changes()).toEqual([]);
    expect(shown()).toContain("drafts folder");
  });

  it("moves a folder, and Undo brings it back with its contents", async () => {
    await openFiles();
    trash(DRAFTS);

    await screen.findByText("Moved to Trash");
    expect(shown()).toEqual(["notes.txt file", "plan.md file"]);
    await expect(computer.trash()).resolves.toEqual(["drafts"]);

    press("Undo");
    await screen.findByText("Restored from Trash");
    expect(shown()).toEqual(["drafts folder", "notes.txt file", "plan.md file"]);
    expect(computer.read("drafts/idea.md")).toBe("an idea");
    await expect(computer.trash()).resolves.toEqual([]);
  });

  it.each([
    ["the computer refuses", 403, "This file cannot be moved to Trash here."],
    ["the computer is not available", 503, "Could not move this file to Trash. Check your connection and try again."],
  ])("keeps the file when %s", async (_case, status, message) => {
    await openFiles();
    computer.refuseChanges = status;
    trash(PLAN);

    expect(await screen.findByText(message)).toBeTruthy();
    expect(shown()).toContain("plan.md file");
    expect(computer.exists("plan.md")).toBe(true);
  });

  it("does not offer Undo for a file that someone else moved", async () => {
    await openFiles();
    computer.remove("plan.md");
    trash(PLAN);

    await screen.findByText("This file is no longer there.");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(shown()).toEqual(["drafts folder", "notes.txt file"]);
  });

  it("does not replace a file made in its place, and says so", async () => {
    await openFiles();
    trash(PLAN);
    await screen.findByText("Moved to Trash");
    computer.write("plan.md", "a new plan");
    press("Undo");

    await screen.findByText("The original location is occupied or unavailable.");
    expect(computer.read("plan.md")).toBe("a new plan");
    expect(shown()).toContain("plan.md file");
    await expect(computer.trash()).resolves.toEqual(["plan.md"]);
  });

  it("offers Undo again when it did not reach the computer", async () => {
    await openFiles();
    trash(PLAN);
    await screen.findByText("Moved to Trash");
    computer.refuse = 0;
    press("Undo");
    await screen.findByText("Could not restore from Trash.");

    computer.refuse = null;
    press("Try again");
    await screen.findByText("Restored from Trash");
    expect(shown()).toContain("plan.md file");
  });

  it("finds out that Undo was done when only the answer was lost", async () => {
    await openFiles();
    trash(PLAN);
    await screen.findByText("Moved to Trash");
    computer.loseNextAnswer = true;
    press("Undo");

    await screen.findByText("Restored from Trash");
    expect(shown()).toContain("plan.md file");
  });
});

describe("when another file takes the place of the one a dialog is about", () => {
  const RENAME = "This file changed on your computer, so it was not renamed. Check it and try again.";
  const TRASH = "This file changed on your computer, so it was not moved to Trash. Check it and try again.";
  const looks = () => computer.answered.filter((request) => request === "GET /api/files/stat?path=plan.md").length;
  /** Opens the dialog, and waits until the app knows which file it is about. */
  const ask = async (action: "Rename" | "Move to Trash") => {
    choose(PLAN, action);
    await waitFor(() => expect(looks()).toBe(1));
    if (action === "Rename") fireEvent.changeText(nameField(), "launch.md");
  };
  /** Moves the plan elsewhere on the computer and puts something else at its path. */
  const replace = (kind: "file" | "folder") => {
    computer.move("plan.md", "drafts/plan.md");
    computer.write(kind === "file" ? "plan.md" : "plan.md/other.txt", "something else");
  };
  const nothingChanged = async (kind: "file" | "folder") => {
    expect(computer.read(kind === "file" ? "plan.md" : "plan.md/other.txt")).toBe("something else");
    expect(computer.read("drafts/plan.md")).toBe("the plan");
    expect(changes()).toEqual([]);
    expect(dialogOpen()).toBe(false);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await waitFor(() => expect(shown()).toContain(`plan.md ${kind}`));
  };

  it.each(["file", "folder"] as const)("does not move the other %s to Trash, and says so", async (kind) => {
    await openFiles();
    await ask("Move to Trash");
    replace(kind);
    press("Move to Trash");

    await screen.findByText(TRASH);
    await nothingChanged(kind);
  });

  it.each(["file", "folder"] as const)("does not rename the other %s, and says so", async (kind) => {
    await openFiles();
    await ask("Rename");
    replace(kind);
    press("Save");

    await screen.findByText(RENAME);
    await nothingChanged(kind);
  });

  it("does not move another folder to Trash for the one it asked about", async () => {
    await openFiles();
    choose(DRAFTS, "Move to Trash");
    await waitFor(() => expect(computer.answered).toContain("GET /api/files/stat?path=drafts"));
    computer.move("drafts", "old drafts");
    computer.write("drafts/thesis.md", "years of work");
    press("Move to Trash");

    await screen.findByText("This folder changed on your computer, so it was not moved to Trash. Check it and try again.");
    expect(computer.read("drafts/thesis.md")).toBe("years of work");
    expect(changes()).toEqual([]);
  });

  it("does not take a folder for the file that the list still shows", async () => {
    await openFiles();
    replace("folder");
    await ask("Move to Trash");
    press("Move to Trash");

    await screen.findByText(TRASH);
    await nothingChanged("folder");
  });

  it("goes by the list when the file could not be read as the dialog opened", async () => {
    await openFiles();
    computer.refuse = 0;
    renameTo(PLAN, "launch.md");
    await screen.findByText("Could not rename this file. Check your connection and try again.");
    replace("file");
    computer.refuse = null;
    press("Save");

    await screen.findByText(RENAME);
    await nothingChanged("file");
  });

  it("still moves the file when only its content was edited", async () => {
    await openFiles();
    await ask("Move to Trash");
    computer.write("plan.md", "the plan, with more in it");
    press("Move to Trash");

    await screen.findByText("Moved to Trash");
    expect(computer.exists("plan.md")).toBe(false);
  });

  it("works on the file that is there now once the person asks again", async () => {
    await openFiles();
    await ask("Move to Trash");
    replace("file");
    press("Move to Trash");
    await screen.findByText(TRASH);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    trash(PLAN);

    await screen.findByText("Moved to Trash");
    await expect(computer.trash()).resolves.toEqual(["plan.md"]);
  });
});

describe("in search results", () => {
  const IDEA = "Open idea.md file in drafts";

  it("renames and moves what was found, and leaves the results right", async () => {
    await openFiles();
    fireEvent.changeText(screen.getByLabelText("Search files"), "idea");
    await screen.findByLabelText(IDEA);
    renameTo(IDEA, "idea two.md");
    await screen.findByLabelText("Open idea two.md file in drafts");
    expect(screen.queryByLabelText(IDEA)).toBeNull();

    trash("Open idea two.md file in drafts");
    await screen.findByText("Moved to Trash");
    expect(screen.queryAllByTestId("file-result")).toEqual([]);

    press("Undo");
    expect(await screen.findByLabelText("Open idea two.md file in drafts")).toBeTruthy();
  });

  it("moves what is inside a renamed folder along", async () => {
    computer.write("drafts/drafts list.md", "");
    await openFiles();
    fireEvent.changeText(screen.getByLabelText("Search files"), "drafts");
    await screen.findByLabelText("Open drafts list.md file in drafts");
    renameTo("Open drafts folder in Files", "old drafts");

    expect(await screen.findByLabelText("Open drafts list.md file in old drafts")).toBeTruthy();
    expect(screen.queryByLabelText("Open drafts list.md file in drafts")).toBeNull();
    expect(within(screen.getAllByTestId("file-result")[0]!).getByText("old drafts")).toBeTruthy();
  });
});

describe("after the account or its computer has left the screen", () => {
  const signIn = (userId: string | null) => {
    mockUserId = userId;
    screen.rerender(app());
  };
  const elsewhere: [string, () => Promise<unknown> | void][] = [
    ["signing out", () => signIn(null)],
    ["signing in as someone else", () => signIn("user_b")],
    ["choosing another computer", async () => {
      mockComputer = "bob";
      await act(async () => {
        await client.invalidateQueries({ queryKey: mobileQueryKeys.activeComputer("user_a") });
        // Queries tell the screens about it a moment later.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }],
  ];
  /** Holds back the answers to changes until the function it returns is called. */
  const holdAnswers = () => {
    let release = () => {};
    computer.slowChanges = new Promise((resolve) => { release = resolve; });
    return async () => act(async () => {
      release();
      // The answer, the lists that take it in, and what the person would be told.
      for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    });
  };
  const nothingIsSaid = () => {
    expect(screen.queryByTestId("toast")).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(dialogOpen()).toBe(false);
  };

  it.each(elsewhere)("takes the note and its Undo away on %s", async (_how, leave) => {
    await openFiles();
    trash(PLAN);
    await screen.findByText("Moved to Trash");
    await leave();

    nothingIsSaid();
  });

  it.each(elsewhere)("says nothing of a file moved just before %s", async (_how, leave) => {
    await openFiles();
    const release = holdAnswers();
    trash(PLAN);
    await waitFor(() => expect(computer.exists("plan.md")).toBe(false));
    await leave();
    await release();

    nothingIsSaid();
  });

  it.each(elsewhere)("closes the dialog on %s, and a late refusal does not open it again", async (_how, leave) => {
    await openFiles();
    computer.write("launch.md", "in the way");
    const release = holdAnswers();
    renameTo(PLAN, "launch.md");
    await waitFor(() => expect(changes()).toEqual(["POST /api/files/rename"]));
    await leave();
    expect(dialogOpen()).toBe(false);
    await release();

    nothingIsSaid();
  });
});
