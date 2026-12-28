/** Provider aliases can hide the family (e.g. qoder-cn/dfmodel). Rank only admitted routes. */
export function modelRoutes<T extends {id:string}>(model:{provider?:string;modelId?:string;name?:string;label?:string}, routes:readonly T[]):T[] {
  const provider=model.provider?.replace(/^native-/, '');
  const family=(value?:string)=>/(?:^|\/)(gemini|deepseek|qwen|gpt)(?=[\s\d_.-]|$)/i.exec(value?.trim()??'')?.[1]?.toLowerCase();
  const kind=family(model.modelId)??family(model.name??model.label);
  if(provider==='antigravity'||kind==='gemini')return routes.filter(route=>route.id==='antigravity');
  const preferred=kind==='deepseek'?'dsh':kind==='qwen'?(provider==='qoder-cn'?'qoder-cn':'qoder'):
    kind==='gpt'?'codex':provider==='qoder'||provider==='qoder-cn'?provider:
    provider==='deepseek'||provider==='dsh'?'dsh':provider==='anthropic'?'claude-code':
    provider==='openai'||provider==='codex'?'codex':undefined;
  return [...routes].sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
}
