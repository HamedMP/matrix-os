import "dialkit/styles.css";

import { DialRoot, useDialKit } from "dialkit";
import { useEffect } from "react";

import { selectedWorldName, selectWorld } from "./world";

type Bezier = [number, number, number, number];

const rootStyle = getComputedStyle(document.documentElement);
const read = (name: string) => rootStyle.getPropertyValue(name).trim();
const px = (name: string) => Number.parseFloat(read(name));
const seconds = (name: string) => Number.parseFloat(read(name)) / 1000;
const bezier = (name: string): Bezier => {
  const parts = read(name)
    .replace(/^cubic-bezier\(|\)$/g, "")
    .split(",")
    .map(Number);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 1, parts[3] ?? 1];
};
const easing = (motion: string) => ({
  type: "easing" as const,
  duration: seconds(`--duration-${motion}`),
  ease: bezier(`--ease-${motion}`),
});

const config = {
  world: {
    type: "select",
    options: [
      { value: "demo", label: "Demo data" },
      { value: "fresh", label: "Fresh install" },
    ],
    default: selectedWorldName(),
  },
  motion: { press: easing("press"), menuIn: easing("menu-in"), menuOut: easing("menu-out"), move: easing("move") },
  shape: {
    radiusSm: [px("--radius-sm"), 0, 16, 1],
    radiusMd: [px("--radius-md"), 0, 20, 1],
    radiusLg: [px("--radius-lg"), 0, 24, 1],
  },
  density: {
    row: [px("--spacing-row"), 22, 40, 1],
    control: [px("--spacing-control"), 20, 40, 1],
    tab: [px("--spacing-tab"), 20, 40, 1],
  },
} as const satisfies Parameters<typeof useDialKit>[1];

const motionNames = { press: "press", menuIn: "menu-in", menuOut: "menu-out", move: "move" } as const;

export default function TokenTuner() {
  const values = useDialKit("Matrix tokens", config);

  useEffect(() => selectWorld(values.world), [values.world]);

  useEffect(() => {
    const style = document.documentElement.style;
    for (const [key, name] of Object.entries(motionNames)) {
      const transition = values.motion[key as keyof typeof motionNames];
      if (transition.type !== "easing") continue;
      style.setProperty(`--duration-${name}`, `${Math.round(transition.duration * 1000)}ms`);
      style.setProperty(`--ease-${name}`, `cubic-bezier(${transition.ease.join(", ")})`);
    }
    style.setProperty("--radius-sm", `${values.shape.radiusSm}px`);
    style.setProperty("--radius-md", `${values.shape.radiusMd}px`);
    style.setProperty("--radius-lg", `${values.shape.radiusLg}px`);
    style.setProperty("--spacing-row", `${values.density.row}px`);
    style.setProperty("--spacing-control", `${values.density.control}px`);
    style.setProperty("--spacing-tab", `${values.density.tab}px`);
  }, [values]);

  return <DialRoot />;
}
