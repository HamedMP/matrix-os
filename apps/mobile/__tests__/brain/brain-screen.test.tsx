import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { BrainScreen } from "../../components/brain/BrainScreen";
import { CAPTURE_QUEUE_CAP, createCaptureQueue } from "../../lib/brain/capture-queue";

jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "user_1" }) }));
const mockStore = new Map<string, string>();
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: async (key: string) => mockStore.get(key) ?? null,
    setItem: async (key: string, value: string) => { mockStore.set(key, value); },
  },
}));

const mockAsk = jest.fn();
const mockCapture = jest.fn();
const mockUndo = jest.fn(async () => undefined);
const mockDaily = jest.fn(async () => ({ date: "2026-12-08", path: "Daily/2026-12-08.md", note: null, captured: [{ id: "c1", text: "call Ana", createdAt: "x" }] }));
const mockClient = { computer: () => ({ brain: { ask: mockAsk, capture: mockCapture, undoCapture: mockUndo, daily: mockDaily } }) };
jest.mock("../../lib/client", () => ({ useMobileClient: () => mockClient, FeatureUnsupportedError: class FeatureUnsupportedError extends Error {} }));

function renderBrain() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: 34, left: 0 }}>
        <BrainScreen computerId="alice:primary" computerLabel="Main computer" />
      </SafeAreaInsetsContext.Provider>
    </QueryClientProvider>,
  );
}

describe("Brain tab (M7.1, M7.5, MB-B2)", () => {
  beforeEach(() => {
    mockStore.clear();
    mockAsk.mockReset();
    mockCapture.mockReset();
    mockUndo.mockClear();
  });
  afterEach(cleanup);

  it("answers with its sources as chips, and says so when nothing answers", async () => {
    mockAsk.mockResolvedValueOnce({ status: "answered", answer: "Tuesday at 10", sources: [{ n: 1, title: "Ana", path: "People/Ana.md", excerpt: "" }] });
    renderBrain();
    expect(await screen.findByText("• call Ana")).toBeTruthy();
    fireEvent.changeText(screen.getByTestId("brain-ask-input"), "When do I see Ana?");
    await act(async () => { fireEvent.press(screen.getByTestId("brain-ask")); });
    expect(screen.getByText("Tuesday at 10")).toBeTruthy();
    expect(screen.getByTestId("brain-source-1")).toBeTruthy();
    mockAsk.mockResolvedValueOnce({ status: "no_sources", answer: null, sources: [] });
    await act(async () => { fireEvent.press(screen.getByTestId("brain-ask")); });
    expect(screen.getByText("Nothing in your brain answers that yet.")).toBeTruthy();
  });

  it("files a capture, says where, and offers Undo", async () => {
    mockCapture.mockResolvedValueOnce({ id: "cap_1", clientCaptureId: "x", status: "saved", targetPath: "People/Ana.md", undoUntil: "x", replayed: false });
    renderBrain();
    fireEvent.changeText(screen.getByTestId("brain-capture-input"), "Ana likes tea");
    await act(async () => { fireEvent.press(screen.getByTestId("brain-capture")); });
    expect(mockCapture).toHaveBeenCalledWith(expect.objectContaining({ text: "Ana likes tea", channel: "app", localDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }));
    expect(screen.getByText("Saved to People/Ana")).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Undo" })); });
    expect(mockUndo).toHaveBeenCalledWith("cap_1");
  });

  it("keeps a capture on the phone when the computer is away", async () => {
    mockCapture.mockRejectedValueOnce(new Error("offline"));
    renderBrain();
    fireEvent.changeText(screen.getByTestId("brain-capture-input"), "buy milk");
    await act(async () => { fireEvent.press(screen.getByTestId("brain-capture")); });
    expect(screen.getByText("Saved on this phone. It reaches your brain when the computer is back.")).toBeTruthy();
    expect(screen.getByTestId("brain-queued")).toBeTruthy();
  });
});

describe("capture queue (MB-B2)", () => {
  const storage = () => {
    const map = new Map<string, string>();
    return { getItem: async (k: string) => map.get(k) ?? null, setItem: async (k: string, v: string) => { map.set(k, v); } };
  };
  const item = (n: number) => ({ clientCaptureId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, computerId: "a:primary", text: `t${n}`, localDate: "2026-12-08", localTime: "03:00" });

  it("caps at 50, drops after 24 h and replays in order", async () => {
    let now = 0;
    const queue = createCaptureQueue(storage(), "u", () => now);
    for (let i = 1; i <= CAPTURE_QUEUE_CAP; i += 1) expect(await queue.add(item(i))).toBe("queued");
    expect(await queue.add(item(99))).toBe("full");
    const sent: string[] = [];
    await queue.replay(async (entry) => { sent.push(entry.text); if (sent.length === 3) throw new Error("drop"); });
    expect(sent).toEqual(["t1", "t2", "t3"]);
    expect(await queue.size()).toBe(CAPTURE_QUEUE_CAP - 2);
    now = 24 * 60 * 60 * 1000;
    expect(await queue.size()).toBe(0);
  });
});
