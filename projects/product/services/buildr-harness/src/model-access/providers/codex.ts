import { markRateLimit } from '../restricted-recovery.ts';
import { CodexAccessFailure } from '../../domain/codex-access.ts';
import type { LoginObservation } from '../../contracts.ts';
import type { ModelProvider, ModelProviderRuntime, ModelProviderObservation, ModelOffering, ProviderInferenceInput, ProtocolJson } from '../contracts.ts';
import { PrivateAccount, beginPkce, record, string, positive, type CredentialRecord } from './private-account.ts';
import { CODEX_CLIENT_VERSION, resolveCodexClientVersion } from '../../executors/codex/program.ts';

const AUTH = 'https://auth.openai.com', BASE = 'https://chatgpt.com/backend-api', CLIENT = 'app_EMoamEEZ73f0CkXaXp7hrann';
/** Codex's UI calls the speed tier "fast"; the Responses wire uses "priority". */
function serviceTiers(row:ProtocolJson,efforts:ModelOffering['reasoningEfforts'],defaultEffort:string|undefined):Pick<ModelOffering,'serviceTiers'|'defaultServiceTier'> {
  const tiers=new Map<string,string>();
  for(const value of Array.isArray(row.service_tiers)?row.service_tiers:[]){
    const tier=record(value),id=string(tier.id)??string(value);
    if(id&&id!=='default'&&id!=='auto')tiers.set(id==='fast'?'priority':id,string(tier.name)??id);
  }
  for(const value of Array.isArray(row.additional_speed_tiers)?row.additional_speed_tiers:[]){
    if(value==='fast')tiers.set('priority','Fast');
  }
  if(!tiers.size)return {};
  const defaults=string(row.default_service_tier),selected=defaults==='fast'?'priority':defaults;
  return {defaultServiceTier:selected&&tiers.has(selected)?selected:'default',
    serviceTiers:[{id:'default',label:'标准',reasoningEfforts:efforts,defaultReasoningEffort:defaultEffort},
      ...[...tiers].map(([id,label])=>({id,label:id==='priority'?'快速（用量更高）':label,reasoningEfforts:efforts,defaultReasoningEffort:defaultEffort}))]};
}
export interface CodexProviderOptions { owner?: {request(path:string,init?:RequestInit):Promise<Response>;inspect():Promise<import("../../contracts.ts").AccountObservation>;identity():Promise<string>}; clientVersion?: () => Promise<string | undefined> | string | undefined; fetch?: typeof fetch; callbackPort?: number; loginTimeoutMs?: number; }
// Codex emits keepalive during long generations. Drop the entire transport frame.
export const codexTransportMetadata = ['codex.response.metadata', 'response.metadata', 'codex.rate_limits', 'keepalive'] as const;
/** Explicit model-account login. Never reads ~/.codex or the desktop credential store. */
export function createCodexModelProvider(options: CodexProviderOptions = {}): ModelProvider { return { transportMetadata: codexTransportMetadata, id: options.owner?'native-codex':'codex', ...(options.owner?{connectionId:'codex'}:{singleton:true}), label: 'Codex / ChatGPT', authentication: { type: 'oauth', label: 'ChatGPT 账号' }, group: { id: 'chatgpt', label: 'ChatGPT' }, modeLabel: '订阅', sharing: { kind: 'gateway' }, inference: 'gateway', presentation: { vendorLabel: 'OpenAI', sourceLabel: 'ChatGPT', quotaLabel: 'ChatGPT' }, async open(input) { return new CodexRuntime(new PrivateAccount(input.configRoot), options); } }; }
class CodexRuntime implements ModelProviderRuntime {
  readonly protocol = 'responses' as const;
  private account: PrivateAccount; private options: CodexProviderOptions; private fetch: typeof fetch;
  private lifetime = new AbortController(); private login?: { controller: AbortController; close?(): Promise<void> }; private refreshing?: Promise<CredentialRecord>;
  private catalog = new Map<string, ModelOffering>();
  constructor(account: PrivateAccount, options: CodexProviderOptions) { this.account = account; this.options = options; this.fetch = options.fetch ?? fetch; }
  private async clientVersion(): Promise<string> {
    try { return resolveCodexClientVersion(await this.options.clientVersion?.()); }
    catch { return CODEX_CLIENT_VERSION; }
  }
  private headers(credential: CredentialRecord, version: string): Record<string, string> { return { authorization: `Bearer ${credential.accessToken}`, ...(credential.accountId ? { 'chatgpt-account-id': credential.accountId } : {}), originator: 'codex_cli_rs', 'user-agent': `codex_cli_rs/${version}`, 'openai-beta': 'responses=experimental', 'openai-version': version }; }
  private async credential(force = false): Promise<CredentialRecord | undefined> {
    const current = await this.account.read(); if (!current) return undefined;
    if (!force && (!current.expiresAt || current.expiresAt > Date.now() + 60000)) return current;
    if (this.refreshing) return this.refreshing;
    const work = (async () => {
      if (!current.refreshToken) throw new Error('model_codex_login_expired');
      const response = await this.fetch(AUTH + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json', originator: 'codex_cli_rs' }, body: JSON.stringify({ grant_type: 'refresh_token', client_id: CLIENT, refresh_token: current.refreshToken }), redirect: 'error', signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(15000)]) });
      if (!response.ok) { await response.body?.cancel().catch(() => {}); throw CodexAccessFailure.http('refresh', response.status); }
      const next = tokenRecord(record(await response.json()), current);
      try { return await this.account.save(next, current.revision); }
      catch (error) { const replacement = await this.account.read(); if (replacement && replacement.revision !== current.revision) return replacement; throw error; }
    })().catch(error => { throw CodexAccessFailure.from('refresh', error); });
    this.refreshing = work; try { return await work; } finally { if (this.refreshing === work) this.refreshing = undefined; }
  }
  private async request(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<Response> {
    if(this.options.owner)return this.options.owner.request(path,{...init,signal:AbortSignal.any([this.lifetime.signal,signal??AbortSignal.timeout(15000)])});
    const credential = await this.credential(); if (!credential) return Response.json({ error: { code: 'model_login_required' } }, { status: 401 });
    const version = await this.clientVersion();
    const send = (value: CredentialRecord) => this.fetch(BASE + path, { ...init, headers: { ...this.headers(value, version), ...Object.fromEntries(new Headers(init.headers)) }, redirect: 'error', signal: AbortSignal.any([this.lifetime.signal, signal ?? AbortSignal.timeout(15000)]) });
    let response = await send(credential);
    if (response.status === 401 && credential.refreshToken) { await response.body?.cancel(); const fresh = await this.credential(true); if (fresh) response = await send(fresh); }
    return response;
  }
  private async observeQuota(): Promise<ModelProviderObservation['quota']> {
    let quota: ModelProviderObservation['quota'] = { available: false, observedAt: new Date().toISOString() };
    try {
      const response = await this.request('/wham/usage');
      if (response.ok) {
        const data = record(await response.json()), limits = record(data.rate_limit), windows = [record(limits.primary_window), record(limits.secondary_window)];
        const reported = windows.flatMap((window,index) => typeof window.used_percent === 'number' && window.used_percent >= 0 && window.used_percent <= 100 ? [{ id:index===0?'primary':'secondary',label:window.limit_window_seconds===604800?'每周窗口':window.limit_window_seconds===86400?'每日窗口':index===0?'主要窗口':'次要窗口',limitWindowSeconds:typeof window.limit_window_seconds==='number'?window.limit_window_seconds:undefined,remaining: 100 - window.used_percent, reset: typeof window.reset_at === 'number' ? window.reset_at : undefined }] : []);
        const tightest = [...reported].sort((a, b) => a.remaining - b.remaining)[0];
        const credits = record(data.credits);
        const balance = typeof credits.balance === 'number' ? String(credits.balance) : string(credits.balance);
        const hasBalance = balance !== undefined && /^-?\d+(?:\.\d+)?$/.test(balance) && Number.isFinite(Number(balance));
        // rate_limit describes the included plan. Paid overage has its own eligibility and caps.
        const planAllowed = typeof limits.allowed === 'boolean' ? limits.allowed
          : typeof limits.limit_reached === 'boolean' ? !limits.limit_reached : undefined;
        const canUseCredits = (credits.has_credits === true || credits.unlimited === true)
          && credits.overage_limit_reached !== true && record(data.spend_control).reached !== true;
        const usageAllowed = planAllowed === false ? canUseCredits : planAllowed;
        if (tightest || hasBalance || usageAllowed !== undefined) {
          quota = {
            available: true, planLabel: string(data.plan_type), observedAt: new Date().toISOString(),
            summary: 'ChatGPT 上游报告额度',
            ...(usageAllowed !== undefined ? { usageAllowed } : {}),
            ...(hasBalance ? { balances: [{ currency: 'Credits', total: balance }] } : {}),
            ...(tightest ? {
              remainingPercent: tightest.remaining,
              ...(tightest.reset ? { resetsAt: new Date(tightest.reset * 1000).toISOString() } : {}),
              windows: reported.map(({ id, label, remaining, limitWindowSeconds, reset }) => ({
                id, label, remainingPercent: remaining, limitWindowSeconds,
                ...(reset ? { resetsAt: new Date(reset * 1000).toISOString() } : {}),
              })),
            } : {}),
          };
        }
      } else await response.body?.cancel();
    } catch { /* Quota observation cannot invalidate an otherwise usable source. */ }
    return quota;
  }
  async inspect(): Promise<ModelProviderObservation> {
    const owner = this.options.owner;
    let stage: 'account' | 'identity' | 'credential' | 'catalog' = owner ? 'account' : 'credential';
    let nativeIdentity: string | undefined;
    try {
      let nativeLabel: string | undefined;
      if (owner) {
        const account = await owner.inspect();
        if (account.status !== 'ready') {
          if (account.status === 'not-authenticated') return { status: account.status, models: [] };
          const diagnostic = account.status === 'expired' ? 'model_codex_login_expired'
            : CodexAccessFailure.from('account', new Error(account.diagnostic)).message;
          return { status: account.status, incomplete: account.status === 'failed', models: [], diagnostic };
        }
        nativeLabel = account.label;
        stage = 'identity';
        nativeIdentity = await owner.identity();
        if (!nativeIdentity) throw new Error('codex_account_identity_missing');
      } else if (!await this.credential()) return { status: 'not-authenticated', models: [] };
      stage = 'catalog';
      const version = await this.clientVersion();
      const [response, quota] = await Promise.all([this.request(`/codex/models?client_version=${version}`), this.observeQuota()]);
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw CodexAccessFailure.http('catalog', response.status);
      }
      const data = record(await response.json());
      if (!Array.isArray(data.models)) throw new SyntaxError();
      const models = data.models.flatMap(value => {
        const row = record(value), id = string(row.slug) ?? string(row.id); if (!id || row.visibility === 'hide' || row.hidden === true) return [];
        const efforts = (Array.isArray(row.supported_reasoning_levels) ? row.supported_reasoning_levels : []).flatMap(value => { const level = record(value), effort = string(level.effort) ?? string(value); return effort ? [{ id: effort, label: string(level.description) ?? effort }] : []; });
        return [{ id, label: string(row.display_name) ?? id, images: Array.isArray(row.input_modalities) ? row.input_modalities.includes('image') : row.supports_image === true, tools: true, ...(positive(row.context_window) ? { contextWindow: positive(row.context_window) } : {}), ...(positive(row.max_context_window)?{reportedContextWindow:positive(row.max_context_window)}:{}), ...(efforts.length ? { reasoningEfforts: efforts } : {}), ...(string(row.default_reasoning_level) ? { defaultReasoningEffort: string(row.default_reasoning_level) } : {}),...serviceTiers(row,efforts.length?efforts:undefined,string(row.default_reasoning_level)) } satisfies ModelOffering];
      });
      if (!models.length && data.models.some(value => !string(record(value).slug) && !string(record(value).id))) throw new SyntaxError();
      stage = 'identity';
      const identity = await owner?.identity();
      if(identity!==nativeIdentity){this.catalog.clear();return{status:'failed',incomplete:true,identity,models:[],diagnostic:'model_codex_identity_changed'};}
      this.catalog = new Map(models.map(model => [model.id, model]));
      return { status: models.length ? 'ready' : 'failed', label: nativeLabel??'Codex / ChatGPT', ...(identity?{identity}:{}), models, quota, ...(!models.length ? { diagnostic: 'model_codex_catalog_empty' } : {}) };
    } catch (error) {
      const failure = CodexAccessFailure.from(stage, error);
      return { incomplete: !failure.expired, status: failure.expired ? 'expired' : 'failed', models: [],
        ...(nativeIdentity ? { identity: nativeIdentity } : {}), diagnostic: failure.message };
    }
  }
  async beginLogin(update: (value: LoginObservation) => void): Promise<void> {
    if(this.options.owner)throw new Error('model_managed_account');
    await this.cancelLogin(); const active = { controller: new AbortController(), close: undefined as (() => Promise<void>) | undefined }; this.login = active; update({ state: 'initializing' });
    try {
      const previous = await this.account.read();
      const attempt = await beginPkce({ port: this.options.callbackPort ?? 1455, fallbackPort: this.options.callbackPort === undefined ? 1457 : 0, callbackHost: 'localhost', path: '/auth/callback', signal: active.controller.signal, timeoutMs: this.options.loginTimeoutMs, authorization({ challenge, state, redirectUri }) { const url = new URL('/oauth/authorize', AUTH); url.search = new URLSearchParams({ response_type: 'code', client_id: CLIENT, redirect_uri: redirectUri, scope: 'openid profile email offline_access', code_challenge: challenge, code_challenge_method: 'S256', state, id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: 'codex_cli_rs' }).toString(); return url.href; } });
      active.close = attempt.close; if (this.login !== active) { await attempt.close(); return; }
      update({ state: 'waiting-browser', url: attempt.url }); const code = await attempt.result; active.controller.signal.throwIfAborted(); update({ state: 'checking' });
      const response = await this.fetch(AUTH + '/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', originator: 'codex_cli_rs' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: CLIENT, redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier }).toString(), redirect: 'error', signal: AbortSignal.any([active.controller.signal, AbortSignal.timeout(15000)]) });
      if (!response.ok) { await response.body?.cancel(); throw CodexAccessFailure.http('login', response.status); }
      const credential = tokenRecord(record(await response.json())); active.controller.signal.throwIfAborted(); await this.account.save(credential, previous?.revision);
      if (this.login !== active) return; const observation = await this.inspect(); if (this.login !== active) return;
      update(observation.status === 'ready' ? { state: 'completed' } : { state: 'failed', diagnostic: observation.diagnostic ?? 'model_codex_login_failed' });
    } catch (error) { if (this.login === active) update(active.controller.signal.aborted ? { state: 'cancelled' } : { state: error instanceof Error && error.message === 'model_login_expired' ? 'expired' : 'failed', diagnostic: CodexAccessFailure.from('login', error).message }); }
    finally { await active.close?.(); if (this.login === active) this.login = undefined; }
  }
  async cancelLogin(): Promise<void> { const active = this.login; if (!active) return; active.controller.abort(); await active.close?.(); }
  async infer(input: ProviderInferenceInput): Promise<Response> {
    if (!this.catalog.has(input.modelId)) await this.inspect(); if (!this.catalog.has(input.modelId)) return Response.json({ error: { code: 'model_not_available' } }, { status: 404 });
    const body = codexBody(input.body, input.modelId);
    const affinity = input.context.promptCacheKey;
    const cacheKey = typeof affinity === 'string' && /^[a-f0-9]{32}$/.test(affinity) ? affinity : undefined;
    if (cacheKey) {
      body.prompt_cache_key = cacheKey;
      // Preserve complete background blocks as separate Responses items. The
      // final item alone carries the current request and any attached images.
      const items = Array.isArray(body.input) ? body.input : [];
      const item = record(items[0]);
      const parts = Array.isArray(item.content) ? item.content : [];
      const first = record(parts[0]);
      // A native thread replays its original first item on later turns. Do not
      // split it only on the first request, breaking the provider prefix.
      if (!input.context.conversationId.startsWith('restricted:') && items.length === 1 && item.role === 'user' && first.type === 'input_text' && typeof first.text === 'string') {
        const blocks = first.text.split('\n\n');
        if (blocks.length > 1 && blocks.length <= 128) body.input = blocks.map((text,index) => ({
          role:'user', content:[{type:'input_text',text}, ...(index === blocks.length-1 ? parts.slice(1) : [])],
        }));
      }
    }
    // Standard must explicitly clear a previous/native fast choice. The gateway
    // has already replaced caller-supplied tiers with this lease's bound tier.
    const tier=string(body.service_tier);
    if(tier&&tier!=='default'&&!this.catalog.get(input.modelId)?.serviceTiers?.some(value=>value.id===tier))return Response.json({error:{code:'model_tier_unavailable'}},{status:400});
    if(tier==='default')delete body.service_tier;
    const response = await this.request('/codex/responses', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', 'x-codex-routing-hint': `model=${input.modelId}`, 'session_id': cacheKey ?? input.context.conversationId }, body: JSON.stringify(body) }, input.signal);
    if (response.status === 429) return codexLimit(response, input.signal);
    if (!response.ok) { await response.body?.cancel(); return Response.json({ error: { code: response.status === 401 ? 'model_codex_login_expired' : 'model_codex_upstream_failed' } }, { status: response.status }); }
    if (input.body.stream === true) {
      if (response.headers.has('content-type')) return response;
      // This Codex endpoint always streams Responses events, including through its native owner.
      const headers = new Headers(response.headers); headers.set('content-type', 'text/event-stream');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return Response.json(await completedResponse(response, input.signal));
  }
  async close(): Promise<void> { this.lifetime.abort(); await this.cancelLogin(); }
}
function tokenRecord(data: ProtocolJson, fallback?: CredentialRecord): Omit<CredentialRecord, 'revision'> {
  const accessToken = string(data.access_token), refreshToken = string(data.refresh_token) ?? fallback?.refreshToken;
  const claims = jwt(string(data.id_token) ?? accessToken), accountId = string(record(claims['https://api.openai.com/auth']).chatgpt_account_id) ?? fallback?.accountId;
  const seconds = positive(data.expires_in), expiresAt = seconds ? Date.now() + seconds * 1000 : positive(jwt(accessToken).exp) ? Number(jwt(accessToken).exp) * 1000 : undefined;
  if (!accessToken || !accountId || !expiresAt) throw new Error('model_codex_token_invalid');
  return { accessToken, ...(refreshToken ? { refreshToken } : {}), accountId, expiresAt };
}
function jwt(token: string | undefined): ProtocolJson { try { return record(JSON.parse(Buffer.from(token?.split('.')[1] ?? '', 'base64url').toString('utf8'))); } catch { return {}; } }
/** SDK-generated output caps are negotiated away: this subscription route cannot set them. */
export function codexBody(input: ProtocolJson, model: string): ProtocolJson {
  const body: ProtocolJson = { ...input, model, store: false, stream: true };
  if (typeof body.input === 'string') body.input = [{ role: 'user', content: body.input }];
  if (!Array.isArray(body.input)) throw new Error('model_input_required');
  const leading: string[] = []; const items = [...body.input];
  while (items.length && ['system', 'developer'].includes(String(record(items[0]).role))) {
    const item = record(items.shift());
    if (typeof item.content === 'string') leading.push(item.content);
    else if (Array.isArray(item.content)) { for (const value of item.content) { const part = record(value); if (typeof part.text !== 'string') throw new Error('model_instruction_content_unsupported'); leading.push(part.text); } }
    else throw new Error('model_instruction_content_unsupported');
  }
  body.instructions = [typeof body.instructions === 'string' ? body.instructions : '', ...leading].filter(Boolean).join('\n\n'); body.input = items;
  delete body.max_output_tokens; delete body.prompt_cache_retention; delete body.prompt_cache_options;
  if (!Array.isArray(body.include)) body.include = ['reasoning.encrypted_content'];
  return body;
}
async function completedResponse(response: Response, signal: AbortSignal): Promise<ProtocolJson> {
  if (!response.body) throw new Error('model_codex_empty_response'); const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '', completed: ProtocolJson | undefined;
  const abort = () => { void reader.cancel().catch(() => {}); }; signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted(); const next = await reader.read(); signal.throwIfAborted(); if (next.done) break;
      buffer += decoder.decode(next.value, { stream: true }); if (buffer.length > 16 * 1024 * 1024) throw new Error('model_codex_event_too_large');
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index); buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue; const event = record(JSON.parse(data));
        if (event.type === 'response.failed' || event.type === 'error') throw new Error('model_codex_generation_failed');
        if (event.type === 'response.completed') completed = record(event.response);
      }
    }
    if (!completed || completed.status !== 'completed') throw new Error('model_codex_stream_incomplete'); return completed;
  } finally { signal.removeEventListener('abort', abort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

// Only derived, closed-vocabulary metadata crosses the provider boundary.
export async function codexLimit(response: Response, signal?: AbortSignal): Promise<Response> {
  const reader = response.body?.getReader();
  // The rejection is definitive. A stalled diagnostic body must not consume
  // the turn deadline or prevent the gateway from honoring Retry-After.
  let stopped = false;
  const stop = () => {
    stopped = true;
    void reader?.cancel().catch(() => {});
  };
  const timer = setTimeout(stop, 1000);
  signal?.addEventListener('abort', stop, { once:true });
  if (signal?.aborted) stop();
  let detail: Record<string, unknown> = {};
  try {
    let size = 0, text = '';
    const decoder = new TextDecoder();
    if (reader) for (let chunks = 0; chunks < 8192 && !stopped; chunks++) {
      const part = await reader.read();
      if (stopped) break;
      if (part.done) {
        const data = JSON.parse(text + decoder.decode());
        detail = data?.error ?? data?.detail ?? data ?? {};
        break;
      }
      size += part.value.length;
      if (size > 8192) break;
      text += decoder.decode(part.value, { stream: true });
    }
  } catch { /* Missing detail cannot prove which limit was reached. */ }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    if (!stopped) void reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
  signal?.throwIfAborted();

  const h = response.headers;
  const fields = [detail.type, detail.code, detail.param, detail.message, typeof detail === 'string' ? detail : '']
    .filter(x => typeof x === 'string').join(' ').toLowerCase();
  const tokens = /tokens_per_minute|tokens per min|\btpm\b|token_rate_limit/.test(fields) ||
    h.get('x-ratelimit-remaining-tokens') === '0';
  const requests = /requests_per_minute|requests per min|\brpm\b|request_rate_limit/.test(fields) ||
    h.get('x-ratelimit-remaining-requests') === '0';
  const cause = /usage_limit_reached|insufficient_quota|billing_hard_limit|quota_exceeded/.test(fields) ? 'quota'
    : /concurren(cy|t)|simultaneous requests/.test(fields) ? 'concurrency'
    : tokens === requests ? 'unknown' : tokens ? 'tokens' : 'requests';
  const value = h.get('retry-after')?.trim();
  const retry = !value ? 0 : /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  const delay = Math.ceil(Math.max(0, retry || 0, Number(h.get('retry-after-ms')) || 0,
    typeof detail.retry_after === 'number' ? detail.retry_after * 1000 : 0,
    typeof detail.resets_in_seconds === 'number' ? detail.resets_in_seconds * 1000 : 0,
    typeof detail.resets_at === 'number' ? detail.resets_at * 1000 - Date.now() : 0));
  const masked = Response.json({ error: { code: 'model_codex_upstream_failed' } }, { status: 429 });
  markRateLimit(masked, { cause, delay });
  return masked;
}
