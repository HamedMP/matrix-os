import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseConfigFileTextToJson } from "typescript";

type MobileAppConfig = {
  expo?: {
    icon?: string;
    orientation?: string;
    updates?: {
      url?: string;
      fallbackToCacheTimeout?: number;
    };
    runtimeVersion?: {
      policy?: string;
    };
    android?: {
      package?: string;
      adaptiveIcon?: {
        foregroundImage?: string;
        backgroundImage?: string;
        monochromeImage?: string;
      };
    };
    ios?: {
      icon?: {
        light?: string;
        dark?: string;
        tinted?: string;
      };
      supportsTablet?: boolean;
      usesAppleSignIn?: boolean;
      bundleIdentifier?: string;
      appleTeamId?: string;
    };
    plugins?: (string | [string, unknown])[];
    extra?: {
      eas?: {
        projectId?: string;
      };
    };
  };
};

type MobilePackageConfig = {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  expo?: {
    autolinking?: {
      exclude?: string[];
      android?: { exclude?: string[] };
      ios?: { exclude?: string[] };
    };
  };
};

type MobileEasConfig = {
  cli?: {
    version?: string;
    appVersionSource?: string;
  };
  build?: {
    base?: {
      node?: string;
      pnpm?: string;
    };
    development?: { channel?: string };
    "development-device"?: { channel?: string };
    preview?: {
      channel?: string;
      distribution?: string;
      environment?: string;
      env?: Record<string, string>;
    };
    production?: {
      autoIncrement?: boolean;
      channel?: string;
      environment?: string;
      env?: Record<string, string>;
      android?: {
        buildType?: string;
      };
    };
  };
  submit?: {
    production?: {
      android?: {
        track?: string;
      };
    };
  };
};

const appConfig = require("../app.json") as MobileAppConfig;
const packageConfig = require("../package.json") as MobilePackageConfig;
const easConfigPath = join(__dirname, "../eas.json");
const parsedEasConfig = parseConfigFileTextToJson(
  easConfigPath,
  readFileSync(easConfigPath, "utf8"),
);

if (parsedEasConfig.error) {
  throw parsedEasConfig.error;
}

const easConfig = parsedEasConfig.config as MobileEasConfig;

function readPngHeader(assetPath: string | undefined) {
  if (!assetPath) {
    throw new Error("The app config does not declare this image");
  }
  const header = readFileSync(join(__dirname, "..", assetPath)).subarray(0, 26);
  const colorType = header[25];
  return {
    width: header.readUInt32BE(16),
    height: header.readUInt32BE(20),
    // PNG colour types 4 and 6 carry an alpha channel; 2 is plain RGB.
    hasAlpha: colorType === 4 || colorType === 6,
  };
}

describe("mobile app icon configuration", () => {
  const iosIcon = appConfig.expo?.ios?.icon;
  const adaptiveIcon = appConfig.expo?.android?.adaptiveIcon;
  const master = { width: 1024, height: 1024 };

  it("ships opaque 1024px artwork for every iOS look", () => {
    // The App Store rejects an icon with an alpha channel, an opaque dark icon
    // stops iOS from drawing its own dark ground behind the mark, and Expo
    // flattens the tinted variant onto white, which would erase a light mark
    // delivered on a clear ground.
    for (const icon of [appConfig.expo?.icon, iosIcon?.light, iosIcon?.dark, iosIcon?.tinted]) {
      expect(readPngHeader(icon)).toEqual({ ...master, hasAlpha: false });
    }
  });

  it("gives Android separate foreground, background and themed layers", () => {
    // Android cuts the two colour layers into the launcher's shape and recolours
    // the themed layer, so the mark needs a clear ground and the background none.
    expect(readPngHeader(adaptiveIcon?.foregroundImage)).toEqual({ ...master, hasAlpha: true });
    expect(readPngHeader(adaptiveIcon?.monochromeImage)).toEqual({ ...master, hasAlpha: true });
    expect(readPngHeader(adaptiveIcon?.backgroundImage)).toEqual({ ...master, hasAlpha: false });
  });

  it("ships splash artwork with a clear ground for both colour schemes", () => {
    // The native splash paints a background colour and centres the image on
    // it, so an opaque image would show as a square in the wrong shade.
    const plugin = (appConfig.expo?.plugins ?? []).find(
      (entry) => Array.isArray(entry) && entry[0] === "expo-splash-screen",
    );
    const options = (Array.isArray(plugin) ? plugin[1] : undefined) as
      | { image?: string; dark?: { image?: string } }
      | undefined;

    expect(readPngHeader(options?.image)).toEqual({ ...master, hasAlpha: true });
    expect(readPngHeader(options?.dark?.image)).toEqual({ ...master, hasAlpha: true });
  });

  it("ships a status bar icon Android can draw from its alpha channel", () => {
    const plugin = (appConfig.expo?.plugins ?? []).find(
      (entry) => Array.isArray(entry) && entry[0] === "expo-notifications",
    );
    const options = (Array.isArray(plugin) ? plugin[1] : undefined) as { icon?: string } | undefined;

    expect(readPngHeader(options?.icon)).toEqual({ width: 96, height: 96, hasAlpha: true });
  });
});

describe("mobile native orientation configuration", () => {
  it("allows portrait and landscape on phones and tablets", () => {
    expect(appConfig.expo?.orientation).toBe("default");
    expect(appConfig.expo?.ios?.supportsTablet).toBe(true);
  });
});

describe("mobile iOS scene life cycle", () => {
  // Apps built with Xcode 27 (the iOS 27 SDK) must start through UIKit scenes,
  // or they open to a black screen on iOS 27. SDK 58 does this by default; SDK
  // 57 only does it when expo-build-properties sets `ios.enableSceneSupport`,
  // and SDK 58 warns that the flag is left over. See
  // https://github.com/expo/fyi/blob/main/ios-scene-lifecycle.md
  const plugin = (appConfig.expo?.plugins ?? []).find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-build-properties",
  );
  const options = (Array.isArray(plugin) ? plugin[1] : undefined) as
    | { ios?: { enableSceneSupport?: boolean } }
    | undefined;
  const sdkMajor = Number(/\d+/.exec(packageConfig.dependencies?.expo ?? "")?.[0]);

  it("starts through scenes so Xcode 27 builds open on iOS 27", () => {
    if (sdkMajor >= 58) {
      expect(options?.ios?.enableSceneSupport).toBeUndefined();
    } else {
      expect(options?.ios?.enableSceneSupport).toBe(true);
    }
  });
});

describe("mobile Android release configuration", () => {
  it("keeps R8 off in release builds until a minified build has been checked", () => {
    // SDK 58 turns R8 on for release builds by default. Code that a library
    // reaches by reflection can be stripped, which only shows up as a crash in
    // a store build, so the switch is a separate, tested change.
    const plugin = (appConfig.expo?.plugins ?? []).find(
      (entry) => Array.isArray(entry) && entry[0] === "expo-build-properties",
    );
    const options = (Array.isArray(plugin) ? plugin[1] : undefined) as
      | { android?: { enableMinifyInReleaseBuilds?: boolean } }
      | undefined;

    expect(options?.android?.enableMinifyInReleaseBuilds).toBe(false);
  });

  it("declares the Expo config plugin dependency used by native plugins", () => {
    // Expo config plugins must stay aligned with SDK 58; upgrades should update
    // this pin deliberately instead of accepting an arbitrary transitive version.
    expect(packageConfig.devDependencies?.["@expo/config-plugins"]).toBe("58.0.12");
  });

  it("builds a versioned Android App Bundle with the supported toolchain", () => {
    expect(appConfig.expo?.android?.package).toBe("com.matrixos.mobile");
    expect(easConfig.cli?.version).toBe(">= 20.1.0");
    expect(easConfig.cli?.appVersionSource).toBe("remote");
    expect(easConfig.build?.base).toEqual({
      node: "24.14.0",
      pnpm: "10.33.4",
    });
    expect(easConfig.build?.production?.autoIncrement).toBe(true);
    expect(easConfig.build?.production?.android?.buildType).toBe("app-bundle");
  });

  it("defaults Android submissions to the internal Play track", () => {
    expect(easConfig.submit?.production?.android?.track).toBe("internal");
  });
});

describe("mobile Sign in with Apple configuration", () => {
  const pluginNames = (appConfig.expo?.plugins ?? []).map((plugin) =>
    typeof plugin === "string" ? plugin : plugin[0],
  );

  it("requests the Sign in with Apple capability for the registered app", () => {
    // EAS reads this flag to sync the capability onto the App ID; the Clerk
    // native application is registered against this exact team and bundle.
    expect(appConfig.expo?.ios?.usesAppleSignIn).toBe(true);
    expect(appConfig.expo?.ios?.bundleIdentifier).toBe("com.matrixos.mobile");
    expect(appConfig.expo?.ios?.appleTeamId).toBe("PX4JL74Y2K");
  });

  it("ships the native module and the plugin that writes its entitlement", () => {
    expect(packageConfig.dependencies?.["expo-apple-authentication"]).toBe("~58.0.2");
    expect(pluginNames).toContain("expo-apple-authentication");
  });
});

describe("workspace package extensions", () => {
  // `eas build` shells out to the expo CLI from the pnpm store, where a package
  // can only see dependencies it declares. react-native-edge-to-edge's Expo
  // plugin requires @expo/config-plugins without declaring it, which fails the
  // build before the project is even uploaded. pnpm only honours these from
  // package.json here, not from pnpm-workspace.yaml.
  const rootPackage = require("../../../package.json") as {
    pnpm?: { packageExtensions?: Record<string, { dependencies?: Record<string, string> }> };
  };
  const workspaceConfig = readFileSync(join(__dirname, "../../../pnpm-workspace.yaml"), "utf8");

  it("declares the Expo config-plugins dependency that the plugin loader needs", () => {
    // Keyed on `@*` on purpose: pinning an exact version means the next
    // react-native-edge-to-edge upgrade silently stops matching and the EAS
    // build starts failing again.
    const extensions = rootPackage.pnpm?.packageExtensions ?? {};
    const keys = Object.keys(extensions).filter((key) =>
      key.startsWith("react-native-edge-to-edge@"),
    );

    expect(keys).toEqual(["react-native-edge-to-edge@*"]);
    expect(extensions[keys[0]]?.dependencies?.["@expo/config-plugins"]).toBe("58.0.12");
  });

  it("keeps package extensions out of pnpm-workspace.yaml, where they are ignored", () => {
    expect(workspaceConfig).not.toMatch(/^packageExtensions:/m);
  });
});

describe("mobile over-the-air update configuration", () => {
  it("ships expo-updates so builds can fetch JS updates without a store release", () => {
    expect(packageConfig.dependencies?.["expo-updates"]).toBe("~58.0.21");
  });

  it("points updates at the EAS Update endpoint for this project", () => {
    const projectId = appConfig.expo?.extra?.eas?.projectId;
    expect(projectId).toBeTruthy();
    expect(appConfig.expo?.updates?.url).toBe(`https://u.expo.dev/${projectId}`);
  });

  it("gates updates on the app version so an update never lands on mismatched native code", () => {
    expect(appConfig.expo?.runtimeVersion?.policy).toBe("appVersion");
  });

  it("binds every build profile to its own update channel", () => {
    // A build with no channel can never receive an update, so each profile must
    // declare one and production must not share a channel with internal builds.
    expect(easConfig.build?.development?.channel).toBe("development");
    expect(easConfig.build?.["development-device"]?.channel).toBe("development");
    expect(easConfig.build?.preview?.channel).toBe("preview");
    expect(easConfig.build?.production?.channel).toBe("production");
  });

  it("builds both release channels against the production EAS environment", () => {
    // A preview update is promoted to production byte-for-byte, so the preview
    // binary and its bundles must read the same variables as production. Without
    // an explicit environment an internal build resolves to the empty `preview`
    // EAS environment and ships with no Clerk key.
    expect(easConfig.build?.preview?.distribution).toBe("internal");
    expect(easConfig.build?.preview?.environment).toBe("production");
    expect(easConfig.build?.production?.environment).toBe("production");
  });

  it("keeps public runtime variables out of build profiles so binaries and updates cannot drift", () => {
    // `eas update` never reads a build profile's `env`, so a variable declared
    // there reaches the store binary but not the update that replaces its JS.
    for (const profile of [easConfig.build?.preview, easConfig.build?.production]) {
      const publicKeys = Object.keys(profile?.env ?? {}).filter((key) =>
        key.startsWith("EXPO_PUBLIC_"),
      );
      expect(publicKeys).toEqual([]);
    }
  });
});

describe("mobile dictation configuration", () => {
  const plugin = (appConfig.expo?.plugins ?? []).find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-audio",
  );
  const options = (Array.isArray(plugin) ? plugin[1] : undefined) as Record<string, unknown> | undefined;
  const expo = appConfig.expo as {
    ios?: { infoPlist?: Record<string, unknown> };
    android?: { permissions?: string[] };
  } | undefined;

  it("records from the microphone with expo-audio, only while the app is open", () => {
    expect(packageConfig.dependencies?.["expo-audio"]).toBeDefined();
    expect(options).toMatchObject({ enableBackgroundRecording: false, enableBackgroundPlayback: false, recordAudioAndroid: true });
  });

  it("asks for the microphone in the words the app already uses", () => {
    expect(options?.microphonePermission).toBe(expo?.ios?.infoPlist?.NSMicrophoneUsageDescription);
    expect(expo?.android?.permissions).toContain("android.permission.RECORD_AUDIO");
  });
});

describe("mobile App Store purchases configuration", () => {
  const autolinking = packageConfig.expo?.autolinking;
  const expo = appConfig.expo as { android?: { permissions?: string[] } } | undefined;

  it("links StoreKit through expo-iap on iOS", () => {
    expect(packageConfig.dependencies?.["expo-iap"]).toBe("6.7.2");
    expect(autolinking?.exclude ?? []).not.toContain("expo-iap");
    expect(autolinking?.ios?.exclude ?? []).not.toContain("expo-iap");
  });

  it("leaves Play Billing out of the Android app, which sells nothing", () => {
    // The Android module would merge com.android.vending.BILLING into the manifest.
    expect(autolinking?.android?.exclude).toContain("expo-iap");
    // A platform exclude list replaces the shared one, so it must repeat it.
    for (const shared of autolinking?.exclude ?? []) expect(autolinking?.android?.exclude).toContain(shared);
    expect(expo?.android?.permissions ?? []).not.toContain("com.android.vending.BILLING");
  });
});
