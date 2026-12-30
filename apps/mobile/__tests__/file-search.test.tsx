import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import FilesRoute from "../app/(drawer)/(tabs)/(apps)/files";
import { ToastHost } from "../components/ui/Toast";
import { AccountToastsProvider } from "../lib/account-toasts";
import { mobileQueryKeys } from "../lib/requests";

import { fileComputer } from "./file-computer-test-utils";
import { disposeTestQueryClient } from "./query-test-cleanup";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true }) }));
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
  mockPush.mockReset();
  computer = fileComputer();
  computer.write("plan.md", "top");
  computer.write("projects/site/docs/launch plan.md", "deep");
  computer.write("projects/planning/notes.txt", "notes");
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  cleanup();
  await computer.dispose();
  await disposeTestQueryClient(client);
});

async function openFiles() {
  render(<QueryClientProvider client={client}><AccountToastsProvider><FilesRoute /></AccountToastsProvider><ToastHost wakeSource={null} /></QueryClientProvider>);
  await screen.findByLabelText("Open projects folder");
}

const type = (text: string) => fireEvent.changeText(screen.getByLabelText("Search files"), text);
const searches = () => computer.requests.filter((request) => request.startsWith("GET /api/files/search"))
  .map((request) => Object.fromEntries(new URL(`https://x${request.slice(4)}`).searchParams));
const results = () => screen.queryAllByTestId("file-result").map((row) => row.props.accessibilityLabel);

it("shows what is in the open folder at once, then what is in every other folder, each with its place", async () => {
  await openFiles();
  type("plan");
  expect(results()).toEqual(["Open plan.md file in Files"]);
  expect(searches()).toEqual([]);

  await screen.findByLabelText("Open launch plan.md file in projects/site/docs");

  expect(results()).toHaveLength(3);
  expect(results()[0]).toBe("Open plan.md file in Files");
  expect(results()).toContain("Open planning folder in projects");
  expect(screen.getByText("projects/site/docs")).toBeTruthy();
  expect(screen.getByText("3 results")).toBeTruthy();
  expect(screen.queryByLabelText("Open projects folder")).toBeNull();
});

it("opens the file or folder that is pressed", async () => {
  await openFiles();
  type("plan");
  fireEvent.press(await screen.findByLabelText("Open launch plan.md file in projects/site/docs"));
  fireEvent.press(screen.getByLabelText("Open planning folder in projects"));

  expect(mockPush.mock.calls.map(([route]) => route)).toEqual([
    { pathname: "/file-browser/file", params: { name: "launch plan.md", path: "projects/site/docs/launch plan.md" } },
    { pathname: "/file-browser/[...path]", params: { path: ["projects", "planning"] } },
  ]);
});

it("asks once typing stops, for names only", async () => {
  await openFiles();
  for (const text of ["p", "pl", "pla", " plan "]) type(text);
  await screen.findByLabelText("Open launch plan.md file in projects/site/docs");

  expect(searches()).toEqual([{ q: "plan", limit: "100" }]);
});

it("calls off a search that newer text replaced, and never shows its answer", async () => {
  let answerOld!: () => void;
  computer.slowSearches.site = new Promise((resolve) => { answerOld = resolve; });
  await openFiles();
  type("site");
  await waitFor(() => expect(searches()).toHaveLength(1));
  type("launch");
  await screen.findByLabelText("Open launch plan.md file in projects/site/docs");
  expect(computer.aborted).toEqual(["GET /api/files/search?q=site&limit=100"]);

  await act(async () => { answerOld(); });

  expect(results()).toEqual(["Open launch plan.md file in projects/site/docs"]);
});

it("narrows what it has while it asks for the longer text", async () => {
  await openFiles();
  type("pla");
  await screen.findByLabelText("Open launch plan.md file in projects/site/docs");
  type("plann");

  expect(results()).toEqual(["Open planning folder in projects"]);
  expect(screen.getByText("Searching…")).toBeTruthy();
});

it("drops what it found when another computer is chosen", async () => {
  await openFiles();
  type("plan");
  await screen.findByLabelText("Open launch plan.md file in projects/site/docs");
  let answer!: () => void;
  computer.slowSearches.plan = new Promise((resolve) => { answer = resolve; });

  client.setQueryData(mobileQueryKeys.activeComputer("user_a"), { handle: "bob", runtimeSlot: "primary", gatewayPath: "/vm/bob" });

  await waitFor(() => expect(searches()).toHaveLength(2));
  await waitFor(() => expect(results()).toEqual(["Open plan.md file in Files"]));
  answer();
  await waitFor(() => expect(results()).toHaveLength(3));
});

it("shows placeholders while it searches, and says when nothing matches", async () => {
  await openFiles();
  type("zebra");
  expect(screen.getAllByTestId("recent-chat-skeleton-row").length).toBeGreaterThan(0);
  expect(screen.queryByText(/No files match/)).toBeNull();

  expect(await screen.findByText("No files match “zebra”.")).toBeTruthy();
  expect(screen.getByText("0 results")).toBeTruthy();
});

it("says when the other folders could not be searched, keeps what it has, and searches again on Try again", async () => {
  await openFiles();
  computer.refuse = 503;
  type("plan");
  expect(await screen.findByText("Other folders could not be searched.")).toBeTruthy();
  expect(results()).toEqual(["Open plan.md file in Files"]);

  computer.refuse = null;
  fireEvent.press(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByLabelText("Open launch plan.md file in projects/site/docs")).toBeTruthy();
  expect(screen.queryByText("Other folders could not be searched.")).toBeNull();
});

it("does not count results when nothing could be searched", async () => {
  await openFiles();
  computer.refuse = 503;
  type("nothing like it");
  expect(await screen.findByText("Unavailable")).toBeTruthy();
  expect(screen.queryByText("0 results")).toBeNull();
});

it("offers more results when there are more, and says when even those are cut off", async () => {
  for (let index = 0; index < 510; index += 1) computer.write(`many/report-${index}.txt`, "");
  await openFiles();
  type("report");
  const more = await screen.findByRole("button", { name: "Show more results" });
  expect(screen.getByText("100+ results")).toBeTruthy();

  fireEvent.press(more);

  expect(await screen.findByText("500+ results")).toBeTruthy();
  expect(searches()).toEqual([{ q: "report", limit: "100" }, { q: "report", limit: "500" }]);
  expect(screen.queryByRole("button", { name: "Show more results" })).toBeNull();
  expect(screen.getByText("Only the first 500 are shown. Type more of the name to find the rest.")).toBeTruthy();
});

it("keeps the results when more of them cannot be read", async () => {
  for (let index = 0; index < 101; index += 1) computer.write(`many/report-${index}.txt`, "");
  await openFiles();
  type("report");
  const more = await screen.findByRole("button", { name: "Show more results" });
  computer.refuse = 0;
  fireEvent.press(more);

  expect(await screen.findByText("More results could not be loaded.")).toBeTruthy();
  expect(screen.getByText("100+ results")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show more results" })).toBeTruthy();
});

it("says when the computer stopped searching before it had looked everywhere", async () => {
  computer.searchTimesOut = true;
  await openFiles();
  type("plan");

  expect(await screen.findByText("The search took too long and stopped early. Some files may be missing.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show more results" })).toBeNull();
});

it("keeps what it had found when the same search stops early the next time, until Search again finishes", async () => {
  await openFiles();
  type("plan");
  await screen.findByText("3 results");
  const found = results();

  computer.searchTimesOut = true;
  await act(() => client.invalidateQueries({ queryKey: ["mobile", "files", "search"] }));

  expect(await screen.findByText("3+ results")).toBeTruthy();
  expect(results()).toEqual(found);

  computer.searchTimesOut = false;
  computer.write("projects/planner.txt", "new");
  fireEvent.press(screen.getByRole("button", { name: "Search again" }));

  expect(await screen.findByText("4 results")).toBeTruthy();
  expect(results()).toContain("Open planner.txt file in projects");
  expect(screen.queryByText(/stopped early/)).toBeNull();
});

it("does not say that nothing matches when the search stopped before it found anything", async () => {
  computer.searchTimesOut = true;
  await openFiles();
  type("launch");

  expect(await screen.findByText("The search took too long and stopped early. Some files may be missing.")).toBeTruthy();
  expect(screen.queryByText(/No files match/)).toBeNull();
  expect(screen.getByText("Incomplete")).toBeTruthy();

  computer.searchTimesOut = false;
  fireEvent.press(screen.getByRole("button", { name: "Search again" }));

  expect(await screen.findByLabelText("Open launch plan.md file in projects/site/docs")).toBeTruthy();
  expect(screen.getByText("1 result")).toBeTruthy();
});

it("goes back to the folder when the search is cleared", async () => {
  await openFiles();
  type("plan");
  await screen.findByLabelText("Open launch plan.md file in projects/site/docs");

  fireEvent.press(screen.getByRole("button", { name: "Clear Search files" }));

  expect(screen.getByLabelText("Open projects folder")).toBeTruthy();
  expect(results()).toEqual([]);
});
