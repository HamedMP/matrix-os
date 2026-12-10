/** The composer option that is the model's effort ("reasoning effort"), if the route has one. */
export function findEffortOption<T extends { id: string; kind: string; label?: string; placement?: string }>(options: readonly T[]): T | undefined {
  return options.find((option) => option.kind === "enum" && option.placement === "composer" && /effort/i.test(`${option.id} ${option.label ?? ""}`));
}
