import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { InboxScreen } from "../../components/inbox/InboxScreen";
import { InboxProvider, useInboxContext } from "../../lib/inbox/inbox-context";

const mockList = jest.fn();
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => ({ userId: "owner" }) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("../../lib/client", () => ({ useMobileClient: () => ({ computers: { list: mockList } }) }));

function InboxFromProvider() {
  const { inbox, computerCount, viewOf } = useInboxContext();
  return <InboxScreen inbox={inbox} computerCount={computerCount} viewOf={viewOf} />;
}

it("keeps Inbox pending during inventory lookup and retries the lookup after failure", async () => {
  let failList!: (reason: Error) => void;
  mockList.mockImplementationOnce(() => new Promise((_resolve, reject) => { failList = reject; })).mockResolvedValueOnce([]);
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={queries}><InboxProvider><InboxFromProvider /></InboxProvider></QueryClientProvider>);
  expect(screen.queryByText("No computers yet")).toBeNull();
  await act(async () => { failList(new Error("offline")); });
  expect(await screen.findByText("Couldn't load your computers")).toBeTruthy();
  fireEvent.press(screen.getByText("Retry"));
  expect(await screen.findByText("No computers yet")).toBeTruthy();
  expect(mockList).toHaveBeenCalledTimes(2);
});
