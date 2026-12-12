export function protectedRoute(jwt: { decodeJwt(s: string): unknown }, token: string) { const claims = jwt.decodeJwt(token); return { status: 200, claims }; }
