import { useState } from "react";
import { Button } from "@matrix-os/ui";
import type { LocalSimulatorSource } from "../../../../shared/local-simulator-ipc";
import { LocalSimulatorPreview, SimulatorPreview } from "./LocalSimulatorPreview";

// Only the design gallery uses this app screen. The product preview reads simctl.
function kitchenScreen() {
  const canvas = document.createElement("canvas");
  canvas.width = 416;
  canvas.height = 856;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Preview canvas unavailable");
  ctx.scale(2, 2);
  const tokens = getComputedStyle(document.documentElement);
  const color = (name: string) => tokens.getPropertyValue("--studio-" + name).trim();
  ctx.fillStyle = color("surface-base");
  ctx.fillRect(0, 0, 208, 428);
  function box(x: number, y: number, width: number, height: number, radius: number, token: string) {
    ctx!.fillStyle = color(token);
    ctx!.beginPath();
    ctx!.roundRect(x, y, width, height, radius);
    ctx!.fill();
  }
  box(69, 14, 70, 8, 4, "border-strong");
  ctx.fillStyle = color("text-primary");
  ctx.textAlign = "center";
  ctx.font = "600 13px Geist, sans-serif";
  ctx.fillText("kiki", 104, 45);
  ctx.font = "500 12px Geist, sans-serif";
  ctx.fillText("Your kitchen, organised.", 104, 72);
  box(14, 86, 180, 90, 10, "surface-hover");
  box(14, 186, 180, 60, 10, "surface-hover");
  return canvas.toDataURL("image/png");
}

const fixture: LocalSimulatorSource = {
  list: async () => ({ status: "ready", devices: [{ id: "00000000-0000-4000-8000-000000000001", name: "iPhone 17", os: "iOS 26" }] }),
  capture: async () => ({ status: "ready", image: kitchenScreen() }),
};

export function LocalSimulatorGallery() {
  const [live, setLive] = useState(false);
  return <section className="st-gallery-board" aria-label="Devices simulator fixture">
    <h2>Devices · simulator panel</h2>
    <Button tone="studio" variant="outline" aria-pressed={live} onClick={() => setLive(!live)}>
      {live ? "Show design fixture" : "Check this computer"}
    </Button>
    <div style={{ width: "min(480px, 100%)", height: 768 }}>
      {live ? <LocalSimulatorPreview active /> : <SimulatorPreview active source={fixture} />}
    </div>
  </section>;
}
