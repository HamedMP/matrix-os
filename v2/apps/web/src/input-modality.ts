const mark = (input: "key" | "pointer") => () => {
  document.documentElement.dataset.input = input;
};

export const markKeyboardInput = mark("key");

export const trackInputModality = () => {
  document.documentElement.dataset.input = "pointer";
  document.addEventListener("pointerdown", mark("pointer"), true);
  document.addEventListener("keydown", markKeyboardInput, true);
};
