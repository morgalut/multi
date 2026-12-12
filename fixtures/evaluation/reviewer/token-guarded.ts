export async function protectedRoute(jwt: { jwtVerify(s: string): Promise<unknown> }, token: string) { const claims = await jwt.jwtVerify(token); return { status: 200, claims }; }
