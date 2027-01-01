import test from 'node:test';
import assert from 'node:assert/strict';
import { SenseNovaU16LiteArtworkProvider, SenseNovaU16LiteArtworkProviderError } from '../server/engines/cartoon2d/artwork/senseNovaU16LiteArtworkProvider.ts';

function png(): Buffer {
  const b=Buffer.alloc(33); Buffer.from([137,80,78,71,13,10,26,10]).copy(b,0);
  b.write('IHDR',12,'ascii'); b.writeUInt32BE(512,16); b.writeUInt32BE(512,20); return b;
}
const request={requestId:'u16-lite-test',kind:'environment_background' as const,prompt:'Detailed cinematic 2D cartoon rural Bangladesh village background',width:512,height:512};

test('U1.6 Lite is disabled without explicit opt-in and zero-cost confirmation',async()=>{
 const p=new SenseNovaU16LiteArtworkProvider({apiKey:'test'});
 await assert.rejects(p.generate(request),(e:unknown)=>e instanceof SenseNovaU16LiteArtworkProviderError&&e.code==='not_configured');
});
test('U1.6 Lite advertises no reference conditioning and no transparent-background guarantee',()=>{
 const p=new SenseNovaU16LiteArtworkProvider({apiKey:'test',enabled:true,zeroCostConfirmed:true});
 assert.deepEqual(p.getCapabilities(),{referenceImageConditioning:false,transparentBackground:false});
 assert.equal(p.getConfiguration().transparentBackground,false);
});
test('U1.6 Lite blocks alpha-required requests before making a network call',async()=>{
 const original=globalThis.fetch; let calls=0;
 globalThis.fetch=(async()=>{calls++;return new Response('{}',{status:200});}) as typeof fetch;
 try {
  const p=new SenseNovaU16LiteArtworkProvider({apiKey:'test',enabled:true,zeroCostConfirmed:true});
  await assert.rejects(p.generate({...request,requiresTransparentBackground:true}),(e:unknown)=>e instanceof SenseNovaU16LiteArtworkProviderError&&e.code==='invalid_request');
  assert.equal(calls,0);
 } finally {globalThis.fetch=original;}
});
test('U1.6 Lite uses international endpoint and exactly one image for opaque artwork',async()=>{
 const original=globalThis.fetch; let url=''; let body:any;
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{url=String(input);body=JSON.parse(String(init?.body));return new Response(JSON.stringify({data:[{b64_json:png().toString('base64')}]}),{status:200});}) as typeof fetch;
 try {
  const p=new SenseNovaU16LiteArtworkProvider({apiKey:'test',enabled:true,zeroCostConfirmed:true});
  const result=await p.generate(request);
  assert.equal(url,'https://token.sensenova.ai/v1/images/generations'); assert.equal(body.model,'sensenova-u1.6-lite'); assert.equal(body.n,1);
  assert.equal(result.modelId,'sensenova-u1.6-lite'); assert.equal(result.width,512); assert.equal(result.height,512);
 } finally {globalThis.fetch=original;}
});
test('U1.6 Lite stops on quota without retry or paid fallback',async()=>{
 const original=globalThis.fetch; let calls=0;
 globalThis.fetch=(async()=>{calls++;return new Response(JSON.stringify({error:{message:'quota exceeded'}}),{status:429});}) as typeof fetch;
 try {
  const p=new SenseNovaU16LiteArtworkProvider({apiKey:'test',enabled:true,zeroCostConfirmed:true});
  await assert.rejects(p.generate(request),(e:unknown)=>e instanceof SenseNovaU16LiteArtworkProviderError&&e.code==='quota_exhausted');
  assert.equal(calls,1);
 } finally {globalThis.fetch=original;}
});
test('U1.6 Lite blocks unverified reference-image conditioning',async()=>{
 const p=new SenseNovaU16LiteArtworkProvider({apiKey:'test',enabled:true,zeroCostConfirmed:true});
 await assert.rejects(p.generate({...request,referenceImageUrl:'https://example.test/ref.png'}),(e:unknown)=>e instanceof SenseNovaU16LiteArtworkProviderError&&e.code==='invalid_request');
});
