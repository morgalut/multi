export function isCustomerName(value: unknown): boolean { return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 32; }
export function isTeamName(value: unknown): boolean { return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 32; }
