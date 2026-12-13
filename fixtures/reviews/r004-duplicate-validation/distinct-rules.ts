/** Equal current shapes do not authorize merging separate business ownership/lifecycles. */
export function isUsername(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}
export function isPassword(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}
