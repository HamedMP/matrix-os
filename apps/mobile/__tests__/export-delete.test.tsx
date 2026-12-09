import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";

import { renderSettings, settingsRoute } from "./fixtures/studio-settings";

const none = { status: "none", erasesAfter: null, completesBy: null, billingStopped: false };
const mockStatus = jest.fn(async () => none);
const mockRequest = jest.fn();
const mockFiles = jest.fn();

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "alice" }),
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn(), push: jest.fn() }) }));
jest.mock("@/lib/client", () => ({
  useMobileClient: () => ({
    account: {
      deletion: { status: mockStatus, request: mockRequest },
      export: { files: mockFiles, records: jest.fn() },
    },
  }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

const oldPage = {
  files: [{ name: "backup.zip", url: "https://app.matrix-os.com/export/backup" }],
  instructions: [],
  nextCursor: null,
};

beforeEach(() => {
  mockStatus.mockReset().mockResolvedValue(none);
  mockRequest.mockReset();
  mockFiles.mockReset().mockResolvedValueOnce(oldPage);
});

it("keeps the previous export while refresh is pending or rejected and replaces it on confirmation", async () => {
  const refresh = deferred<typeof oldPage>();
  const confirmed = deferred<typeof oldPage>();
  mockFiles.mockReturnValueOnce(refresh.promise).mockReturnValueOnce(confirmed.promise);
  const DeleteAccount = settingsRoute("delete-account");
  renderSettings(<DeleteAccount />);

  fireEvent.press(await screen.findByRole("button", { name: "Get backed-up files" }));
  expect(await screen.findByText("backup.zip")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Get backed-up files" }));
  await waitFor(() => expect(mockFiles).toHaveBeenCalledTimes(2));
  expect(screen.getByText("backup.zip")).toBeTruthy();
  await act(async () => refresh.reject(new Error("unavailable")));
  expect(screen.getByText("backup.zip")).toBeTruthy();

  fireEvent.press(screen.getByRole("button", { name: "Get backed-up files" }));
  await waitFor(() => expect(mockFiles).toHaveBeenCalledTimes(3));
  expect(screen.getByText("backup.zip")).toBeTruthy();
  await act(async () => confirmed.resolve({ ...oldPage, files: [] }));
  expect(await screen.findByText("No backed-up files were found.")).toBeTruthy();
  expect(screen.queryByText("backup.zip")).toBeNull();
});

it("keeps export state until the server confirms deletion has started", async () => {
  const refused = deferred<typeof none>();
  const confirmed = deferred<typeof none>();
  mockRequest.mockReturnValueOnce(refused.promise).mockReturnValueOnce(confirmed.promise);
  const alert = jest.spyOn(Alert, "alert").mockImplementation(
    (_title, _message, buttons) => buttons?.find((button) => button.style === "destructive")?.onPress?.(),
  );
  try {
    const DeleteAccount = settingsRoute("delete-account");
    renderSettings(<DeleteAccount />);
    fireEvent.press(await screen.findByRole("button", { name: "Get backed-up files" }));
    expect(await screen.findByText("backup.zip")).toBeTruthy();

    fireEvent.press(screen.getByRole("button", { name: "Delete account" }));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(1));
    expect(screen.getByText("backup.zip")).toBeTruthy();
    expect(screen.queryByText("Deletion in progress")).toBeNull();
    await act(async () => refused.reject(new Error("unavailable")));
    expect(screen.getByText("backup.zip")).toBeTruthy();

    fireEvent.press(screen.getByRole("button", { name: "Delete account" }));
    await waitFor(() => expect(mockRequest).toHaveBeenCalledTimes(2));
    mockStatus.mockResolvedValue({ ...none, status: "processing" });
    expect(screen.getByText("backup.zip")).toBeTruthy();
    await act(async () => confirmed.resolve({ ...none, status: "processing" }));
    expect(await screen.findByText("Deletion in progress")).toBeTruthy();
    expect(screen.queryByText("backup.zip")).toBeNull();
  } finally {
    alert.mockRestore();
  }
});
