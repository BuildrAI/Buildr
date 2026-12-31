import { execFileSync } from 'node:child_process';
import { sign, verify } from 'node:crypto';

const repo = 'BuildrAI/Buildr';
const ledger = 'skills/buildr-release/scripts/harness-release-admissions.json';
export const key = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAmtiGzV7e2qAImGmD7K1nyMlzNBNH0g+b8TfieSBDqig=
-----END PUBLIC KEY-----`;
const schema = 'buildr.desktop-admission/v1';
type Run = (cmd: string, args: string[]) => string;
export type Evidence = {
  version: string;
  commit: string;
  hashes: string[];
  payload: string;
};
const check = (ok: unknown, reason: string) => {
  if (!ok) throw Error(`桌面主线采用：${reason}`);
};
const sha = (v: string) => /^[a-f0-9]{40}$/.test(v);

function statement(source: Evidence, base: string) {
  check(
    sha(base) &&
      sha(source.commit) &&
      /^\d+\.\d+\.\d+$/.test(source.version) &&
      source.hashes.length === 3 &&
      source.hashes.every((v) => /^[a-f0-9]{64}$/.test(v)) &&
      /^sha256-[a-f0-9]{64}$/.test(source.payload),
    '声明字段无效',
  );
  return JSON.stringify({
    schema,
    repo,
    base,
    version: source.version,
    commit: source.commit,
    hashes: source.hashes,
    payload: source.payload,
  });
}

export function admissionBody(source: Evidence, base: string, privateKey: Buffer, publicKey = key) {
  const data = Buffer.from(statement(source, base));
  const signature = sign(null, data, privateKey);
  check(verify(null, data, publicKey, signature), '签名身份不符');
  return `${data.toString()}\n${signature.toString('base64')}`;
}

// Compare complete trees including modes. Only the main-owned, non-package ledger may differ.
function assertTree(run: Run, base: string, commit: string, tree: string) {
  check(sha(tree), '合并树无效');
  const git = (...args: string[]) => run('git', args);
  git('diff', '--exit-code', '--no-ext-diff', '--no-textconv', commit, tree, '--', `:(exclude)${ledger}`);
  git('diff', '--exit-code', '--no-ext-diff', '--no-textconv', base, tree, '--', ledger);
}

export function verifyDesktopPR(pr: any, run: Run, expected?: Evidence, publicKey = key) {
  const base = pr.base.sha,
    head = pr.head.sha;
  check(
    pr.base.repo.full_name === repo &&
      pr.head.repo.full_name === repo &&
      pr.base.ref === 'main' &&
      sha(head) &&
      sha(base),
    'PR 来源不符',
  );
  const [line, sig, ...extra] = pr.body.trim().split(/\r?\n/);
  const source = JSON.parse(line);
  const commit = source.commit;
  check(
    !extra.length &&
      statement(expected ?? source, base) === line &&
      verify(null, Buffer.from(line), publicKey, Buffer.from(sig, 'base64')),
    '声明签名、基点或原包不匹配',
  );
  check(pr.head.ref === `release/desktop-v${source.version}-${commit}`, '冻结提交不匹配');
  const git = (...args: string[]) => run('git', args);
  check(git('rev-parse', 'HEAD') === (expected ? commit : head), '检出不匹配');
  if (head === commit) git('merge-base', '--is-ancestor', base, commit);
  else check(git('show', '-s', '--format=%P', head) === `${commit} ${base}`, '集成提交父级不匹配');
  assertTree(run, base, commit, head);
  git('merge-base', '--is-ancestor', commit, 'refs/remotes/origin/dev');
  check(
    JSON.parse(git('show', `${commit}:projects/product/services/buildr-desktop/package.json`)).version ===
      source.version,
    '版本不符',
  );
  if (!expected) {
    check(git('rev-parse', 'refs/remotes/origin/main') === base, '基点已变化');
  } else {
    const merged = pr.merge_commit_sha;
    check(
      pr.merged === true &&
        sha(merged) &&
        git('rev-parse', `${merged}^1`) === base &&
        git('rev-parse', `${merged}^2`) === head,
      '未按冻结基点合并',
    );
    assertTree(run, base, commit, merged);
    check(git('ls-remote', 'origin', 'refs/heads/main') === `${merged}\trefs/heads/main`, '远端 main 已变化');
  }
  return { status: 'passed', commit, base };
}

export function checkDesktopEvent(event: any, repository: string, cwd: string) {
  check(repository === repo, '仓库不符');
  return verifyDesktopPR(event.pull_request, (cmd, args) =>
    execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim(),
  );
}

export function requireAdoption(run: Run, source: Evidence, number: string, publicKey = key) {
  check(/^[1-9]\d*$/.test(number), '须指定已合并的发布 PR 编号');
  const pr = JSON.parse(run('gh', ['api', '--hostname', 'github.com', `repos/${repo}/pulls/${number}`]));
  check(String(pr.number) === number, 'PR 编号不符');
  verifyDesktopPR(pr, run, source, publicKey);
}
