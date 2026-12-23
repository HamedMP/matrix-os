// The root mounts AppStoreTransactionSync: while an owner is signed in,
// StoreKit's unfinished and later transactions reach the server.
import { act, render } from "@testing-library/react-native";

import { AppStoreTransactionSync } from "@/components/purchase/AppStoreTransactionSync";
import { createAppStoreWorld, type AppStoreWorld } from "./app-store-test-world";

const mockAuth = { isLoaded: true, isSignedIn: true, userId: "user_a", getToken: jest.fn(async () => "clerk-token") };
jest.mock("@clerk/clerk-expo", () => ({ useAuth: () => mockAuth }));

let world: AppStoreWorld;

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  }
}

beforeEach(() => {
  mockAuth.isSignedIn = true;
  mockAuth.getToken = jest.fn(async () => "clerk-token");
  world = createAppStoreWorld();
});

afterEach(() => {
  world.dispose();
  jest.restoreAllMocks();
});

it("posts what StoreKit left unfinished while the owner is signed in, and stops on sign-out", async () => {
  const unfinished = world.storeKit.charge("com.matrixos.mobile.plan.builder.monthly", world.ownerToken);

  const screen = render(<AppStoreTransactionSync />);
  await settle();

  expect(world.platform.transactions).toEqual([{ transactionId: unfinished.transactionId }]);
  expect(world.storeKit.finished).toEqual([{ transactionId: unfinished.transactionId, consumable: false }]);
  expect(world.storeKit.listenerCount("purchase-updated")).toBe(1);

  mockAuth.isSignedIn = false;
  screen.rerender(<AppStoreTransactionSync />);
  await settle();
  expect(world.storeKit.listenerCount("purchase-updated")).toBe(0);
  screen.unmount();
});

it("waits for sign-in before touching StoreKit", async () => {
  mockAuth.isSignedIn = false;
  world.storeKit.charge("com.matrixos.mobile.credit.usd5", world.ownerToken);

  const screen = render(<AppStoreTransactionSync />);
  await settle();

  expect(world.platform.transactions).toEqual([]);
  expect(world.storeKit.listenerCount("purchase-updated")).toBe(0);
  screen.unmount();
});

it("reads the latest token getter without starting over, which would post unfinished purchases again", async () => {
  // Clerk hands out a new getToken on every render.
  const waiting = world.storeKit.boughtOutsideApp("com.matrixos.mobile.credit.usd5");
  world.platform.answer(waiting.transactionId, "unclaimed");
  const screen = render(<AppStoreTransactionSync />);
  await settle();

  mockAuth.getToken = jest.fn(async () => "fresh-token");
  screen.rerender(<AppStoreTransactionSync />);
  await settle();
  const renewal = world.storeKit.charge("com.matrixos.mobile.plan.builder.monthly", world.ownerToken);
  world.storeKit.deliver(renewal);
  await settle();

  expect(world.platform.transactions).toEqual([{ transactionId: waiting.transactionId }, { transactionId: renewal.transactionId }]);
  expect(world.storeKit.listenerCount("purchase-updated")).toBe(1);
  const lastCall = world.fetchMock.mock.calls.at(-1)!;
  expect((lastCall[1]!.headers as Record<string, string>).Authorization).toBe("Bearer fresh-token");
  screen.unmount();
});

it("keeps the app running on a build without StoreKit's native module", async () => {
  const missing = () => { throw new Error("Cannot find native module 'ExpoIap'"); };
  world.storeKit.module.initConnection = async () => missing();
  world.storeKit.module.addListener = missing;
  world.storeKit.module.getPendingTransactionsIOS = async () => missing();

  const screen = render(<AppStoreTransactionSync />);
  await settle();

  expect(screen.toJSON()).toBeNull();
  expect(world.platform.transactions).toEqual([]);
  screen.unmount();
});
