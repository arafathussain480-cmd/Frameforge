/** SenseNova U1.6 Lite international hosted raster adapter. */
import { createHash } from 'node:crypto';
import type { HostedRasterArtworkProvider, HostedRasterArtworkRequest, HostedRasterArtworkResult } from './hostedRasterArtworkProvider.ts';

const MODEL_ID = 'sensenova-u1.6-lite';
const DEFAULT_BASE_URL = 'https://token.sensenova.ai/v1';

export class SenseNovaU16LiteArtworkProviderError extends Error {
  constructor(message: string, public readonly code: 'not_configured' | 'invalid_request' | 'quota_exhausted' | 'billing_blocked' | 'provider_unavailable' | 'provider_rejected' | 'invalid_response') {
    super(message); this.name = 'SenseNovaU16LiteArtworkProviderError';
  }
}
export interface SenseNovaU16LiteArtworkProviderOptions {
  apiKey?: string; baseUrl?: string; enabled?: boolean; zeroCostConfirmed?: boolean; timeoutMs?: number;
}
function imageInfo(data: Buffer): { contentType: 'image/png' | 'image/jpeg' | 'image/webp'; width: number; height: number } | null {
  if (data.length >= 33 && data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && data.toString('ascii',12,16)==='IHDR')
    return {contentType:'image/png',width:data.readUInt32BE(16),height:data.readUInt32BE(20)};
  if (data.length > 4 && data[0]===255 && data[1]===216) {
    let i=2; while(i+9<data.length){ if(data[i]!==255){i++;continue;} const m=data[i+1],len=data.readUInt16BE(i+2);
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(m)) return {contentType:'image/jpeg',height:data.readUInt16BE(i+5),width:data.readUInt16BE(i+7)};
      if(len<2) break; i+=2+len;
    }
  }
  if(data.length>=30 && data.toString('ascii',0,4)==='RIFF' && data.toString('ascii',8,12)==='WEBP' && data.toString('ascii',12,16)==='VP8X')
    return {contentType:'image/webp',width:1+data.readUIntLE(24,3),height:1+data.readUIntLE(27,3)};
  return null;
}
export class SenseNovaU16LiteArtworkProvider implements HostedRasterArtworkProvider<HostedRasterArtworkRequest,HostedRasterArtworkResult> {
  private readonly apiKey?: string; private readonly baseUrl: string; private readonly enabled: boolean;
  private readonly zeroCostConfirmed: boolean; private readonly timeoutMs: number;
  constructor(options: SenseNovaU16LiteArtworkProviderOptions = {}) {
    this.apiKey=options.apiKey?.trim()||process.env.SENSENOVA_U1_FAST_API_KEY?.trim()||process.env.SENSENOVA_API_KEY?.trim();
    this.baseUrl=(options.baseUrl??process.env.SENSENOVA_U16_LITE_BASE_URL??DEFAULT_BASE_URL).replace(/\/$/,'');
    this.enabled=options.enabled??process.env.SENSENOVA_U16_LITE_ENABLE==='true';
    this.zeroCostConfirmed=options.zeroCostConfirmed??process.env.SENSENOVA_U16_LITE_ZERO_COST_CONFIRMED==='true';
    this.timeoutMs=Math.max(10000,Math.min(180000,options.timeoutMs??90000));
  }
  getCapabilities(){return {referenceImageConditioning:false as const,transparentBackground:false as const};}
  getConfiguration(){return {configured:Boolean(this.apiKey&&this.enabled&&this.zeroCostConfirmed),credentialsPresent:Boolean(this.apiKey),enabled:this.enabled,zeroCostConfirmed:this.zeroCostConfirmed,providerId:'sensenova-u1.6-lite' as const,modelId:MODEL_ID,referenceImageConditioning:false as const,transparentBackground:false as const,paidFallbackEnabled:false as const,quotaPolicy:'explicit-zero-cost-opt-in; stop-on-quota; no-paid-fallback' as const};}
  async generate(input: HostedRasterArtworkRequest): Promise<HostedRasterArtworkResult> {
    if(!this.apiKey||!this.enabled||!this.zeroCostConfirmed) throw new SenseNovaU16LiteArtworkProviderError('U1.6 Lite is disabled until key, explicit enable, and zero-cost confirmation are present.','not_configured');
    if(!input.requestId?.trim()||!input.prompt?.trim()||input.prompt.length>12000) throw new SenseNovaU16LiteArtworkProviderError('A requestId and prompt of 1–12000 characters are required.','invalid_request');
    if(input.requiresTransparentBackground) throw new SenseNovaU16LiteArtworkProviderError('U1.6 Lite does not advertise or guarantee genuine transparent-background output; alpha-required request blocked before API call.','invalid_request');
    if(input.referenceImageUrl) throw new SenseNovaU16LiteArtworkProviderError('U1.6 Lite reference-image conditioning is not verified; request blocked.','invalid_request');
    const width=input.width??1024,height=input.height??1024;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<256||height<256||width>4096||height>4096) throw new SenseNovaU16LiteArtworkProviderError('Image dimensions must be integers from 256 to 4096.','invalid_request');
    const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),this.timeoutMs);
    try {
      const response=await fetch(this.baseUrl+'/images/generations',{method:'POST',signal:controller.signal,headers:{authorization:'Bearer '+this.apiKey,'content-type':'application/json',accept:'application/json'},body:JSON.stringify({model:MODEL_ID,prompt:input.negativePrompt?.trim()?input.prompt.trim()+'\nAvoid: '+input.negativePrompt.trim():input.prompt.trim(),n:1,size:width+'x'+height,watermark:false,prompt_extend:true,response_format:'b64_json'})});
      const payload=await response.json().catch(()=>({})) as any;
      if(response.status===402||response.status===429) throw new SenseNovaU16LiteArtworkProviderError('SenseNova U1.6 Lite quota/billing limit reached; stopped without fallback.',response.status===402?'billing_blocked':'quota_exhausted');
      if(!response.ok) throw new SenseNovaU16LiteArtworkProviderError('SenseNova U1.6 Lite rejected request (HTTP '+response.status+').',response.status>=500?'provider_unavailable':'provider_rejected');
      const encoded=payload?.data?.[0]?.b64_json;
      if(typeof encoded!=='string'||!encoded.trim()) throw new SenseNovaU16LiteArtworkProviderError('Response did not contain data[0].b64_json.','invalid_response');
      const data=Buffer.from(encoded,'base64'); const info=imageInfo(data);
      if(!data.length||data.length>15*1024*1024||!info||info.width<1||info.height<1) throw new SenseNovaU16LiteArtworkProviderError('Returned raster is empty, oversized, or invalid.','invalid_response');
      return {status:'completed',providerId:'sensenova-u1.6-lite',modelId:MODEL_ID,requestId:input.requestId,data,contentType:info.contentType,width:info.width,height:info.height,sha256:createHash('sha256').update(data).digest('hex')};
    } catch(error) {
      if(error instanceof SenseNovaU16LiteArtworkProviderError) throw error;
      throw new SenseNovaU16LiteArtworkProviderError(controller.signal.aborted?'SenseNova request timed out.':'SenseNova request transport failed; credentials were not logged.','provider_unavailable');
    } finally {clearTimeout(timer);}
  }
}
