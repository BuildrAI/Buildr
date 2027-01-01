const stages = {
  observation: '检查 ChatGPT 账号或模型', account: '读取 Codex 账号', identity: '核对 ChatGPT 账号身份', credential: '读取登录凭据',
  refresh: '刷新登录凭据', catalog: '读取 ChatGPT 模型列表', login: '完成官方登录',
};
const hints = {
  program: '无法与 Codex 程序正常通信。请在“模型 → 高级设置”检查 Codex 的接入和版本，再重新读取。',
  program_timeout: 'Codex 程序响应超时。请在“模型 → 高级设置”检查 Codex 后重试。',
  permission: '无法访问本机配置。请检查 Buildr 的文件访问权限。',
  missing: '缺少账号身份或登录资料。请重新登录 ChatGPT。',
  unsafe: '登录文件不符合安全要求。请检查 Buildr 独立配置，不要复制其他应用的凭据。',
  invalid: '返回的数据格式异常。请检查 Codex 版本并重试。',
  changed: '读取期间账号发生变化。请确认当前账号后重新读取。',
  busy: '等待凭据刷新超时。请稍后重新读取。',
  timeout: '请求超时。请检查网络及 Buildr 后台代理后重试。',
  dns: '无法解析服务地址。请检查 DNS 和代理设置。',
  network: '连接失败或中断。请检查网络及 Buildr 后台代理后重试。',
  tls: '安全连接失败。请检查系统时间、代理和受信任的证书，不要关闭证书验证。',
  cancelled: '请求已取消。请重新读取。',
  expired: '授权已失效或等待超时。请重新登录 ChatGPT。',
  empty: '上游没有返回可见模型。请核对登录账号与可用模型，稍后重新读取。',
  failed: '请重新读取；如果仍然失败，请复制脱敏诊断并联系支持。',
};
function httpHint(status: number, stage: string) {
  if (stage === 'refresh' && status === 400) return '刷新请求未被接受。请尝试重新登录 ChatGPT。';
  if (status === 401) return '登录凭据未被接受。请重新登录 ChatGPT。';
  if (status === 403) return '访问被拒绝。请核对账号访问权限和网络策略。';
  if (status === 407) return '代理要求身份验证。请检查后台代理配置。';
  if (status === 408 || status === 504) return hints.timeout;
  if (status === 429) return '请求受到限制。请稍后重新读取。';
  if (status >= 500) return '上游服务或网关暂时异常。请稍后重试。';
  return '请求未成功。请检查 Codex 版本和网络设置后重试。';
}

/** Never copy exception strings, labels, identifiers, URLs, or the full account view. */
export function codexDiagnostic(raw: string | undefined, at: string | undefined, login: boolean) {
  const match = /^model_codex_(account|identity|credential|refresh|catalog|login)_([a-z_]+|http_[1-5]\d\d)$/.exec(raw ?? '');
  const stage = match ? match[1] as keyof typeof stages : login ? 'login' : 'observation';
  const reason = match?.[2] ?? 'failed';
  const http = /^http_[1-5]\d\d$/.test(reason) ? Number(reason.slice(5)) : undefined;
  const safe = Object.hasOwn(hints, reason) ? reason as keyof typeof hints : 'failed';
  const code = `model_codex_${stage}_${http ? `http_${http}` : safe}`;
  let hint = http ? `HTTP ${http}，${httpHint(http, stage)}` : hints[safe];
  if (!http && safe === 'failed') {
    if (stage === 'refresh' || stage === 'credential') hint = '请重新读取，若凭据仍不可用，请重新登录 ChatGPT。';
    if (stage === 'login') hint = '请确认浏览器已完成官方授权，然后重新登录。';
    if (stage === 'identity') hint = '请确认当前登录账号后重试，必要时重新登录。';
    if (stage === 'account') hint = '请在“模型 → 高级设置”检查 Codex 后重新读取；仍失败时请复制脱敏诊断。';
  }
  if (!http && safe === 'invalid' && ['credential', 'identity', 'refresh'].includes(stage)) hint = '登录资料格式异常。请重新登录 ChatGPT。';
  const time = Date.parse(at ?? '');
  return {
    diagnostic: `${stages[stage]}失败：${hint}`,
    diagnosticCopy: ['Buildr · ChatGPT / Codex', `阶段：${stages[stage]}`, `诊断：${code}`,
      ...(Number.isFinite(time) ? [`时间：${new Date(time).toISOString()}`] : [])].join('\n'),
  };
}
