/** Both names belong to the same presentation input contract. */
export function isPrimaryName(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}
export function isSecondaryName(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}
