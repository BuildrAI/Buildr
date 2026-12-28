/** Rank only routes admitted by the catalog and the caller's execution policy. */
export function modelRoutes<T extends {id:string}>(model:{provider?:string;modelId?:string}, routes:readonly T[]):T[] {
  const provider=model.provider?.replace(/^native-/, '');
  if(provider==='antigravity'||/(^|\/)gemini(?:[-_.]|$)/i.test(model.modelId??''))
    return routes.filter(route=>route.id==='antigravity');
  const preferred=provider==='qoder'||provider==='qoder-cn'?provider:
    /(^|\/)gpt(?:[-_.]|$)/i.test(model.modelId??'')?'codex':
    provider==='deepseek'||provider==='dsh'?'dsh':provider==='anthropic'?'claude-code':
    provider==='openai'||provider==='codex'?'codex':undefined;
  return [...routes].sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
}
