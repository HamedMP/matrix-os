import { appsOn, type AppRequest, type AppResult, type AppRuntime, type AppsPort } from "@mos/client";
import { Button } from "@mos/ui/components/button";
import { StateMessage } from "@mos/ui/components/state-message";
import { AppWindow, CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import { useWorld } from "../world";
import { appErrorCopy } from "./app-presentation";
import { appById } from "./registry";

export const InstalledAppPlace = ({ apps, appId, computerId }: AppRequest & { readonly apps: AppsPort }) => {
  const world = useWorld();
  const [attempt, setAttempt] = useState(0);
  const app = appsOn(world.appInstallations, computerId).find((candidate) => candidate.id === appId);
  return app ? (
    <AppRuntimeView
      key={`${computerId}:${appId}:${attempt}`}
      onRetry={() => setAttempt((next) => next + 1)}
      apps={apps}
      appId={appId}
      computerId={computerId}
      name={app.name}
    />
  ) : (
    <StateMessage
      icon={<AppWindow />}
      title="App is no longer installed"
      body="Open My apps to see the apps on this computer."
    />
  );
};

const AppRuntimeView = ({
  apps,
  appId,
  computerId,
  name,
  onRetry,
}: AppRequest & { readonly apps: AppsPort; readonly name: string; readonly onRetry: () => void }) => {
  const [state, setState] = useState<AppResult<AppRuntime>>();
  useEffect(() => {
    let current = true;
    apps
      .resolve({ appId, computerId })
      .then((result) => {
        if (!current) return;
        setState(result);
        if (result.ok && (result.value.kind === "folder" || appById(result.value.id)))
          apps.markOpened({ appId, computerId });
      })
      .catch((error: unknown) => {
        console.error("apps: could not open app", error);
        if (current) setState({ ok: false, error: "failed" });
      });
    return () => {
      current = false;
    };
  }, [apps, appId, computerId]);

  const failure = (message: string) => (
    <StateMessage
      icon={<CircleAlert />}
      title={`Couldn’t open ${name}`}
      body={message}
      tone="failed"
      action={
        <Button title="Try again · ↵" onClick={onRetry}>
          Try again
        </Button>
      }
    />
  );
  if (!state)
    return (
      <div role="status" className="p-6 text-muted-foreground">
        Opening {name}…
      </div>
    );
  if (!state.ok) return failure(appErrorCopy(state.error));
  if (state.value.kind === "folder")
    return (
      <iframe
        title={name}
        src={state.value.url}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="block size-full border-0"
      />
    );
  const Component = appById(state.value.id)?.component;
  if (!Component) return failure(appErrorCopy("unavailable"));
  return (
    <section aria-label={name} className="size-full min-h-0 overflow-auto">
      <Component windowId={`apps-${computerId}-${appId}`} inPlace />
    </section>
  );
};
