import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRouter } from "expo-router";

import { AuthField } from "@/components/auth/AuthField";
import { AuthFormScreen } from "@/components/auth/AuthFormScreen";
import { Button } from "@/components/ui/Button";
import {
  getSelectedGatewayConnection,
  isHostedGatewayUrl,
  normalizeGatewayUrl,
  saveSelectedGatewayBasicAuth,
} from "@/lib/storage";

import { useGateway } from "./_layout";

/** 1.7: connects to a Matrix computer on the user's own server with the
 * installer's Basic Auth credentials. The cloud signs in from the welcome screen. */
export default function SignInComputerScreen() {
  const router = useRouter();
  const { setGateway } = useGateway();
  const [address, setAddress] = useState("");
  const [username, setUsername] = useState("matrix");
  const [password, setPassword] = useState("");
  const [addressError, setAddressError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  // A self-hosted address chosen before comes back; the cloud's does not.
  useEffect(() => {
    let cancelled = false;
    getSelectedGatewayConnection()
      .then((gateway) => {
        if (!cancelled && !isHostedGatewayUrl(gateway.url)) setAddress(gateway.url);
      })
      .catch((err: unknown) => {
        console.warn("[mobile] failed to load selected gateway", err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleConnect = useCallback(async () => {
    if (connecting) return;
    let url: string;
    try {
      url = normalizeGatewayUrl(address);
    } catch (err: unknown) {
      setAddressError(err instanceof Error ? err.message : "Enter a valid Matrix OS URL.");
      return;
    }
    if (isHostedGatewayUrl(url)) {
      setAddressError("That’s Matrix OS Cloud. Go back and sign in instead.");
      return;
    }

    setConnecting(true);
    try {
      const gateway = await saveSelectedGatewayBasicAuth(url, username, password);
      setGateway(gateway);
      router.replace("/(drawer)" as never);
    } catch (err: unknown) {
      console.warn("[mobile] self-hosted connection failed:", err instanceof Error ? err.message : String(err));
      setPasswordError("We couldn’t save this connection. Try again.");
    } finally {
      setConnecting(false);
    }
  }, [address, connecting, password, router, setGateway, username]);

  const ready = address.trim().length > 0 && username.trim().length > 0 && password.length > 0;

  return (
    <AuthFormScreen
      testID="sign-in-computer"
      title="Connect to self-hosted Matrix"
      subtitle="For Matrix running on your own server."
      onBack={() => router.back()}
    >
      <View style={styles.fields}>
        <AuthField
          label="Server address"
          value={address}
          onChangeText={(value) => {
            setAddress(value);
            setAddressError(null);
          }}
          error={addressError}
          placeholder="https://matrix.example.com"
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="url"
          textContentType="URL"
          returnKeyType="next"
          editable={!connecting}
        />
        <AuthField
          label="Username"
          value={username}
          onChangeText={setUsername}
          placeholder="matrix"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username"
          textContentType="username"
          returnKeyType="next"
          editable={!connecting}
        />
        <AuthField
          label="Password"
          value={password}
          onChangeText={(value) => {
            setPassword(value);
            setPasswordError(null);
          }}
          error={passwordError}
          hint="Use the installer credentials shown after setup."
          placeholder="Installer password"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="current-password"
          textContentType="password"
          returnKeyType="go"
          editable={!connecting}
          onSubmitEditing={() => {
            if (ready) void handleConnect();
          }}
        />
      </View>
      <Button
        label="Connect"
        size="large"
        fullWidth
        loading={connecting}
        disabled={!ready}
        onPress={() => void handleConnect()}
      />
    </AuthFormScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  fields: {
    gap: theme.v2.space[16],
  },
}));
