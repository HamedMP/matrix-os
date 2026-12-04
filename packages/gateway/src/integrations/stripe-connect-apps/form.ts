/** Encode the validated customer fields, including Stripe's bracketed metadata keys. */
export function encodeStripeForm(mapped: Record<string, unknown>): string {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(mapped)) {
    if (key === "metadata") {
      for (const [metaKey, metaValue] of Object.entries(value as Record<string, string>)) form.set(`metadata[${metaKey}]`, metaValue);
    } else {
      form.set(key, String(value));
    }
  }
  return form.toString();
}
