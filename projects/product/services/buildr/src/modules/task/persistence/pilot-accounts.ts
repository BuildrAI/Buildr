import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { TeamRunScope } from './team-run-store.ts';

const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1_000;
const passwordOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 192 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const dummyKey = Buffer.alloc(64);

type Account = { id: string; username: string };
type Credentials = Account & { salt: Uint8Array; passwordHash: Uint8Array };

function normalizeUsername(username: string) {
  const value = username.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._@-]{1,127}$/.test(value) ? value : null;
}

function derivePassword(password: string, salt: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, passwordOptions, (error, key) => {
    if (error) reject(error);
    else resolve(key);
  }));
}

function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

/** Used only by the company host. Account provisioning and login rate limits belong to the host. */
export function openPilotAccounts(databasePath: string, now = Date.now) {
  if (process.platform !== 'win32') {
    const descriptor = openSync(databasePath, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const info = fstatSync(descriptor);
      if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
        throw new Error('试点账号数据库必须是当前用户独占的文件。');
      }
    } finally {
      closeSync(descriptor);
    }
  }
  const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true });
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS pilot_accounts (
        id TEXT PRIMARY KEY NOT NULL,
        username TEXT NOT NULL UNIQUE,
        salt BLOB NOT NULL,
        password_hash BLOB NOT NULL,
        disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pilot_sessions (
        token_digest TEXT PRIMARY KEY NOT NULL,
        account_id TEXT NOT NULL REFERENCES pilot_accounts(id),
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS pilot_sessions_expiry ON pilot_sessions (expires_at);
      CREATE TABLE IF NOT EXISTS pilot_project_members (
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES pilot_accounts(id),
        PRIMARY KEY (workspace_id, project_id, account_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pilot_task_owners (
        workspace_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        PRIMARY KEY (workspace_id, project_id, task_id),
        FOREIGN KEY (workspace_id, project_id, account_id)
          REFERENCES pilot_project_members(workspace_id, project_id, account_id) ON DELETE CASCADE
      ) STRICT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    close: () => db.close(),

    async provision(username: string, password: string) {
      const canonical = normalizeUsername(username);
      const length = Buffer.byteLength(password);
      if (!canonical || length < 12 || length > 1024) {
        throw new TypeError('试点账号需要有效用户名和 12 至 1024 字节的密码。');
      }
      const id = randomUUID();
      const salt = randomBytes(16);
      const key = await derivePassword(password, salt);
      try {
        const saved = db.prepare(`
          INSERT INTO pilot_accounts (id, username, salt, password_hash)
          VALUES (?, ?, ?, ?) ON CONFLICT(username) DO NOTHING
          RETURNING id, username
        `).get(id, canonical, salt, key);
        return saved as Account | undefined;
      } finally {
        key.fill(0);
      }
    },

    async login(username: string, password: string) {
      if (Buffer.byteLength(password) > 1024) return undefined;
      const canonical = normalizeUsername(username);
      const account = db.prepare(`
        SELECT id, username, salt, password_hash AS passwordHash
        FROM pilot_accounts WHERE username = ? AND disabled = 0
      `).get(canonical) as Credentials | undefined;
      const key = await derivePassword(password, account?.salt ?? dummySalt);
      const matched = timingSafeEqual(key, account?.passwordHash ?? dummyKey);
      key.fill(0);
      if (!matched || !account) return undefined;

      const token = randomBytes(32).toString('base64url');
      const time = now();
      const expiresAt = time + SESSION_LIFETIME_MS;
      db.prepare('DELETE FROM pilot_sessions WHERE expires_at <= ?').run(time);
      const created = db.prepare(`
        INSERT INTO pilot_sessions (token_digest, account_id, expires_at)
        SELECT ?, id, ? FROM pilot_accounts WHERE id = ? AND disabled = 0
      `).run(tokenDigest(token), expiresAt, account.id);
      if (created.changes !== 1) return undefined;
      return { account: { id: account.id, username: account.username }, token, expiresAt };
    },

    authenticate(token: string) {
      if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return undefined;
      return db.prepare(`
        SELECT pilot_accounts.id, pilot_accounts.username
        FROM pilot_sessions JOIN pilot_accounts ON pilot_accounts.id = pilot_sessions.account_id
        WHERE token_digest = ? AND expires_at > ? AND pilot_accounts.disabled = 0
      `).get(tokenDigest(token), now()) as Account | undefined;
    },

    logout(token: string) {
      if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return;
      db.prepare('DELETE FROM pilot_sessions WHERE token_digest = ?').run(tokenDigest(token));
    },

    grantProjectMembership(scope: Pick<TeamRunScope, 'workspaceId' | 'projectId'>, accountId: string) {
      return db.prepare(`
        INSERT INTO pilot_project_members (workspace_id, project_id, account_id)
        SELECT ?, ?, id FROM pilot_accounts WHERE id = ? AND disabled = 0
        ON CONFLICT DO NOTHING
      `).run(scope.workspaceId, scope.projectId, accountId).changes === 1;
    },

    revokeProjectMembership(scope: Pick<TeamRunScope, 'workspaceId' | 'projectId'>, accountId: string) {
      return db.prepare(`
        DELETE FROM pilot_project_members WHERE workspace_id = ? AND project_id = ? AND account_id = ?
      `).run(scope.workspaceId, scope.projectId, accountId).changes === 1;
    },

    assignTaskOwner(scope: TeamRunScope, accountId: string) {
      return db.prepare(`
        INSERT INTO pilot_task_owners (workspace_id, project_id, task_id, account_id)
        SELECT member.workspace_id, member.project_id, ?, member.account_id
        FROM pilot_project_members AS member
        JOIN pilot_accounts AS account ON account.id = member.account_id AND account.disabled = 0
        WHERE member.workspace_id = ? AND member.project_id = ? AND member.account_id = ?
        ON CONFLICT (workspace_id, project_id, task_id) DO UPDATE SET account_id = excluded.account_id
      `).run(scope.taskId, scope.workspaceId, scope.projectId, accountId).changes === 1;
    },

    taskRole(scope: TeamRunScope, accountId: string) {
      const access = db.prepare(`
        SELECT CASE WHEN owner.account_id IS NULL THEN 'member' ELSE 'owner' END AS role
        FROM pilot_project_members AS member
        JOIN pilot_accounts AS account ON account.id = member.account_id AND account.disabled = 0
        LEFT JOIN pilot_task_owners AS owner ON owner.workspace_id = member.workspace_id
          AND owner.project_id = member.project_id AND owner.account_id = member.account_id AND owner.task_id = ?
        WHERE member.workspace_id = ? AND member.project_id = ? AND member.account_id = ?
      `).get(scope.taskId, scope.workspaceId, scope.projectId, accountId);
      return access?.role as 'member' | 'owner' | undefined;
    },

    disable(accountId: string) {
      return db.prepare('UPDATE pilot_accounts SET disabled = 1 WHERE id = ? AND disabled = 0')
        .run(accountId).changes === 1;
    },
  };
}
