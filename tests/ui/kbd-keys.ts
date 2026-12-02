/** The keys drawn inside an element, in order: icon keys by name, text keys by label. */
export function drawnKeys(element: Element): string[] {
  return [...element.querySelectorAll("kbd")].filter((key) => !key.querySelector("kbd"))
    .map((key) => key.querySelector("svg")?.getAttribute("data-key") ?? key.textContent ?? "");
}
