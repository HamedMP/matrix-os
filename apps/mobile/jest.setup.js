// Unistyles ships a Nitro native module that jest cannot load; its official mock
// stubs the native specs and exposes a JS StyleSheet. Load it first, then run the
// real StyleSheet.configure() so the mock registry has our themes/breakpoints.
require("react-native-unistyles/mocks");
require("./lib/unistyles");

// Native suites run as the production binary unless a target-specific test
// supplies its own immutable native application identity.
jest.mock("expo-application", () => ({ applicationId: "com.matrixos.mobile" }));

// expo-network has no native module under jest (its listener cannot be removed);
// suites see an online phone unless they mock lib/use-phone-offline (M2.12).
jest.mock("expo-network", () => ({
  NetworkStateType: { NONE: "NONE", UNKNOWN: "UNKNOWN", WIFI: "WIFI", CELLULAR: "CELLULAR" },
  useNetworkState: () => ({ type: "WIFI", isConnected: true, isInternetReachable: true }),
  getNetworkStateAsync: async () => ({ type: "WIFI", isConnected: true, isInternetReachable: true }),
  addNetworkStateListener: () => ({ remove: () => undefined }),
}));

jest.mock("react-native-reanimated", () => {
  const { FlatList, ScrollView, Text, View } = require("react-native");
  const mockReact = require("react");
  // Draws the component it wraps with every prop, `entering`/`exiting`/`layout`
  // included, so a test can read which animation a view was given.
  const createAnimatedComponent = (Component) => {
    const AnimatedComponent = mockReact.forwardRef(function AnimatedComponent(props, ref) {
      return mockReact.createElement(Component, { ...props, ref });
    });
    return AnimatedComponent;
  };
  const mockAnimated = {
    View: createAnimatedComponent(View),
    Text: createAnimatedComponent(Text),
    ScrollView: createAnimatedComponent(ScrollView),
    FlatList: createAnimatedComponent(FlatList),
    createAnimatedComponent,
  };
  // Layout animations are chains of settings (`FadeIn.duration(200).delay(50)`);
  // every step returns the same named animation.
  const layoutAnimation = (name) => {
    const animation = { animationName: name, toString: () => name };
    for (const step of [
      "duration", "delay", "springify", "damping", "stiffness", "mass",
      "easing", "reduceMotion", "withCallback", "withInitialValues",
    ]) {
      animation[step] = () => animation;
    }
    return animation;
  };
  return {
    __esModule: true,
    default: mockAnimated,
    createAnimatedComponent,
    FadeIn: layoutAnimation("FadeIn"),
    FadeOut: layoutAnimation("FadeOut"),
    FadeInLeft: layoutAnimation("FadeInLeft"),
    FadeInRight: layoutAnimation("FadeInRight"),
    FadeInUp: layoutAnimation("FadeInUp"),
    FadeInDown: layoutAnimation("FadeInDown"),
    ZoomIn: layoutAnimation("ZoomIn"),
    LinearTransition: layoutAnimation("LinearTransition"),
    ReduceMotion: { System: "system", Always: "always", Never: "never" },
    Easing: {
      linear: (t) => t,
      ease: (t) => t,
      bezier: () => (t) => t,
      in: (easing) => easing,
      out: (easing) => easing,
      inOut: (easing) => easing,
    },
    // Kept across renders, as the real one is, so a value set by a press is
    // still there when the component draws again.
    useSharedValue: (init) => {
      const ref = mockReact.useRef(null);
      if (ref.current === null) {
        const shared = {
          value: init,
          get: () => shared.value,
          set: (next) => {
            shared.value = typeof next === "function" ? next(shared.value) : next;
          },
        };
        ref.current = shared;
      }
      return ref.current;
    },
    useAnimatedStyle: (fn) => fn(),
    useReducedMotion: () => false,
    interpolate: (value, input, output) => {
      const [inStart, inEnd] = [input[0], input[input.length - 1]];
      const [outStart, outEnd] = [output[0], output[output.length - 1]];
      if (inEnd === inStart) return outStart;
      return outStart + ((value - inStart) / (inEnd - inStart)) * (outEnd - outStart);
    },
    withRepeat: (v) => v,
    withTiming: (v) => v,
    withSpring: (v) => v,
    withDelay: (_delay, v) => v,
    withSequence: (...values) => values[values.length - 1],
    cancelAnimation: jest.fn(),
  };
});

jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(),
  notificationAsync: jest.fn(),
  selectionAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: {
    Success: "success",
    Error: "error",
    Warning: "warning",
  },
}));

// The package's own mock, with named stand-ins for the provider and the
// keyboard-avoiding view, so a test can find them and read what they were told.
jest.mock("react-native-keyboard-controller", () => {
  const mock = jest.requireActual("react-native-keyboard-controller/jest");
  const { View } = require("react-native");
  const mockReact = require("react");
  function KeyboardProvider({ children }) {
    return children;
  }
  function KeyboardAvoidingView({ behavior, keyboardVerticalOffset, automaticOffset, contentContainerStyle, ...props }) {
    return mockReact.createElement(View, props);
  }
  return { ...mock, KeyboardProvider, KeyboardAvoidingView };
});

jest.mock("expo-clipboard", () => ({
  setStringAsync: jest.fn(() => Promise.resolve()),
  getStringAsync: jest.fn(() => Promise.resolve("")),
}));

// Request helpers need random bytes, while Expo's AES classes require a native
// superclass unavailable in Jest. Use Node's cryptographic implementation here.
jest.mock("expo-crypto", () => ({
  getRandomValues: (values) => require("node:crypto").randomFillSync(values),
}));

class MatrixMockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = MatrixMockWebSocket.CONNECTING;
  sent = [];
  onopen = null;
  onmessage = null;
  onerror = null;
  onclose = null;

  constructor(url, protocols, options) {
    this.url = url;
    this.protocols = protocols;
    this.options = options;
  }

  send(data) {
    this.sent.push(data);
  }

  close() {
    this.readyState = MatrixMockWebSocket.CLOSED;
    this.onclose?.({ code: 1000, reason: "" });
  }
}

global.WebSocket = MatrixMockWebSocket;

jest.mock("expo-secure-store", () => ({
  getItem: jest.fn(() => null),
  getItemAsync: jest.fn(() => Promise.resolve(null)),
  setItemAsync: jest.fn(() => Promise.resolve()),
  deleteItemAsync: jest.fn(() => Promise.resolve()),
}));

jest.mock("expo-task-manager", () => ({
  defineTask: jest.fn(),
  isAvailableAsync: jest.fn(() => Promise.resolve(false)),
  isTaskRegisteredAsync: jest.fn(() => Promise.resolve(false)),
}));

jest.mock("expo-notifications", () => ({
  getPresentedNotificationsAsync: jest.fn(() => Promise.resolve([])),
  dismissNotificationAsync: jest.fn(() => Promise.resolve()),
  setBadgeCountAsync: jest.fn(() => Promise.resolve(true)),
  registerTaskAsync: jest.fn(() => Promise.resolve(null)),
  unregisterTaskAsync: jest.fn(() => Promise.resolve(null)),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  getLastNotificationResponse: jest.fn(() => null),
  clearLastNotificationResponse: jest.fn(),
  DEFAULT_ACTION_IDENTIFIER: "expo.modules.notifications.actions.DEFAULT",
  BackgroundNotificationTaskResult: { NewData: 1, NoData: 2, Failed: 3 },
  setNotificationCategoryAsync: jest.fn(() => Promise.resolve(null)),
  scheduleNotificationAsync: jest.fn(() => Promise.resolve("local")),
  getPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true, status: "granted" })),
  requestPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true, status: "granted" })),
  getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: "ExponentPushToken[test]" })),
  setNotificationChannelAsync: jest.fn(() => Promise.resolve()),
  setNotificationHandler: jest.fn(),
  AndroidImportance: { MAX: "max" },
}));

jest.mock("@expo/vector-icons", () => {
  const { Text } = require("react-native");
  return {
    Ionicons: (props) => {
      const mockReact = require("react");
      return mockReact.createElement(
        Text,
        { testID: `icon-${props.name}` },
        props.name,
      );
    },
  };
});

jest.mock("@hugeicons/react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  return {
    HugeiconsIcon: (props) =>
      mockReact.createElement(View, props),
  };
});

jest.mock("expo-blur", () => {
  const { View } = require("react-native");
  return {
    BlurView: (props) => {
      const mockReact = require("react");
      return mockReact.createElement(
        View,
        { testID: "blur-view", ...props },
        props.children,
      );
    },
  };
});

// async-storage is a native module (null in Jest). lib/analytics imports it, and
// analytics is now pulled into most screens, so provide the official in-memory mock
// globally. Suites with their own async-storage factory still override this.
jest.mock(
  "@react-native-async-storage/async-storage",
  () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

// The composer refreshes the Clerk session token ahead of a send. Screen tests
// mock Clerk without one, so the refresh is a no-op for them; the hook's own
// suite unmocks it.
jest.mock("@/lib/use-session-token-warmup", () => ({ useSessionTokenWarmup: () => () => undefined }));

// Dictation needs the microphone's native module and the computer's speech
// routes. Screen tests get a composer without it; the hook's own suite and the
// composer's speech tests unmock or pass it.
jest.mock("@/lib/speech/use-composer-speech", () => ({ useComposerSpeech: () => undefined }));

// PostHog pulls in optional native modules (expo-file-system/application/device,
// the session-replay plugin) at import time. Stub it globally so screen tests that
// transitively import lib/analytics never load the real SDK. The provider and mask
// are passthroughs; analytics.test.ts overrides this with assertion spies.
jest.mock("posthog-react-native", () => {
  const { View } = require("react-native");
  const mockReact = require("react");
  class PostHog {
    capture() {}
    screen() {
      return Promise.resolve();
    }
    identify() {}
    reset() {}
  }
  return {
    __esModule: true,
    default: PostHog,
    PostHog,
    PostHogProvider: (props) =>
      mockReact.createElement(mockReact.Fragment, null, props.children),
    PostHogMaskView: (props) =>
      mockReact.createElement(View, props, props.children),
  };
});

// ReanimatedSwipeable needs the native worklets runtime. In tests it draws the
// row and its revealed actions side by side, so a test can press an action.
jest.mock("react-native-gesture-handler/ReanimatedSwipeable", () => {
  const mockReact = require("react");
  const { View } = require("react-native");
  const methods = { close: () => {}, openLeft: () => {}, openRight: () => {}, reset: () => {} };
  function MockSwipeable({ children, renderRightActions, renderLeftActions }) {
    return mockReact.createElement(
      View,
      null,
      children,
      renderLeftActions ? renderLeftActions({ value: 0 }, { value: 0 }, methods) : null,
      renderRightActions ? renderRightActions({ value: 0 }, { value: 0 }, methods) : null,
    );
  }
  return { __esModule: true, default: MockSwipeable, SwipeDirection: { LEFT: "left", RIGHT: "right" } };
});
