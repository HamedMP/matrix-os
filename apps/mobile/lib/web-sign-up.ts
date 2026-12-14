import { Linking } from "react-native";

/** The web sign-up, for an account the app cannot finish creating. */
export const WEB_SIGN_UP_URL = "https://app.matrix-os.com/sign-up";

/** Opens the web sign-up in the system browser. */
export function openWebSignUp(): void {
  Linking.openURL(WEB_SIGN_UP_URL).catch((err: unknown) => {
    console.warn("[mobile] failed to open the web sign-up", err instanceof Error ? err.name : "unknown");
  });
}
