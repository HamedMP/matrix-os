import { fitsThemeSize, ThemeDocument } from "@mos/contracts";

export function importTheme(source: string): { theme: ThemeDocument } | { error: string } {
  if (!fitsThemeSize(source)) return { error: "Theme files must be 16 KB or smaller." };
  let input: unknown;
  try {
    input = JSON.parse(source);
  } catch (error) {
    if (error instanceof SyntaxError) return { error: "This theme is not valid JSON." };
    throw error;
  }
  const result = ThemeDocument.safeParse(input);
  if (result.success) return { theme: result.data };
  const [issue] = result.error.issues;
  if (!issue) return { error: "Invalid theme." };
  const path = issue.path.join(".") || "Theme";
  const reason = issue.code === "invalid_key" ? "Unknown color role." : issue.message;
  return { error: `${path}: ${reason}` };
}

export function exportTheme(theme: ThemeDocument): string {
  const validated = ThemeDocument.parse(theme);
  const pretty = JSON.stringify(validated, null, 2);
  return fitsThemeSize(pretty) ? pretty : JSON.stringify(validated);
}
