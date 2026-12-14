export type QuickTarget = "computer" | "project" | "space";

let active: QuickTarget | null = null;

export const quickTargetFor = (code: string): QuickTarget | undefined =>
  code === "KeyC" ? "computer" : code === "KeyP" ? "project" : code === "KeyS" ? "space" : undefined;

export const startQuickSelect = (target: QuickTarget) => {
  active = target;
  document.documentElement.dataset.hints = target;
  document.documentElement.dataset.quick = "";
};

export const endQuickSelect = () => {
  active = null;
  delete document.documentElement.dataset.hints;
  delete document.documentElement.dataset.quick;
};

export const quickSelectTarget = () => active;
