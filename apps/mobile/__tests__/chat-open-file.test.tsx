import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { AssistantMessage } from "../components/chat/AssistantMessage";
import { OpenChatFileProvider } from "../components/chat/chat-files";
import { useOpenChatFile } from "../components/chat/use-open-chat-file";
import { ToastHost } from "../components/ui/Toast";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));

const PROJECT = "proj_0f8fad5b-d9cb-469f-a165-70867728950e";
const text = "Saved [the plan](docs/plan.md:12), `src/app.ts` and [the log](/home/matrix/home/logs/day.txt).";

/** A chat whose reply was written in `executionRoot`, and which is in `projectId` now. */
function chat(projectId: string | null, executionRoot?: unknown) {
  return {
    record: { projectId, chat: { id: "chat_1", ownerScope: { type: "personal", ownerId: "user_a" } } },
    runs: [{ id: "run_1", ...(executionRoot ? { executionRoot } : {}) }],
    activities: [],
    messages: [{ id: "msg_1", role: "assistant", runId: "run_1", parts: [{ type: "text", text }] }],
  } as unknown as CanonicalChatDetailResponse;
}

function Reply({ detail, canOpen = true }: { detail: CanonicalChatDetailResponse | null; canOpen?: boolean }) {
  const openFile = useOpenChatFile(detail);
  return (
    <>
      <OpenChatFileProvider value={canOpen ? openFile : null}>
        <AssistantMessage message={{ id: "msg_1", role: "assistant", text, activities: [], toolCalls: [], isRunning: false } as never} />
      </OpenChatFileProvider>
      <ToastHost wakeSource={null} />
    </>
  );
}

const opened = () => mockPush.mock.calls.map(([route]) => route);
const file = (params: object) => ({ pathname: "/file-browser/file", params });

beforeEach(() => mockPush.mockReset());

it("opens the files a reply names from the project it was written in, wherever the chat is now", () => {
  render(<Reply detail={chat(null, { kind: "project", projectId: PROJECT })} />);

  fireEvent.press(screen.getByRole("link", { name: "the plan" }));
  fireEvent.press(screen.getByRole("link", { name: "src/app.ts" }));
  fireEvent.press(screen.getByRole("link", { name: "the log" }));

  expect(opened()).toEqual([
    file({ name: "plan.md", path: "docs/plan.md", projectId: PROJECT }),
    file({ name: "app.ts", path: "src/app.ts", projectId: PROJECT }),
    file({ name: "day.txt", path: "logs/day.txt" }),
  ]);
});

it("uses the chat as it is when the link is pressed", () => {
  const { rerender } = render(<Reply detail={chat(null)} />);
  rerender(<Reply detail={chat(PROJECT)} />);

  fireEvent.press(screen.getByRole("link", { name: "the plan" }));

  expect(opened()).toEqual([file({ name: "plan.md", path: "docs/plan.md", projectId: PROJECT })]);
});

it("says so when it is not known where the file is", () => {
  render(<Reply detail={chat(PROJECT, { kind: "bot_workspace", botId: "bot_1" })} />);

  fireEvent.press(screen.getByRole("link", { name: "the plan" }));

  expect(mockPush).not.toHaveBeenCalled();
  expect(screen.getByText("This file cannot be opened from here.")).toBeTruthy();
});

it("leaves file names as text where nothing can open them, as in a chat someone else shared", () => {
  render(<Reply detail={chat(null)} canOpen={false} />);

  expect(screen.getByText(/the plan/)).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});
