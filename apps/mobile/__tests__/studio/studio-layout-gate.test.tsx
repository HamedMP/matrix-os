import { render } from "@testing-library/react-native";

let mockEnabled: boolean | null = false;
jest.mock("../../lib/ws17-flags", () => ({ useStudioV2Mobile: () => mockEnabled }));
const mockRedirect = jest.fn();
jest.mock("expo-router", () => {
  const Stack = ({ children }: { children?: unknown }) => children ?? null;
  Stack.Screen = () => null;
  return { Stack, Redirect: ({ href }: { href: string }) => { mockRedirect(href); return null; } };
});
jest.mock("../../app/_layout", () => ({ useGateway: () => ({ gateway: null }) }));
jest.mock("../../lib/inbox/inbox-context", () => ({ InboxProvider: ({ children }: { children: unknown }) => children }));
jest.mock("../../lib/client", () => ({ MobileClientProvider: ({ children }: { children: unknown }) => children }));

import StudioLayout from "../../app/(studio)/_layout";

describe("Studio v2 routes behind their flags (Greptile #4130)", () => {
  beforeEach(() => mockRedirect.mockClear());

  it("sends a direct link to the legacy shell when studio_v2_mobile is off", () => {
    mockEnabled = false;
    render(<StudioLayout />);
    expect(mockRedirect).toHaveBeenCalledWith("/(drawer)");
  });

  it("renders nothing until the flags resolve, then the Studio stack", () => {
    mockEnabled = null;
    render(<StudioLayout />);
    expect(mockRedirect).not.toHaveBeenCalled();
    mockEnabled = true;
    render(<StudioLayout />);
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});
