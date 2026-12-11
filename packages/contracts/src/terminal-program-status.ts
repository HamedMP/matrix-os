export const MAX_TERMINAL_ACTIVITY_CHARS = 200;
const OSC_WORD = /^[a-z][a-z0-9._-]{0,31}$/;

/** Encode one OSC 7501 report using herdr-core's field names and base64 text. */
export function encodeProgramStatus(report: { state: string; kind?: string; app?: string; title?: string; msg?: string }): string {
  const fields = [`state=${report.state}`];
  for (const [key, value] of [["state", report.state], ["kind", report.kind], ["app", report.app]] as const) {
    if (value !== undefined && !OSC_WORD.test(value)) throw new Error(`invalid 7501 ${key}`);
  }
  if (report.kind) fields.push(`kind=${report.kind}`);
  if (report.app) fields.push(`app=${report.app}`);
  const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text.slice(0, MAX_TERMINAL_ACTIVITY_CHARS))));
  if (report.title) fields.push(`title=${base64(report.title)}`);
  if (report.msg) fields.push(`msg=${base64(report.msg)}`);
  return `\u001b]7501;${fields.join(":")}\u001b\\`;
}
