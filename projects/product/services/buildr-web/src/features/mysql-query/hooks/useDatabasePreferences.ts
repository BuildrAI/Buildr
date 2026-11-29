import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApiError } from '../../../api/client';
import type { MySqlQueryClient, MySqlQueryTarget, QueryPreferences } from '../query-types';
import { databasePreferenceView } from '../database-preferences';
import { MYSQL_CATALOG_CONNECTIONS, MYSQL_CATALOG_FRESH_MS, MYSQL_CATALOG_MAX_AGE_MS, metadataRetryAt, mysqlConnectionUnavailable } from '../editor/database-catalog';

type Snapshot = { databases: string[] | null; readAt: number; failures: number; retryAt?: number; preferences: QueryPreferences | null; databaseError: string; preferenceError: string; loading: boolean; accessLost: boolean; preferenceConfirmed: boolean };
const emptySnapshot: Snapshot = { databases: null, readAt: 0, failures: 0, preferences: null, databaseError: '', preferenceError: '', loading: false, accessLost: false, preferenceConfirmed: false };
const errorMessage = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

export function useDatabasePreferences(client: MySqlQueryClient, connection: MySqlQueryTarget | undefined, active: boolean) {
  const target = connection ? JSON.stringify([connection.id, connection.revision]) : '';
  const [refresh, setRefresh] = useState(0), [poll, setPoll] = useState(0), [, render] = useState(0), [saving, setSaving] = useState(false);
  const cache = useRef({ client, entries: new Map<string, Snapshot>() });
  if (cache.current.client !== client) cache.current = { client, entries: new Map() };
  const entries = cache.current.entries;
  const requests = useRef<{ serial: number; refresh: number; read?: AbortController; mutation?: AbortController }>({ serial: 0, refresh: 0 });
  const live = useRef({ entries, target, active }); live.current = { entries, target, active };
  const current = entries.get(target);
  const preferences = current?.preferences ?? null;
  const databaseObservation = current?.databases && Date.now() - current.readAt < MYSQL_CATALOG_MAX_AGE_MS ? current.databases : null;
  const databases = useMemo(() => databaseObservation ?? [], [databaseObservation]);
  const view = useMemo(() => databasePreferenceView(preferences, databases), [preferences, databases]);
  const loading = Boolean(connection) && (!current || current.loading);
  const blocking = Boolean(connection) && (loading && (!databaseObservation || !preferences) || !databaseObservation && Boolean(current?.readAt));
  const writable = Boolean(active && databaseObservation && !loading && preferences && !current?.databaseError && current?.preferenceConfirmed && !saving && !requests.current.mutation);

  function update(snapshot: Snapshot) {
    entries.delete(target);
    entries.set(target, snapshot);
    if (entries.size > MYSQL_CATALOG_CONNECTIONS) entries.delete(entries.keys().next().value!);
    render(value => value + 1);
  }
  function valid(serial: number) {
    return serial === requests.current.serial && live.current.active && live.current.entries === entries && live.current.target === target;
  }
  function invalidateAccess(cause: unknown) {
    if (!connection || live.current.entries !== entries || live.current.target !== target) return;
    requests.current.serial++;
    requests.current.read?.abort();
    requests.current.mutation?.abort();
    setSaving(false);
    update({ ...emptySnapshot, accessLost: true, retryAt: Infinity, databaseError: errorMessage(cause, '连接已不可用，请刷新后重试。') });
  }

  useEffect(() => {
    if (!active || !connection) return;
    const serial = ++requests.current.serial, controller = new AbortController();
    requests.current.read = controller;
    const force = refresh !== requests.current.refresh;
    requests.current.refresh = refresh;
    setSaving(false);
    const previous = entries.get(target) ?? emptySnapshot;
    const now = Date.now(), age = now - previous.readAt;
    const observed = previous.databases && age >= MYSQL_CATALOG_MAX_AGE_MS ? { ...previous, databases: null } : previous;
    update({ ...observed, loading: true });
    const mustReadDatabases = force || (previous.retryAt ?? 0) <= now && (!observed.databases || age >= MYSQL_CATALOG_FRESH_MS || Boolean(observed.databaseError));
    const databasesRead = mustReadDatabases ? client.databases(connection.id, controller.signal).then(result => {
      if (result.connectionId !== connection.id) throw new Error('数据库列表目标不匹配，请刷新后重试。');
      return result.databases;
    }) : Promise.resolve(observed.databases);
    const observeAccess = <T,>(request: Promise<T>, discovery = false) => request.catch(cause => {
      if (valid(serial) && !controller.signal.aborted && (mysqlConnectionUnavailable(cause) || discovery && ((cause as ApiError)?.status === 403 || (cause as ApiError)?.code === 'mysql_access_denied'))) invalidateAccess(cause);
      throw cause;
    });
    const preferencesRead = observeAccess(client.queryPreferences(connection.id, controller.signal));
    void Promise.allSettled([observeAccess(databasesRead, true), preferencesRead]).then(async ([databaseResult, preferenceResult]) => {
      if (controller.signal.aborted || !valid(serial)) return;
      const refreshedAt = Date.now();
      const failures = databaseResult.status === 'rejected' ? observed.failures + 1 : mustReadDatabases ? 0 : observed.failures;
      const next: Snapshot = {
        loading: false,
        accessLost: observed.accessLost && (!mustReadDatabases || databaseResult.status !== 'fulfilled'),
        failures,
        retryAt: databaseResult.status === 'rejected' ? metadataRetryAt(databaseResult.reason, failures, refreshedAt) : mustReadDatabases ? undefined : observed.retryAt,
        preferenceConfirmed: preferenceResult.status === 'fulfilled',
        readAt: databaseResult.status === 'fulfilled' && mustReadDatabases ? refreshedAt : observed.readAt,
        databases: databaseResult.status === 'fulfilled' ? databaseResult.value : refreshedAt - observed.readAt < MYSQL_CATALOG_MAX_AGE_MS ? observed.databases : null,
        preferences: preferenceResult.status === 'fulfilled' ? preferenceResult.value : observed.preferences,
        databaseError: databaseResult.status === 'rejected' ? errorMessage(databaseResult.reason, '读取数据库列表失败。') : mustReadDatabases ? '' : observed.databaseError,
        preferenceError: preferenceResult.status === 'rejected' ? errorMessage(preferenceResult.reason, '读取数据库偏好失败。') : '',
      };
      update(next);
      // Only a fresh discovery can establish disappearance.
      if (mustReadDatabases && databaseResult.status === 'fulfilled' && databaseResult.value !== null && preferenceResult.status === 'fulfilled' && next.preferences?.currentDatabase && !databasePreferenceView(next.preferences, databaseResult.value).currentDatabase) {
        await save(next, next.preferences.enabledDatabases, null, serial);
      }
    });
    return () => {
      controller.abort();
      if (requests.current.read === controller) requests.current.read = undefined;
      requests.current.mutation?.abort();
      requests.current.serial++;
    };
  }, [client, target, active, refresh, poll]);

  useEffect(() => {
    if (!active || !connection || !current || current.accessLost) return;
    const expiresAt = current.databases ? current.readAt + MYSQL_CATALOG_MAX_AGE_MS : Infinity;
    const checkAt = current.loading || saving ? Infinity : current.retryAt ?? current.readAt + MYSQL_CATALOG_FRESH_MS;
    const next = Math.min(expiresAt, checkAt);
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => {
      if (live.current.entries !== entries || live.current.target !== target || !live.current.active) return;
      const latest = entries.get(target);
      if (!latest) return;
      const now = Date.now();
      if (latest.databases && latest.readAt + MYSQL_CATALOG_MAX_AGE_MS <= now) update({ ...latest, databases: null });
      if (checkAt <= now && !requests.current.mutation) setPoll(value => value + 1);
    }, Math.max(1, next - Date.now()));
    return () => clearTimeout(timer);
  }, [target, active, current, saving, entries]);

  async function save(observed: Snapshot, enabledDatabases: string[], currentDatabase: string | null, serial: number) {
    if (!connection || !observed.preferences || requests.current.mutation && !requests.current.mutation.signal.aborted) return;
    const controller = new AbortController();
    requests.current.mutation = controller;
    setSaving(true);
    try {
      const next = await client.saveQueryPreferences(connection.id, { enabledDatabases, currentDatabase, expectedRevision: observed.preferences.revision }, controller.signal);
      if (valid(serial) && !controller.signal.aborted) update({ ...observed, preferences: next, preferenceError: '', preferenceConfirmed: true });
    } catch (cause) {
      if (!valid(serial) || controller.signal.aborted) return;
      if (mysqlConnectionUnavailable(cause)) { invalidateAccess(cause); return; }
      let latest = observed.preferences;
      let preferenceConfirmed = observed.preferenceConfirmed;
      let error = errorMessage(cause, '数据库选择保存失败。');
      if ((cause as ApiError).code === 'connection_query_preferences_revision_conflict') {
        try {
          latest = await client.queryPreferences(connection.id, controller.signal);
          if (!valid(serial) || controller.signal.aborted) return;
          error = '数据库选择已被其他操作修改，已重新读取，请重新选择。';
        } catch (readCause) {
          if (!valid(serial) || controller.signal.aborted) return;
          if (mysqlConnectionUnavailable(readCause)) { invalidateAccess(readCause); return; }
          preferenceConfirmed = false;
          error = `数据库选择存在冲突，重新读取失败：${errorMessage(readCause, '请刷新重试。')}`;
        }
      }
      update({ ...observed, preferences: latest, preferenceError: error, preferenceConfirmed });
    } finally {
      if (requests.current.mutation === controller) requests.current.mutation = undefined;
      if (valid(serial)) setSaving(false);
    }
  }
  function apply(enabledDatabases: string[], currentDatabase: string | null) {
    if (!writable || !current || !valid(requests.current.serial)) return;
    void save(current, enabledDatabases, currentDatabase, requests.current.serial);
  }
  return {
    databases, enabledDatabases: view.enabledDatabases, currentDatabase: view.currentDatabase || '', loading, blocking, saving, writable,
    databaseError: current?.databaseError || '', preferenceError: current?.preferenceError || '',
    accessLost: current?.accessLost ?? false,
    refresh: () => setRefresh(value => value + 1), invalidateAccess,
    enable: (values: string[]) => apply(values, view.currentDatabase && values.includes(view.currentDatabase) ? view.currentDatabase : null),
    select: (value: string) => apply(preferences?.enabledDatabases ?? [], value || null),
  };
}
