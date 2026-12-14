import { Button } from "@/components/ui/Button";
import { GlobeIcon, PauseIcon } from "@/components/ui/icons";
import { openWebSignUp } from "@/lib/web-sign-up";

import { AuthStatusScreen } from "./AuthStatusScreen";

/** 4.7: an account Clerk needs more from than the app can ask for. */
export function FinishOnWebView({ provider, onBack }: { provider?: string; onBack: () => void }) {
  return (
    <AuthStatusScreen
      testID="sign-in-finish-on-web"
      icon={GlobeIcon}
      title="Finish creating your account"
      body={`Your ${provider ? `${provider} ` : ""}account needs one more step. Finish on the web, then come back and sign in.`}
      actions={
        <>
          <Button label="Finish on the web" size="large" fullWidth onPress={openWebSignUp} />
          <Button label="Back to sign in" variant="outline" size="large" fullWidth onPress={onBack} />
        </>
      }
    />
  );
}

/** 4.8: the account system is not taking new accounts. */
export function SignUpsPausedView({ onBack }: { onBack: () => void }) {
  return (
    <AuthStatusScreen
      testID="sign-in-sign-ups-paused"
      icon={PauseIcon}
      title="New accounts are paused"
      body="We can’t create new accounts from the app right now. Try again later."
      actions={<Button label="Back to sign in" size="large" fullWidth onPress={onBack} />}
    />
  );
}
