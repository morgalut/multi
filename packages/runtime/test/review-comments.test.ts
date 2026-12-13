import { describe,expect,it } from "vitest";
import { anchorComment,remapComment } from "../src/review/comments.js";
const ids={id:"00000000-0000-4000-8000-000000000001",revisionId:"00000000-0000-4000-8000-000000000002",patchId:"00000000-0000-4000-8000-000000000003"};
describe("immutable review comment anchoring",()=>{
 it("remaps a unique context after line movement without resolving the user's comment",()=>{
  const c=anchorComment({...ids,path:"a.ts",side:"new",startLine:1,endLine:1,body:"Please correct this",blocking:true},"before\nselected\nafter\n");
  const mapped=remapComment(c,"00000000-0000-4000-8000-000000000004","00000000-0000-4000-8000-000000000005","inserted\nbefore\nselected\nafter\n");
  expect(mapped).toMatchObject({startLine:2,endLine:2,status:"open",supersedes:c.id,blocking:true});expect(c.startLine).toBe(1);
 });
 it("retains missing or ambiguous feedback as outdated and blocking",()=>{
  const c=anchorComment({...ids,path:"a.ts",side:"new",startLine:0,endLine:0,body:"Fix",blocking:false},"selected");
  expect(remapComment(c,ids.id,ids.revisionId,"selected\nselected")).toMatchObject({status:"outdated",blocking:true});
  expect(remapComment({...c,status:"resolved",resolution:"done"},ids.id,ids.revisionId,"replacement")).toMatchObject({status:"outdated",blocking:true});
 });
 it("rejects invalid/out-of-file anchors instead of silently adjusting them",()=>{
  expect(()=>anchorComment({...ids,path:"a.ts",side:"old",startLine:10,endLine:12,body:"Fix",blocking:true},"one\n")).toThrow();
 });
});
