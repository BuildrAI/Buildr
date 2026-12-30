import type { StoredConversation } from './agent-state.ts';
import { createHash } from 'node:crypto';

// Count once at the executor boundary, not again at the model gateway.
export function recordCache(record: Pick<StoredConversation,'view'|'cacheReceipts'>,run:string,
  usage:{request:string;input:number;cached?:number}) {
  const {request,input,cached}=usage;
  if(!request || !Number.isSafeInteger(input) || input<=0) return;
  const key=createHash('sha256').update(JSON.stringify([run,request])).digest('hex');
  const seen=record.cacheReceipts??=[];
  if(seen.includes(key)) return;
  seen.push(key);
  const totals=record.view.cacheUsage??={input:0,cached:0,missing:0};
  if(cached===undefined || !Number.isSafeInteger(cached) || cached<0 || cached>input){totals.missing++;return;}
  totals.input+=input;
  totals.cached+=cached;
}
