const mockPush = jest.fn();
const mockDismiss = jest.fn();
const mockBack = jest.fn();
let mockPathname = "/file-browser";
const mockFileCreationPaths: string[] = [];
const mockParams = {
  folder: "Projects",
  path: undefined as string | string[] | undefined,
  name: undefined as string | string[] | undefined,
};
type ScreenOptions = Record<string, unknown>;
const mockStackScreens: Array<{ name?: string; options?: ScreenOptions | ((props: object) => ScreenOptions) }> = [];

/** What the stack is told about a screen when it opens with `params`. */
function screenOptions(name: string, params?: object): ScreenOptions | undefined {
  const options = mockStackScreens.find((route) => route.name === name)?.options;
  return typeof options === "function" ? options({ route: { params } }) : options;
}
const mockUseComputerDirectory = jest.fn();
const mockUseComputerFilePreview = jest.fn();
const mockRefreshDirectory = jest.fn();
const mockRefreshFilePreview = jest.fn();

jest.mock("expo-image", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    Image: (props: Record<string, unknown>) => React.createElement(View, {
      testID: "file-preview-image",
      ...props,
    }),
  };
});

jest.mock("expo-router", () => ({
  Stack: Object.assign(
    ({ children }: { children: React.ReactNode }) => children,
    {
      Screen: ({ name, options }: (typeof mockStackScreens)[number]) => {
        mockStackScreens.push({ name, options });
        return null;
      },
    },
  ),
  useLocalSearchParams: () => mockParams,
  useGlobalSearchParams: () => mockParams,
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush, dismiss: mockDismiss, back: mockBack }),
}));

jest.mock("@/components/files/FileCreationControls", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    FileCreationControls: ({ currentPath }: { currentPath: string }) => {
      mockFileCreationPaths.push(currentPath);
      return React.createElement(View, { testID: "file-creation-controls", currentPath });
    },
  };
});

jest.mock("@/lib/queries/use-file-changes", () => ({ useFileChanges: () => ({}) }));
jest.mock("@/lib/account-toasts", () => ({ useAccountToasts: () => ({ scope: "user_a alice:primary" }) }));
jest.mock("@/lib/queries/use-computer-directory", () => ({
  useComputerDirectory: (...args: unknown[]) => mockUseComputerDirectory(...args),
}));

jest.mock("@/lib/queries/use-computer-file-preview", () => ({
  useComputerFilePreview: (...args: unknown[]) => mockUseComputerFilePreview(...args),
}));

import React from "react";
import * as Haptics from "expo-haptics";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { RefreshControl, ScrollView, StyleSheet as NativeStyleSheet } from "react-native";
import FileBrowserScreen from "../app/file-browser/index";
import FileBrowserLayout from "../app/file-browser/_layout";
import FileDetailScreen from "../app/file-browser/file";

describe("file browser modal stack", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStackScreens.length = 0;
    mockFileCreationPaths.length = 0;
    mockPathname = "/file-browser";
    mockParams.folder = "Projects";
    mockParams.path = undefined;
    mockParams.name = undefined;
    mockUseComputerDirectory.mockReturnValue({
      computer: { handle: "solar-vale" },
      entries: [
        { name: "matrix-os", type: "directory" },
        { name: "mobile-lab", type: "directory" },
        { name: "notes.md", type: "file" },
      ],
      isPending: false,
      isError: false,
      refresh: mockRefreshDirectory,
    });
    mockUseComputerFilePreview.mockReturnValue({
      preview: { kind: "text", content: "Hello from the real file" },
      isPending: false,
      isError: false,
      refresh: mockRefreshFilePreview,
    });
  });

  it("holds folder modal pull-to-refresh until the directory refresh completes", async () => {
    let resolveRefresh: (() => void) | undefined;
    mockRefreshDirectory.mockReturnValue(new Promise<void>((resolve) => {
      resolveRefresh = resolve;
    }));
    render(<FileBrowserScreen />);

    React.act(() => screen.UNSAFE_getByType(RefreshControl).props.onRefresh());

    expect(mockRefreshDirectory).toHaveBeenCalledTimes(1);
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
    expect(screen.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(true);

    await React.act(async () => resolveRefresh?.());
    expect(screen.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(false);
  });

  it("holds file preview pull-to-refresh until the preview refresh completes", async () => {
    let resolveRefresh: (() => void) | undefined;
    mockParams.name = "notes.md";
    mockParams.path = "Projects/notes.md";
    mockRefreshFilePreview.mockReturnValue(new Promise<void>((resolve) => {
      resolveRefresh = resolve;
    }));
    render(<FileDetailScreen />);

    React.act(() => screen.UNSAFE_getByType(RefreshControl).props.onRefresh());

    expect(mockRefreshFilePreview).toHaveBeenCalledTimes(1);
    expect(Haptics.impactAsync).toHaveBeenCalledTimes(1);
    expect(screen.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(true);

    await React.act(async () => resolveRefresh?.());
    expect(screen.UNSAFE_getByType(RefreshControl).props.refreshing).toBe(false);
  });

  it("pushes deeper folders inside the existing modal stack", () => {
    const { UNSAFE_getByType } = render(<FileBrowserScreen />);

    expect(mockUseComputerDirectory).toHaveBeenCalledWith("Projects");
    expect(UNSAFE_getByType(ScrollView)).toBeTruthy();

    expect(screen.queryByText("LOCATION")).toBeNull();
    expect(screen.queryByText("Projects")).toBeNull();
    expect(screen.getByText("notes.md")).toBeTruthy();

    const first = NativeStyleSheet.flatten(screen.getByLabelText("Open matrix-os folder").props.style);
    const second = NativeStyleSheet.flatten(screen.getByLabelText("Open mobile-lab folder").props.style);
    expect(first.backgroundColor).toBe(second.backgroundColor);
    expect(first.borderColor).toBe(second.borderColor);

    fireEvent.press(screen.getByLabelText("Open matrix-os folder"));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/file-browser/[...path]",
      params: { path: ["Projects", "matrix-os"] },
    });

    fireEvent.press(screen.getByLabelText("Open notes.md file"));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: "/file-browser/file",
      params: { name: "notes.md", path: "Projects/notes.md" },
    });
  });

  it.each([
    ["index", { folder: "Notes" }, "Notes"],
    ["index", undefined, "Projects"],
    ["[...path]", { path: ["Projects", "mobile-lab"] }, "mobile-lab"],
    ["file", { name: "notes.md", path: "Projects/notes.md" }, "notes.md"],
    ["file", { path: "Projects/plan.md" }, "plan.md"],
    ["file", undefined, "File"],
  ])("names the %s screen with %o before it is drawn", (name, params, title) => {
    render(<FileBrowserLayout />);
    expect(screenOptions(name, params)?.title).toBe(title);
  });

  it("leaves the file's name to the title and gives the preview the full screen", () => {
    mockParams.name = "notes.md";
    mockParams.path = "Projects/notes.md";

    render(<FileDetailScreen />);

    expect(mockUseComputerFilePreview).toHaveBeenCalledWith({ path: "Projects/notes.md" });
    expect(screen.queryByText("notes.md")).toBeNull();
    expect(screen.getByText("Hello from the real file")).toBeTruthy();
    expect(screen.queryByText("LOCATION")).toBeNull();
    expect(NativeStyleSheet.flatten(screen.getByTestId("file-preview-screen").props.style).flex).toBe(1);
  });

  it("shows a centered empty-file state for a zero-length text file", () => {
    mockParams.name = "empty.txt";
    mockParams.path = "Projects/empty.txt";
    mockUseComputerFilePreview.mockReturnValue({
      preview: { kind: "text", content: "" },
      isPending: false,
      isError: false,
    });

    render(<FileDetailScreen />);

    expect(screen.getByTestId("empty-file-state")).toBeTruthy();
    expect(screen.getByTestId("empty-file-icon")).toBeTruthy();
    expect(screen.getByText("this file is currently empty")).toBeTruthy();
    expect(screen.queryByTestId("file-preview-text")).toBeNull();
  });

  it("shows three skeleton tiles while a folder modal is loading", () => {
    mockUseComputerDirectory.mockReturnValue({
      computer: { handle: "solar-vale" },
      entries: [],
      isPending: true,
      isError: false,
    });

    render(<FileBrowserScreen />);

    expect(screen.getAllByTestId("file-tile-skeleton")).toHaveLength(3);
  });

  it("shows the shared empty-folder state in an empty modal directory", () => {
    mockUseComputerDirectory.mockReturnValue({
      computer: { handle: "solar-vale" },
      entries: [],
      isPending: false,
      isError: false,
    });

    render(<FileBrowserScreen />);

    expect(screen.getByTestId("empty-folder-state")).toBeTruthy();
    expect(screen.getByTestId("empty-folder-icon")).toBeTruthy();
    expect(screen.getByText("this folder is currently empty")).toBeTruthy();
  });

  it("renders authenticated image previews natively", () => {
    mockParams.name = "photo.png";
    mockParams.path = "Images/photo.png";
    mockUseComputerFilePreview.mockReturnValue({
      preview: {
        kind: "image",
        uri: "https://app.matrix-os.com/vm/solar-vale/files/Images/photo.png",
        authorization: "Bearer clerk-token",
        version: "2026-12-01T10:00:00.000Z",
      },
      isPending: false,
      isError: false,
    });

    render(<FileDetailScreen />);

    expect(screen.getByTestId("file-preview-image").props.source).toEqual({
      uri: "https://app.matrix-os.com/vm/solar-vale/files/Images/photo.png",
      headers: { Authorization: "Bearer clerk-token" },
      cacheKey: "https://app.matrix-os.com/vm/solar-vale/files/Images/photo.png#2026-12-01T10:00:00.000Z",
    });
  });

  it("uses transparent HugeIcons controls for close and back", () => {
    render(<FileBrowserLayout />);

    const rootOptions = screenOptions("index");
    const nestedOptions = screenOptions("[...path]");
    const RootHeaderItems = rootOptions?.unstable_headerLeftItems as (() => Array<{
      element: React.ReactNode;
      hidesSharedBackground?: boolean;
    }>) | undefined;
    const NestedHeaderItems = nestedOptions?.unstable_headerLeftItems as (() => Array<{
      element: React.ReactNode;
      hidesSharedBackground?: boolean;
    }>) | undefined;
    const rootItems = RootHeaderItems?.() ?? [];
    const nestedItems = NestedHeaderItems?.() ?? [];

    expect(rootItems[0]?.hidesSharedBackground).toBe(true);
    expect(nestedItems[0]?.hidesSharedBackground).toBe(true);

    render(
      <>
        {rootItems[0]?.element}
        {nestedItems[0]?.element}
      </>,
    );

    for (const label of ["Close file browser", "Back"]) {
      const style = NativeStyleSheet.flatten(screen.getByLabelText(label).props.style);
      expect(style.backgroundColor).toBe("transparent");
      expect(style.borderWidth).toBeUndefined();
      expect(style.borderColor).toBeUndefined();
    }
    expect(screen.getByTestId("file-browser-close-icon")).toBeTruthy();
    expect(screen.getByTestId("file-browser-back-icon")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Close file browser"));
    fireEvent.press(screen.getByLabelText("Back"));
    expect(mockDismiss).toHaveBeenCalledTimes(1);
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it("keeps one file-creation controller mounted above the modal stack", () => {
    const { rerender } = render(<FileBrowserLayout />);

    expect(screen.getAllByTestId("file-creation-controls")).toHaveLength(1);
    expect(mockFileCreationPaths.at(-1)).toBe("Projects");

    mockPathname = "/file-browser/Projects/mobile-lab";
    mockParams.path = ["Projects", "mobile-lab"];
    rerender(<FileBrowserLayout />);
    expect(mockFileCreationPaths.at(-1)).toBe("Projects/mobile-lab");

    mockPathname = "/file-browser/file";
    mockParams.path = "Projects/mobile-lab/notes.md";
    rerender(<FileBrowserLayout />);
    expect(mockFileCreationPaths.at(-1)).toBe("Projects/mobile-lab");
  });
});
