import type {Pricing} from './models.js';
/** Configured-price estimate, not a provider quote or invoice. Unknown is never zero. */
export function computeCostMicroUsd(pricing:Pricing|null,inputTokens:number|null,outputTokens:number|null):number|null{
 if(!pricing||inputTokens===null||outputTokens===null||!Number.isSafeInteger(inputTokens)||!Number.isSafeInteger(outputTokens)||inputTokens<0||outputTokens<0)return null;
 const micro=Math.ceil((inputTokens*pricing.inputPerMTok+outputTokens*pricing.outputPerMTok)/1_000_000);
 return Number.isSafeInteger(micro)&&micro>=0&&micro<=1_000_000_000?micro:null;
}
