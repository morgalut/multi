import {describe,it,expect} from 'vitest';
import {AutonomyRuntimeMethods} from '@agent-studio/contracts';
import {RpcClient,MUTATING_METHODS} from '../../src/rpc-client.js';
import {FakeTransport} from './helpers.js';
describe('automation protocol v16 boundaries',()=>{
 it('fails locally before sending any new method to a legacy worker',async()=>{
  const transport=new FakeTransport(),rpc=new RpcClient(transport,{protocolVersion:15});
  for(const method of Object.keys(AutonomyRuntimeMethods) as (keyof typeof AutonomyRuntimeMethods)[]){await expect(rpc.request(method,{} as never)).rejects.toMatchObject({code:'VERSION_MISMATCH'});expect(MUTATING_METHODS.has(method)).toBe(true);}
  expect(transport.sent).toHaveLength(0);
 });
});
