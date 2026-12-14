import { useState } from "react";

import { AuthField } from "@/components/auth/AuthField";
import { AuthLegalNotice } from "@/components/auth/AuthLegalNotice";
import { AuthTextLink } from "@/components/auth/AuthTextLink";
import { CodeInput } from "@/components/ui/CodeInput";
import { IconTile } from "@/components/ui/IconTile";
import { AlertIcon, ComputerIcon } from "@/components/ui/icons";

import { PreviewCaption, PreviewRow, PreviewSection } from "./PreviewSection";

export function AccountFieldsSection() {
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("alex");

  return (
    <PreviewSection title="Account fields">
      <AuthField label="Email" value={email} onChangeText={setEmail} placeholder="you@example.com" />
      <AuthField
        label="Username"
        hint="4–31 characters: lowercase letters, numbers and hyphens. Starts with a letter."
        value={username}
        onChangeText={setUsername}
      />
      <AuthField
        label="Email"
        error="This email already has an account."
        errorAction={{ label: "Sign in instead", onPress: () => undefined }}
        value="alex@example.com"
        onChangeText={() => undefined}
      />
      <PreviewCaption>Tap a field to see it focused</PreviewCaption>
    </PreviewSection>
  );
}

export function CodeInputSection() {
  const [code, setCode] = useState("48");

  return (
    <PreviewSection title="Code input">
      <CodeInput value={code} onChangeText={setCode} />
      <CodeInput value="123450" onChangeText={() => undefined} invalid />
      <PreviewCaption>Tap the first one to type a code</PreviewCaption>
    </PreviewSection>
  );
}

export function StatusBadgesSection() {
  return (
    <PreviewSection title="Status badges">
      <PreviewRow>
        <IconTile icon={ComputerIcon} size={56} />
        <IconTile icon={AlertIcon} size={56} tone="danger" />
      </PreviewRow>
    </PreviewSection>
  );
}

export function AuthLinksSection() {
  return (
    <PreviewSection title="Account links">
      <AuthTextLink lead="New here?" link="Create account" onPress={() => undefined} />
      <AuthTextLink size="small" lead="Self-hosted?" link="Connect your server" onPress={() => undefined} />
      <AuthLegalNotice lead="By continuing, you agree to the" terms="Terms" />
    </PreviewSection>
  );
}
