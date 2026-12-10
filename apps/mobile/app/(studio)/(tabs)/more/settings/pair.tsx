import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAuth } from "@clerk/clerk-expo";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import * as LocalAuthentication from "expo-local-authentication";
import {
  enrollmentDecisionBody,
  formatPairingCode,
  MATRIX_NETWORK_CONSENT,
  needsNetworkConsent,
  networkConsentRequired,
  normalizePairingCode,
  OWN_TAILSCALE_HINT,
  pairingQrCode,
  pairingSummary,
  type EnrollmentLookup,
} from "@matrix-os/contracts/mobile";

import { StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button, PressableScale, TextField } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import { PairingCodeNotFoundError, PairingNetworkModeMismatchError, decideEnrollment, lookupEnrollment } from "@/lib/pairing-client";

type Step =
  | { kind: "code" }
  | { kind: "review"; code: string; lookup: EnrollmentLookup }
  | { kind: "done"; hostname: string; approved: boolean };

/**
 * M19 Pair a computer (`3383:236649`): scan the QR from `matrix join --qr` or enter the
 * code (M19.1), check the computer and Approve with Face ID or the passcode, or Deny (M19.2).
 */
export default function PairComputerScreen() {
  const { getToken } = useAuth();
  const [permission, requestPermission] = useCameraPermissions();
  const [step, setStep] = useState<Step>({ kind: "code" });
  const [typed, setTyped] = useState("");
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Unchecked on every review: a managed-network key needs the owner's explicit consent (WS-15).
  const [consented, setConsented] = useState(false);
  const code = normalizePairingCode(typed);

  const lookUp = async (userCode: string) => {
    setBusy(true);
    setError(null);
    try {
      const lookup = await lookupEnrollment(userCode, getToken);
      setConsented(false);
      setStep({ kind: "review", code: userCode, lookup });
    } catch (failure: unknown) {
      console.warn("[mobile] pairing lookup failed", failure instanceof Error ? failure.name : typeof failure);
      setError(failure instanceof PairingCodeNotFoundError
        ? "Couldn't find that code. Check it on the computer and try again."
        : "Couldn't check that code right now. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const scanned = (data: string) => {
    if (busy) return;
    const fromQr = pairingQrCode(data);
    if (!fromQr) {
      setError("This QR code isn't a Matrix pairing code.");
      return;
    }
    setScanning(false);
    void lookUp(fromQr);
  };

  const decide = async (current: Extract<Step, { kind: "review" }>, decision: "approve" | "deny") => {
    setError(null);
    if (decision === "approve") {
      // swarm-stub: WS-15 mobile_action proof on the approve route (spec 2798 §5.2, wire format not specified yet).
      // Until then the phone proves presence locally before the owner's request is sent.
      const presence = await LocalAuthentication.authenticateAsync({
        promptMessage: `Approve ${current.lookup.hostname}`,
        cancelLabel: "Cancel",
        disableDeviceFallback: false,
      });
      if (!presence.success) {
        setError("Approving needs Face ID or your passcode.");
        return;
      }
    }
    setBusy(true);
    try {
      await decideEnrollment(decision, enrollmentDecisionBody(current.code, decision, current.lookup, consented), getToken);
      setStep({ kind: "done", hostname: current.lookup.hostname, approved: decision === "approve" });
    } catch (failure: unknown) {
      console.warn("[mobile] pairing decision failed", failure instanceof Error ? failure.name : typeof failure);
      if (failure instanceof PairingNetworkModeMismatchError) setError("This request changed on the computer. Check the code again.");
      else setError(decision === "approve" ? "Couldn't approve. Try again." : "Couldn't deny. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <StudioSettingsScreen backLabel="Computers" title={step.kind === "review" ? "Approve computer" : "Add a computer"}>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}

      {step.kind === "code" ? (
        <View style={styles.section}>
          {scanning && permission?.granted ? (
            <View style={styles.camera}>
              <CameraView style={styles.fill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={({ data }: BarcodeScanningResult) => scanned(data)} />
            </View>
          ) : (
            <Button
              label="Scan QR from matrix join --qr"
              variant="secondary"
              fullWidth
              onPress={() => {
                setError(null);
                if (permission?.granted) setScanning(true);
                else void requestPermission().then((next) => setScanning(next.granted));
              }}
            />
          )}
          <Text style={styles.label}>Or enter code</Text>
          <TextField
            accessibilityLabel="Pairing code"
            placeholder="K7M4-P9Q2"
            value={typed}
            maxLength={9}
            onChangeText={(value) => setTyped(formatPairingCode(value.replace(/[^a-z0-9]/gi, "").toUpperCase().slice(0, 8)))}
            returnKeyType="go"
            onSubmitEditing={() => { if (code) void lookUp(code); }}
          />
          <Button label="Continue" fullWidth disabled={!code || busy} loading={busy} onPress={() => { if (code) void lookUp(code); }} />
          <Text style={styles.hint}>No code yet? Run matrix join on the computer to get one.</Text>
        </View>
      ) : null}

      {step.kind === "review" ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.title}>{`Pair ${step.lookup.hostname}?`}</Text>
          <Text style={styles.verified}>{`${formatPairingCode(step.code)} · verified`}</Text>
          <View style={styles.card}>
            {pairingSummary(step.lookup).map((row) => (
              <View key={row.label} style={styles.row}>
                <Text style={styles.rowLabel}>{row.label}</Text>
                <Text style={styles.rowValue}>{row.value}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.hint}>{step.lookup.nonRoot ? "No root. Revoke anytime." : "Runs as root. Revoke anytime."}</Text>
          {needsNetworkConsent(step.lookup) ? (
            <PressableScale
              accessibilityRole="checkbox"
              accessibilityLabel={MATRIX_NETWORK_CONSENT}
              accessibilityState={{ checked: consented }}
              onPress={() => setConsented((current) => !current)}
              style={styles.consent}
            >
              <View style={[styles.box, consented && styles.boxChecked]}>{consented ? <Text style={styles.tick}>✓</Text> : null}</View>
              <View style={styles.consentBody}>
                <Text style={styles.consentText}>{MATRIX_NETWORK_CONSENT}</Text>
                {networkConsentRequired(step.lookup) ? null : <Text style={styles.consentHint}>{OWN_TAILSCALE_HINT}</Text>}
              </View>
            </PressableScale>
          ) : null}
          <Button label="Approve" fullWidth disabled={busy || (networkConsentRequired(step.lookup) && !consented)} onPress={() => void decide(step, "approve")} />
          <Button label="Deny" variant="outline" fullWidth disabled={busy} onPress={() => void decide(step, "deny")} />
        </View>
      ) : null}

      {step.kind === "done" ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={styles.title}>{step.approved ? `${step.hostname} is approved` : `${step.hostname} was not paired`}</Text>
          <Text style={styles.hint}>
            {step.approved ? "It finishes setting up on its own and shows in Studio when it is ready." : "Nothing was added. You can pair it later with a new code."}
          </Text>
        </View>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.v2.space[12] },
  consent: { flexDirection: "row", alignItems: "flex-start", gap: theme.v2.space[12], minHeight: 44, padding: theme.v2.space[12], borderRadius: theme.v2.radius.control, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
  box: { width: 22, height: 22, borderRadius: theme.v2.radius.tag, borderWidth: 1.5, borderColor: theme.v2.colors.textSubtle, alignItems: "center", justifyContent: "center" },
  boxChecked: { backgroundColor: theme.v2.colors.action, borderColor: theme.v2.colors.action },
  tick: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.background },
  consentBody: { flex: 1, gap: theme.v2.space[4] },
  consentText: { ...theme.v2.text.footnote, color: theme.v2.colors.textDefault },
  consentHint: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  fill: { flex: 1 },
  camera: { height: 240, borderRadius: theme.v2.radius.card, overflow: "hidden", backgroundColor: theme.v2.colors.textDefault },
  label: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  hint: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger, paddingBottom: theme.v2.space[8] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  verified: { ...theme.v2.text.footnote, color: theme.v2.colors.success },
  card: { borderRadius: theme.v2.radius.card, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle, paddingHorizontal: mTokens.margin },
  row: { paddingVertical: theme.v2.space[8], gap: 2 },
  rowLabel: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  rowValue: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
}));
