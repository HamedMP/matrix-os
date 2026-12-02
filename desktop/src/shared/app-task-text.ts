/** The exact text an app task sends to the kernel. `kernel.submit` admits this same text first. */
export function appTaskText(app: string, context: string): string {
  return `[App: ${app}] ${context}`;
}
