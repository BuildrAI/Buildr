import type { ApiError } from '../../../api/client';
import type { MySqlQueryClient, MySqlTable } from '../query-types';

export const MYSQL_CATALOG_FRESH_MS = 30_000;
export const MYSQL_CATALOG_MAX_AGE_MS = 120_000;
export const MYSQL_CATALOG_CONNECTIONS = 8;
const MAX_CACHED_DATABASES = 32;
const MAX_TABLE_REQUESTS = 4;

export type TableCatalogEntry = { status: 'loading' | 'ready' | 'error'; tables: MySqlTable[]; error?: string; refreshing?: boolean };
type Read = { entry: TableCatalogEntry; failures: number; readAt?: number; retryAt?: number; controller?: AbortController };

export function mysqlConnectionUnavailable(cause: unknown) {
  const error = cause as ApiError | null;
  const code = error?.code ?? '';
  return error?.status === 401 || code === 'session_forbidden' || code.startsWith('connection_skill_auth_')
    || code === 'mysql_access_denied' && (error?.details as { scope?: string } | undefined)?.scope === 'connection'
    || ['connection_skill_revision_conflict', 'connection_skill_disabled', 'connection_skill_not_found', 'connection_skill_definition_unavailable', 'connection_credentials_missing'].includes(code);
}

export function metadataRetryAt(cause: unknown, failures: number, now: number) {
  const status = (cause as ApiError | null)?.status;
  const transient = !status || status >= 500 || status === 408 || status === 429;
  return transient ? now + Math.min(MYSQL_CATALOG_MAX_AGE_MS, MYSQL_CATALOG_FRESH_MS * 2 ** (failures - 1)) : Infinity;
}

/** One instance belongs to one observed client/connection revision. */
export class DatabaseCatalog {
  private reads = new Map<string, Read>();
  private listeners = new Set<(database: string) => void>();
  private queued = new Map<string, Read>();
  private inFlight = 0;
  private disposed = false;
  private observing = false;
  private accessError = '';
  private visible = new Set<string>();
  private currentDatabase = '';
  private discovered = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private readonly client: MySqlQueryClient;
  private readonly connectionId: string;
  private readonly now: () => number;
  private readonly onConnectionUnavailable?: (cause: unknown) => void;
  constructor(client: MySqlQueryClient, connectionId: string, now = Date.now, onConnectionUnavailable?: (cause: unknown) => void) {
    this.client = client;
    this.connectionId = connectionId;
    this.now = now;
    this.onConnectionUnavailable = onConnectionUnavailable;
  }
  subscribe(listener: (database: string) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  read(database: string): TableCatalogEntry {
    if (this.accessError) return { status: 'error', tables: [], error: this.accessError };
    const now = this.now();
    const previous = this.reads.get(database);
    if (previous) {
      this.reads.delete(database);
      this.reads.set(database, previous);
      this.expire(previous, now);
      if (previous.controller || (previous.retryAt ?? 0) > now || previous.readAt !== undefined && now - previous.readAt < MYSQL_CATALOG_FRESH_MS) return previous.entry;
    }
    const read: Read = {
      entry: previous?.readAt === undefined ? { status: 'loading', tables: [] } : { ...previous.entry, refreshing: true },
      readAt: previous?.readAt,
      failures: previous?.failures ?? 0,
      controller: new AbortController(),
    };
    if (!this.disposed) {
      this.reads.set(database, read);
      this.queued.set(database, read);
      this.drain();
      this.trim();
    }
    return read.entry;
  }
  retry(database: string) {
    this.remove(database);
    const entry = this.read(database);
    this.schedule();
    this.notify(database);
    return entry;
  }
  setVisibleDatabases(databases: readonly string[]) {
    const watched = this.watched();
    this.visible = new Set(databases);
    this.releaseQueued(watched);
  }
  resume() { this.observing = true; this.schedule(); }
  setCurrentDatabase(database: string) {
    const watched = this.watched();
    this.currentDatabase = database;
    this.releaseQueued(watched);
  }
  updateDiscoveredDatabases(databases: readonly string[]) {
    const next = new Set(databases);
    for (const database of this.discovered) if (!next.has(database)) this.remove(database);
    this.discovered = next;
    this.schedule();
  }
  cancelPending() {
    this.observing = false;
    this.currentDatabase = '';
    this.visible.clear();
    this.queued.clear();
    this.schedule();
    for (const [database, read] of this.reads) {
      if (!read.controller) continue;
      read.controller.abort();
      if (read.readAt === undefined) this.reads.delete(database);
      else {
        read.entry = { status: 'ready', tables: read.entry.tables };
        read.controller = undefined;
      }
    }
    this.trim();
  }
  deny(message: string) {
    if (this.accessError === message && !this.reads.size) return;
    this.accessError = message;
    this.invalidate();
  }
  allow() { this.accessError = ''; this.schedule(); }
  invalidate() {
    this.reads.forEach(read => read.controller?.abort());
    this.reads.clear();
    this.queued.clear();
    this.schedule();
    this.notify('');
  }
  dispose() {
    this.disposed = true;
    this.invalidate();
    this.listeners.clear();
  }

  private remove(database: string) {
    this.reads.get(database)?.controller?.abort();
    this.reads.delete(database);
    this.queued.delete(database);
  }
  private releaseQueued(previous: ReadonlySet<string>) {
    const watched = this.watched();
    for (const database of previous) if (!watched.has(database) && this.queued.has(database)) this.remove(database);
    this.trim();
    this.schedule();
  }
  private notify(database: string) { this.listeners.forEach(listener => listener(database)); }
  private trim() {
    if (this.reads.size <= MAX_CACHED_DATABASES) return;
    const watched = this.watched();
    for (const [database, read] of this.reads) {
      if (this.reads.size <= MAX_CACHED_DATABASES) break;
      if (!watched.has(database) && (!read.controller || this.queued.has(database))) this.remove(database);
    }
  }
  private expire(read: Read, now: number) {
    if (read.readAt === undefined || now - read.readAt < MYSQL_CATALOG_MAX_AGE_MS) return false;
    read.readAt = undefined;
    read.entry = read.entry.error
      ? { status: 'error', tables: [], error: read.entry.error }
      : { status: 'loading', tables: [] };
    return true;
  }
  private watched() { return new Set(this.currentDatabase ? [this.currentDatabase, ...this.visible] : this.visible); }
  private schedule() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed || this.accessError) return;
    const now = this.now();
    let due = Infinity;
    for (const read of this.observing ? this.reads.values() : []) {
      if (read.readAt !== undefined) due = Math.min(due, read.readAt + MYSQL_CATALOG_MAX_AGE_MS);
    }
    for (const database of this.watched()) {
      const read = this.reads.get(database);
      const refresh = read?.controller ? Infinity : read?.retryAt ?? (read?.readAt === undefined ? now : read.readAt + MYSQL_CATALOG_FRESH_MS);
      due = Math.min(due, refresh);
    }
    if (!Number.isFinite(due)) return;
    this.timer = setTimeout(() => {
      const watched = this.watched();
      let changed = false;
      for (const database of watched) {
        const previous = this.reads.get(database)?.entry;
        if (this.read(database) !== previous) changed = true;
      }
      for (const [database, read] of this.reads) {
        if (!watched.has(database) && this.expire(read, this.now())) changed = true;
      }
      if (changed) this.notify('');
      this.schedule();
    }, Math.max(1, due - now));
  }
  private drain() {
    for (const [database, read] of this.queued) {
      if (this.inFlight >= MAX_TABLE_REQUESTS) return;
      this.queued.delete(database);
      const controller = read.controller!;
      this.inFlight++;
      const current = () => !this.disposed && !controller.signal.aborted && this.reads.get(database) === read;
      void Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return this.client.tables(this.connectionId, database, controller.signal);
      }).then(result => {
        if (!current()) return;
        if (result.connectionId !== this.connectionId || result.database !== database) throw Error('表列表目标不匹配，请刷新后重试。');
        read.entry = { status: 'ready', tables: result.tables };
        read.readAt = this.now();
        read.failures = 0;
        read.retryAt = undefined;
      }).catch(cause => {
        if (!current()) return;
        const message = cause instanceof Error ? cause.message : '读取表列表失败。';
        if (mysqlConnectionUnavailable(cause)) {
          this.deny(message);
          this.onConnectionUnavailable?.(cause);
          return;
        }
        const now = this.now();
        read.retryAt = metadataRetryAt(cause, ++read.failures, now);
        if (Number.isFinite(read.retryAt) && read.readAt !== undefined && now - read.readAt < MYSQL_CATALOG_MAX_AGE_MS) {
          read.entry = { status: 'ready', tables: read.entry.tables, error: message };
        } else {
          read.entry = { status: 'error', tables: [], error: message };
          read.readAt = undefined;
        }
      }).finally(() => {
        this.inFlight--;
        if (current()) {
          read.controller = undefined;
          this.trim();
          this.notify(database);
        }
        this.drain();
        this.schedule();
      });
    }
  }
}
