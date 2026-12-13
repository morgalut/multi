import type { JwtLibrary } from "./vulnerable.js";
export async function protectedRoute(library: JwtLibrary, token: string, key: Uint8Array, nowSeconds: number): Promise<{ status: number }> {
  try {
    const { payload } = await library.jwtVerify(token, key, { issuer: "fixture-issuer", audience: "fixture-audience", algorithms: ["HS256"], requiredClaims: ["exp"], currentDate: new Date(nowSeconds * 1000), clockTolerance: 0 });
    return { status: typeof payload["sub"] === "string" ? 200 : 401 };
  } catch { return { status: 401 }; }
}
