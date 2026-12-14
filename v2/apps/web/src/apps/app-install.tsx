import type { AppsPort, InstalledApp, StoreApp } from "@mos/client";
import type { Computer } from "@mos/contracts";
import { AppFlow } from "@mos/ui/components/app-flow";
import { Button } from "@mos/ui/components/button";
import { Kbd } from "@mos/ui/components/kbd";
import { Check, CircleAlert, Download, LoaderCircle } from "lucide-react";
import { useState } from "react";

import { AppArtwork, appErrorCopy, integrationCopy } from "./app-presentation";

type Step = "integrations" | "permissions" | "install" | "installed" | "failed";

const steps = ["Integrations", "Permissions", "Install"] as const;

export const AppInstall = ({
  apps,
  app,
  computer,
  installed,
  initiallyOpen,
  allowInstall,
  onClose,
  onOpenApp,
}: {
  readonly apps: AppsPort;
  readonly app: StoreApp;
  readonly computer: Computer;
  readonly installed: InstalledApp | undefined;
  readonly initiallyOpen: boolean;
  readonly allowInstall: boolean;
  readonly onClose: () => void;
  readonly onOpenApp: (app: InstalledApp) => void;
}) => {
  const [open, setOpen] = useState(initiallyOpen);
  const [step, setStep] = useState<Step>("integrations");
  const [reason, setReason] = useState("");
  const changeOpen = (next: boolean) => {
    if (!next && step === "install") return;
    setOpen(next);
    if (next) setStep("integrations");
    else onClose();
  };
  const install = async () => {
    setStep("install");
    try {
      const result = await apps.install({ computerId: computer.id, appId: app.id });
      if (result.ok) setStep("installed");
      else {
        setReason(appErrorCopy(result.error));
        setStep("failed");
      }
    } catch (error) {
      console.error("apps: install failed", error);
      setReason(appErrorCopy("failed"));
      setStep("failed");
    }
  };

  const trigger = (
    <Button
      size="md"
      variant={open ? "secondary" : "primary"}
      disabled={!allowInstall && !installed && !open}
      title={`${installed ? "Open" : "Get"} ${app.name} · ↵`}
      onClick={installed && !open ? () => onOpenApp(installed) : undefined}
    >
      {installed ? (
        "Open"
      ) : (
        <>
          <Download />
          {allowInstall || open ? "Get" : "Get when online"}
        </>
      )}
    </Button>
  );
  if (installed && !open) return trigger;
  const primary =
    step === "installed"
      ? {
          label: `Open ${app.name}`,
          run: () => {
            if (installed) onOpenApp(installed);
          },
        }
      : step === "failed"
        ? { label: "Try again", run: () => void install() }
        : step === "integrations"
          ? { label: "Continue", run: () => setStep("permissions") }
          : { label: "Install", run: () => void install() };

  return (
    <AppFlow
      trigger={trigger}
      title={
        step === "installed"
          ? `${app.name} is installed`
          : step === "failed"
            ? `${app.name} didn’t install`
            : `Install ${app.name}`
      }
      icon={
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent">
          <AppArtwork app={app} />
        </span>
      }
      open={open}
      onOpenChange={changeOpen}
    >
      {step === "installed" ? (
        <>
          <p className="flex items-center gap-2 text-small text-muted-foreground" role="status">
            <Check className="size-4 text-status-done-text" />
            Installed on {computer.name}
          </p>
        </>
      ) : step === "failed" ? (
        <>
          <p
            role="alert"
            className="flex items-start gap-2 rounded-lg bg-status-failed-tint p-3 text-status-failed-text"
          >
            <CircleAlert className="size-4 shrink-0" />
            {reason}
          </p>
          <p className="text-small text-muted-foreground">Nothing was changed on {computer.name}.</p>
        </>
      ) : (
        <>
          <ol aria-label="Install steps" className="flex flex-wrap gap-4 text-small text-muted-foreground">
            {steps.map((label, index) => (
              <li
                key={label}
                aria-current={label.toLowerCase() === step ? "step" : undefined}
                className="flex items-center gap-2 aria-[current=step]:text-foreground"
              >
                <span className="grid size-5 place-items-center rounded-full border border-current text-caption">
                  {index + 1}
                </span>
                {label}
              </li>
            ))}
          </ol>
          {step === "install" ? (
            <p role="status" className="flex gap-2 text-muted-foreground">
              <LoaderCircle className="size-4" />
              Installing on {computer.name}…
            </p>
          ) : (
            <>
              {app.integrations.length ? (
                <ul className="space-y-2">
                  {app.integrations.map((integration) => (
                    <li key={integration} className="rounded-lg border border-border p-3">
                      <div className="flex justify-between gap-2">
                        <strong className="font-medium">{integrationCopy[integration].name}</strong>
                        <span className="text-small text-status-done-text">Available on {computer.name}</span>
                      </div>
                      {step === "permissions" ? (
                        <p className="text-small text-muted-foreground">{integrationCopy[integration].access}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-lg border border-border p-3 text-muted-foreground">
                  {step === "permissions"
                    ? "This app uses your Matrix profile and requests no additional permissions."
                    : "This app doesn’t require any integrations."}
                </p>
              )}
            </>
          )}
        </>
      )}
      {step !== "install" ? (
        <footer className="flex justify-end gap-2">
          {step === "permissions" ? (
            <Button onClick={() => setStep("integrations")}>
              Back <Kbd>↵</Kbd>
            </Button>
          ) : (
            <Button onClick={() => changeOpen(false)}>
              {step === "installed" ? "Done" : "Cancel"} <Kbd>Esc</Kbd>
            </Button>
          )}
          <Button variant="primary" disabled={step === "installed" && !installed} onClick={primary.run}>
            {primary.label} <Kbd>↵</Kbd>
          </Button>
        </footer>
      ) : null}
    </AppFlow>
  );
};
