const systemReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const reducedMotion = () => {
  const setting = document.documentElement.dataset.motion;
  return setting === "reduce" || (setting !== "full" && systemReducedMotion.matches);
};

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const milliseconds = (value: string) => {
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.endsWith("ms") ? amount : amount * 1000;
};

const keyboardDriven = () => document.documentElement.dataset.input === "key";

const frames = (shown: boolean): Keyframe[] => {
  const hidden = reducedMotion() ? { opacity: 0 } : { opacity: 0, scale: "0.975" };
  const visible = reducedMotion() ? { opacity: 1 } : { opacity: 1, scale: "1" };
  return shown ? [hidden, visible] : [visible, hidden];
};

const run = async (element: HTMLElement, shown: boolean, origin: string) => {
  for (const animation of element.getAnimations()) animation.cancel();
  if (keyboardDriven()) return;
  const name = shown ? "menu-in" : "menu-out";
  element.style.transformOrigin = origin;
  const animation = element.animate(frames(shown), {
    duration: milliseconds(token(`--duration-${name}`)),
    easing: token(`--ease-${name}`) || "ease-out",
    fill: shown ? "none" : "forwards",
  });
  try {
    await animation.finished;
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
  }
};

export const animateWindowIn = (element: HTMLElement, origin = "50% 50%") => run(element, true, origin);

export const animateWindowOut = (element: HTMLElement, origin = "50% 50%") => run(element, false, origin);

export const animateZoom = async (element: HTMLElement, from: DOMRect) => {
  for (const animation of element.getAnimations()) animation.cancel();
  if (keyboardDriven() || reducedMotion()) return;
  const to = element.getBoundingClientRect();
  if (to.width === 0 || to.height === 0) return;
  const start = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  element.style.transformOrigin = "0 0";
  const animation = element.animate([{ transform: start }, { transform: "none" }], {
    duration: milliseconds(token("--duration-move")),
    easing: token("--ease-move") || "ease-in-out",
  });
  try {
    await animation.finished;
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
  }
};
