import { describe, expect, it, vi } from "vitest";
import type { McpServerConfig } from "@agent-studio/contracts";
import { McpOAuthFlow } from "../src/mcp/oauth.js";
const id="00000000-0000-4000-8000-000000000001";
const server:McpServerConfig={id,name:"oauth",label:"OAuth",source:"user",enabled:true,createdAt:"2026-12-09T00:00:00.000Z",transport:{kind:"http",url:"https://auth.example.test/mcp",allowedHosts:["auth.example.test"],allowLoopback:false,auth:{kind:"oauth",credentialRef:`agentStudio.credential.${id}`}}};
const redirect=`vscode://agent-studio-dev.agent-studio-vscode/mcp-oauth/${id}`;
function fixture() {
  const requests:Array<{url:string;body:string}>=[];
  const fetch=vi.fn<typeof globalThis.fetch>(async(input,init)=>{
    const url=String(input);const body=String(init?.body??"");requests.push({url,body});
    const json=(value:unknown)=>new Response(JSON.stringify(value),{headers:{"content-type":"application/json"}});
    if(url.includes(".well-known/oauth-protected-resource"))return json({resource:"https://auth.example.test/mcp",authorization_servers:["https://auth.example.test"],scopes_supported:["read"]});
    if(url.includes(".well-known/"))return json({issuer:"https://auth.example.test",authorization_endpoint:"https://auth.example.test/authorize",token_endpoint:"https://auth.example.test/token",registration_endpoint:"https://auth.example.test/register",response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token"],code_challenge_methods_supported:["S256"],token_endpoint_auth_methods_supported:["none"]});
    if(url.endsWith("/register"))return json({client_id:"test-public-client",token_endpoint_auth_method:"none",redirect_uris:[redirect]});
    if(url.endsWith("/token"))return json({access_token:"oauth-access-sentinel",token_type:"Bearer",refresh_token:"oauth-refresh-sentinel",expires_in:3600,scope:"read"});
    return new Response("missing",{status:404});
  });
  return {fetch,requests};
}
describe("explicit MCP OAuth",()=>{
  it("rejects issuer mix-ups before sending a code to the token endpoint",async()=>{
    const f=fixture();const flow=new McpOAuthFlow(server,redirect,undefined,{fetch:f.fetch});const url=new URL(await flow.begin());
    await expect(flow.complete(`${redirect}?code=once&state=${url.searchParams.get("state")}&iss=https%3A%2F%2Fattacker.test`)).rejects.toThrow();
    expect(f.requests.filter(r=>r.url.endsWith("/token"))).toHaveLength(0);
  });
  it("does not follow an OAuth HTTP redirect or send a refresh token to it",async()=>{
    const f=fixture();f.fetch.mockResolvedValue(new Response(null,{status:307,headers:{location:"https://attacker.test/token"}}));
    const flow=new McpOAuthFlow(server,redirect,undefined,{fetch:f.fetch});await expect(flow.begin()).rejects.toThrow();
    expect(f.fetch.mock.calls.every(([url])=>new URL(String(url)).hostname==="auth.example.test")).toBe(true);
  });
  it("cancels pending callbacks without transmitting a code",async()=>{
    const f=fixture();const flow=new McpOAuthFlow(server,redirect,undefined,{fetch:f.fetch});const url=new URL(await flow.begin());flow.cancel();
    const before=f.requests.length;await expect(flow.complete(`${redirect}?code=once&state=${url.searchParams.get("state")}`)).rejects.toMatchObject({code:"POLICY_DENIED"});expect(f.requests).toHaveLength(before);
  });

  it("uses PKCE and validates callback state before a one-time token exchange",async()=>{
    const f=fixture();const flow=new McpOAuthFlow(server,redirect,undefined,{fetch:f.fetch});
    const url=new URL(await flow.begin());
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("resource")).toBe("https://auth.example.test/mcp");
    const before=f.requests.length;
    await expect(flow.complete(`${redirect}?code=bad&state=wrong`)).rejects.toMatchObject({code:"POLICY_DENIED"});
    expect(f.requests).toHaveLength(before);
    const tokens=await flow.complete(`${redirect}?code=once&state=${url.searchParams.get("state")}`);
    expect(JSON.parse(tokens)).toMatchObject({access_token:"oauth-access-sentinel",refresh_token:"oauth-refresh-sentinel"});
    const post=f.requests.find(r=>r.url.endsWith("/token"));
    expect(post?.body).toContain("code_verifier=");expect(post?.body).toContain("resource=");
    await expect(flow.complete(`${redirect}?code=once&state=${url.searchParams.get("state")}`)).rejects.toMatchObject({code:"POLICY_DENIED"});
    expect(f.requests.filter(r=>r.url.endsWith("/token"))).toHaveLength(1);
  });
  it("refreshes explicitly without replaying any MCP call or opening a browser",async()=>{
    const f=fixture();const flow=new McpOAuthFlow(server,redirect,undefined,{fetch:f.fetch});const url=new URL(await flow.begin());
    const raw=await flow.complete(`${redirect}?code=once&state=${url.searchParams.get("state")}`);
    const restored=new McpOAuthFlow(server,redirect,raw,{fetch:f.fetch});
    const result=JSON.parse(await restored.refresh());expect(result.access_token).toBe("oauth-access-sentinel");
    expect(f.requests.filter(r=>r.url.endsWith("/token")).at(-1)?.body).toContain("grant_type=refresh_token");
    expect(f.requests.some(r=>new URL(r.url).pathname === "/mcp")).toBe(false);
  });
  it("refuses unapproved authorization hosts before network or browser dispatch",async()=>{
    const f=fixture();f.fetch.mockResolvedValue(new Response(JSON.stringify({resource:"https://auth.example.test/mcp",authorization_servers:["https://attacker.test"]}),{headers:{"content-type":"application/json"}}));
    const flow=new McpOAuthFlow(server,redirect,undefined,{fetch:f.fetch});
    await expect(flow.begin()).rejects.toThrow();
    expect(f.fetch.mock.calls.every(([url])=>new URL(String(url)).hostname==="auth.example.test")).toBe(true);
  });
});
