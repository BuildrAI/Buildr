/** Only fixed categories and HTTP status numbers can leave the credential boundary. */
type Stage = 'account' | 'identity' | 'credential' | 'refresh' | 'catalog' | 'login';

function reason(error: unknown, stage: Stage): string {
  // fetch usually wraps the useful transport code in TypeError.cause.
  for (let depth = 0; depth < 4 && error && typeof error === 'object'; depth++) {
    const { name, code, message, cause } = error as NodeJS.ErrnoException;
    if (name === 'TimeoutError') return 'timeout';
    if (name === 'AbortError') return 'cancelled';
    if (typeof message === 'string' && message.startsWith('codex_version_unsupported:')) return 'program';
    switch (code || message) {
      case 'model_identity_conflict': case 'model_credential_changed': return 'changed';
      case 'codex_account_identity_missing': case 'native_model_identity_unavailable': return 'missing';
      case 'codex_credential_unsafe': case 'model_credential_path_invalid': return 'unsafe';
      case 'model_codex_token_invalid': case 'model_credential_invalid': return 'invalid';
      case 'ENOENT': return stage === 'account' ? 'program' : 'missing';
      case 'EACCES': case 'EPERM': return 'permission';
      case 'codex_auth_refresh_lock_timeout': return 'busy';
      case 'agent_native_timeout': return 'program_timeout';
      case 'agent_program_updating': case 'agent_program_recovery_unconfirmed':
      case 'agent_program_missing': case 'codex_version_unsupported': case 'agent_program_unavailable': case 'agent_program_preparation_required':
      case 'agent_native_process_failed': case 'agent_native_process_closed':
      case 'agent_native_request_failed': case 'native_model_bridge_unavailable':
      case 'agent_native_frame_too_large': case 'agent_native_protocol_invalid': return 'program';
      case 'ETIMEDOUT': case 'UND_ERR_CONNECT_TIMEOUT': case 'UND_ERR_HEADERS_TIMEOUT': case 'UND_ERR_BODY_TIMEOUT': return 'timeout';
      case 'EAI_AGAIN': case 'ENOTFOUND': return 'dns';
      case 'ECONNRESET': case 'ECONNREFUSED': case 'EHOSTUNREACH': case 'ENETUNREACH': case 'EPIPE': case 'UND_ERR_SOCKET': return 'network';
      case 'CERT_HAS_EXPIRED': case 'CERT_NOT_YET_VALID': case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
      case 'SELF_SIGNED_CERT_IN_CHAIN': case 'DEPTH_ZERO_SELF_SIGNED_CERT': case 'UNABLE_TO_GET_ISSUER_CERT':
      case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY': case 'ERR_TLS_CERT_ALTNAME_INVALID': case 'ERR_SSL_WRONG_VERSION_NUMBER': return 'tls';
    }
    if (name === 'SyntaxError') return 'invalid';
    error = cause;
  }
  return 'failed';
}

/** Keep refresh failures distinct even when a catalog request triggered the refresh. */
export class CodexAccessFailure extends Error {
  static from(stage: Stage, error: unknown) {
    if (error instanceof CodexAccessFailure) return error;
    if (error instanceof Error && error.message === 'model_codex_login_expired') return new CodexAccessFailure('model_codex_login_expired', true);
    return new CodexAccessFailure(`model_codex_${stage}_${reason(error, stage)}`);
  }
  static http(stage: Stage, status: number) {
    if (!Number.isInteger(status) || status < 100 || status > 599) return new CodexAccessFailure(`model_codex_${stage}_failed`);
    const expired = status === 401;
    return new CodexAccessFailure(`model_codex_${stage}_http_${status}`, expired);
  }
  readonly expired: boolean;
  private constructor(diagnostic: string, expired = false) {
    super(diagnostic);
    this.expired = expired;
  }
}
