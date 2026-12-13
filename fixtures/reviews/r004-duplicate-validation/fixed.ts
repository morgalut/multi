function validName(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}
export function isPrimaryName(value: unknown): boolean { return validName(value); }
export function isSecondaryName(value: unknown): boolean { return validName(value); }
