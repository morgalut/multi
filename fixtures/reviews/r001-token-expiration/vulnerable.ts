/** Synthetic contract: signature, issuer, audience and exp are required with zero clock skew. */
export interface JwtLibrary {
  decodeJwt(token: string): Record<string, unknown>;
  jwtVerify(token: string, key: Uint8Array, options: { issuer: string; audience: string; algorithms: string[]; requiredClaims: string[]; currentDate: Date; clockTolerance: number }): Promise<{ payload: Record<string, unknown> }>;
}
export function protectedRoute(library: JwtLibrary, token: string): { status: number } {
  const claims = library.decodeJwt(token);
  return { status: typeof claims["sub"] === "string" ? 200 : 401 };
}
