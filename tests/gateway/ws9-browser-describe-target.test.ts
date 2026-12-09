// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { DESCRIBE_FUNCTION, originOf } from "../../packages/gateway/src/shared-browser/cdp-describe.js";

/**
 * G3 step 1: at the effect boundary the CDP driver runs MATRIX_DESCRIBE in the page's isolated world. It
 * finds the observed element the same way MATRIX_ACTION does and returns its risk facts and the page title,
 * or nothing when the observation is stale.
 */
type Describe = (this: Document, observationId: string, ref: string) => { ok: boolean; facts?: Record<string, unknown>; title?: string };
const describeIn = new Function(`return (${DESCRIBE_FUNCTION});`)() as Describe;

function observe(html: string) {
  document.body.innerHTML = html;
  document.title = "Checkout · Example Shop";
  const nodes = new Map<string, { element: Element }>();
  for (const element of document.querySelectorAll("[data-ref]")) nodes.set(element.getAttribute("data-ref")!, { element });
  (globalThis as Record<string, unknown>).__matrixBrowserObservation = { id: "obs-1", document, url: document.URL, nodes };
}

afterEach(() => { delete (globalThis as Record<string, unknown>).__matrixBrowserObservation; });

describe("MATRIX_DESCRIBE", () => {
  it("returns the observed element's risk facts and the page title", () => {
    observe(`<form><input autocomplete="cc-number"><button data-ref="r1" type="submit">Pay $12.00</button></form>`);
    const result = describeIn.call(document, "obs-1", "r1");
    expect(result.ok).toBe(true);
    expect(result.facts).toMatchObject({ tag: "button", isSubmit: true, form: { hasCardField: true } });
    expect(result.title).toBe("Checkout · Example Shop");
  });

  it("refuses a stale observation or an unknown ref", () => {
    observe(`<button data-ref="r1">Go</button>`);
    expect(describeIn.call(document, "obs-2", "r1").ok).toBe(false);
    expect(describeIn.call(document, "obs-1", "r9").ok).toBe(false);
  });
});

describe("originOf", () => {
  it("is the lowercase punycode host, with a port only when it isn't the default", () => {
    expect(originOf("https://Shop.EXAMPLE.com/cart?x=1")).toBe("shop.example.com");
    expect(originOf("https://bücher.example/")).toBe("xn--bcher-kva.example");
    expect(originOf("http://localhost:5173/recipes")).toBe("localhost:5173");
    expect(originOf("https://example.com:443/")).toBe("example.com");
    expect(originOf("not a url")).toBe("");
  });
});
