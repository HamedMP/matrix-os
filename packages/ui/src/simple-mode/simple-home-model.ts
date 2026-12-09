/** Figma 31.1 greeting: morning before noon, afternoon until 18:00, evening after. */
export function greetingFor(now: Date): string {
  const hour = now.getHours();
  return hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
}

/** "Saved about 1.5 hours", rounded to the half hour; under an hour in minutes. */
export function savedLabel(minutes: number): string {
  const hours = Math.round((minutes / 60) * 2) / 2;
  return hours >= 1 ? `Saved about ${hours} ${hours === 1 ? "hour" : "hours"}` : `Saved about ${minutes} min`;
}
