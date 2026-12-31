import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createEffectiveSkillsQuery } from '../../src/modules/agent-assets/application/effective-skills-query.ts';
import {
  AGENT_ASSETS_HTTP_SCHEMAS,
  AGENT_ASSETS_HTTP_VALIDATORS,
} from '../../src/modules/agent-assets/interfaces/http/agent-assets-http-contracts.ts';
import { createAgentAssetsHttpContribution } from '../../src/modules/agent-assets/interfaces/http/agent-assets-http.ts';
import {
  buildSkillProjectionReceipt,
  historicalSkillProjectionOwnershipReceiptTarget,
  renderSkillProjectionReceipt,
  sha256Integrity,
} from '../../src/modules/agent-assets/infrastructure/runtime/skills/projection-files.ts';

function writeManagedSkillWithReceipt(options: {
  targetRoot: string;
  destination: 'workspace' | 'user';
  runtimeRoot: '.agents' | '.claude';
  adapterId: string;
  runtimePath: string;
  skillId: string;
  content: string;
  sourceWorkspaceId?: string;
}) {
  const skillDir = path.join(options.targetRoot, options.runtimeRoot, 'skills', ...options.runtimePath.split('/'));
  fs.mkdirSync(skillDir, { recursive: true });
  const skillFile = path.join(skillDir, 'SKILL.md');
  fs.writeFileSync(skillFile, options.content, 'utf8');
  const receiptFile = historicalSkillProjectionOwnershipReceiptTarget(
    options.targetRoot,
    options.destination,
    options.adapterId,
    options.runtimePath,
  );
  fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
  const integrity = sha256Integrity(Buffer.from(options.content, 'utf8'));
  const receipt = buildSkillProjectionReceipt({
    adapterId: options.adapterId,
    destination: options.destination,
    skillId: options.skillId,
    runtimePath: options.runtimePath,
    sources: [`skills/${options.skillId}/SKILL.md`],
    assetIdentity: options.skillId,
    sourceIdentity: `${options.skillId}@1`,
    sourceWorkspaceId: options.sourceWorkspaceId ?? 'ws-managed',
    sourceDigest: integrity,
    renderDigest: integrity,
    files: [{ path: 'SKILL.md', integrity, executable: false }],
  });
  fs.writeFileSync(receiptFile, renderSkillProjectionReceipt(receipt), 'utf8');
  return skillDir;
}

test('effective-skills query scans workspace & isolated user skills, deduplicates symlinks, and detects external & symlinked skills cleanly', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-effective-skills-'));
  const cleanup = () => fs.rmSync(temp, { recursive: true, force: true });
  try {
    const workspaceRoot = path.join(temp, 'workspace');
    const userHome = path.join(temp, 'user-home');
    const externalSource = path.join(temp, 'external-source');
    fs.mkdirSync(workspaceRoot, { recursive: true });
    fs.mkdirSync(userHome, { recursive: true });
    fs.mkdirSync(path.join(externalSource, 'references'), { recursive: true });

    const managedDir = writeManagedSkillWithReceipt({
      targetRoot: workspaceRoot,
      destination: 'workspace',
      runtimeRoot: '.agents',
      adapterId: 'agents-standard',
      runtimePath: 'managed-skill',
      skillId: 'managed-skill',
      content: '---\nname: managed-skill\ndescription: Workspace managed method\n---\n# Managed Method\nDetails.\n',
      sourceWorkspaceId: 'ws-alpha',
    });

    // Claude symlink pointing to the workspace .agents/skills entry should merge into one record
    fs.mkdirSync(path.join(workspaceRoot, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync(
      path.relative(path.join(workspaceRoot, '.claude', 'skills'), managedDir),
      path.join(workspaceRoot, '.claude', 'skills', 'managed-skill'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    // External symlink skill with extra top-level files that effective query must support safely
    fs.writeFileSync(
      path.join(externalSource, 'SKILL.md'),
      '---\nname: external-helper\ndescription: External linked helper\n---\n# External Helper\nBody\n',
    );
    fs.writeFileSync(path.join(externalSource, 'GUIDE.md'), '# Companion Guide\nExtra top-level file\n');
    fs.writeFileSync(path.join(externalSource, 'references', 'notes.txt'), 'note content\n');
    fs.symlinkSync(
      externalSource,
      path.join(workspaceRoot, '.agents', 'skills', 'external-helper'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    // User-level skill under injected userHome (never real ~)
    const userSkillDir = path.join(userHome, '.agents', 'skills', 'personal-lint');
    fs.mkdirSync(userSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(userSkillDir, 'SKILL.md'),
      '---\nname: personal-lint\ndescription: User personal skill\n---\n# Personal Lint\nBody\n',
    );

    const query = createEffectiveSkillsQuery(
      { readSkillsManifestForWrite: () => [{ id: 'managed-skill' }] },
      { userHome },
    );
    const result = query.listEffectiveSkills(workspaceRoot);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.skills.length, 3);

    const managed = result.skills.find((item) => item.id === 'managed-skill')!;
    assert.equal(managed.scope, 'workspace');
    assert.equal(managed.ownership, 'buildr-managed');
    assert.equal(managed.status, 'normal');
    assert.deepEqual(managed.runtimeRoots, ['.agents/skills', '.claude/skills']);
    assert.equal(managed.registeredInWorkspace, true);
    assert.equal(managed.sourceWorkspaceId, 'ws-alpha');

    const external = result.skills.find((item) => item.id === 'external-helper')!;
    assert.equal(external.scope, 'workspace');
    assert.equal(external.ownership, 'external');
    assert.equal(external.isSymlink, true);
    assert.equal(external.status, 'normal');
    assert.equal(external.registeredInWorkspace, false);

    const userSkill = result.skills.find((item) => item.id === 'personal-lint')!;
    assert.equal(userSkill.scope, 'user');
    assert.equal(userSkill.ownership, 'external');
    assert.equal(userSkill.status, 'normal');

    const detail = query.effectiveSkillDetail(workspaceRoot, external.entryId);
    assert.equal(detail.issue, null);
    assert.deepEqual(
      detail.files.map((file) => file.path).sort(),
      ['GUIDE.md', 'references/notes.txt', 'SKILL.md'].sort(),
    );
    const guide = query.effectiveSkillFile(workspaceRoot, external.entryId, 'GUIDE.md');
    assert.equal(guide.format, 'markdown');
    assert.match(guide.readingContent, /Extra top-level file/);
  } finally {
    cleanup();
  }
});

test('effective-skills query detects local modifications, conflicts, prevents workspace=home self-conflict, and protects paths & read-only boundary', async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-effective-conflicts-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const workspaceRoot = path.join(temp, 'ws');
  const userHome = path.join(temp, 'home');
  const escapeDir = path.join(temp, 'escape');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  fs.mkdirSync(userHome, { recursive: true });
  fs.mkdirSync(escapeDir, { recursive: true });
  fs.writeFileSync(path.join(escapeDir, 'secret.txt'), 'do not leak\n');

  // 1. Modified Buildr-managed skill (unexpected local file)
  const modDir = writeManagedSkillWithReceipt({
    targetRoot: workspaceRoot,
    destination: 'workspace',
    runtimeRoot: '.agents',
    adapterId: 'agents-standard',
    runtimePath: 'mod-skill',
    skillId: 'mod-skill',
    content: '---\nname: mod-skill\ndescription: Managed skill\n---\n# Mod\n',
  });
  fs.writeFileSync(path.join(modDir, 'LOCAL_PATCH.md'), '# patched locally\n');

  // 2. Independent directories in .agents/skills and .claude/skills sharing same id
  const agentsDup = path.join(workspaceRoot, '.agents', 'skills', 'dup-skill');
  const claudeDup = path.join(workspaceRoot, '.claude', 'skills', 'dup-skill');
  fs.mkdirSync(agentsDup, { recursive: true });
  fs.mkdirSync(claudeDup, { recursive: true });
  fs.writeFileSync(path.join(agentsDup, 'SKILL.md'), '---\nname: dup-skill\ndescription: A\n---\n# Dup\nv1\n');
  fs.writeFileSync(path.join(claudeDup, 'SKILL.md'), '---\nname: dup-skill\ndescription: B\n---\n# Dup\nv2\n');

  // 3. Cross-scope conflict: workspace vs user skill with same id
  const wsShared = path.join(workspaceRoot, '.agents', 'skills', 'shared-id');
  const userShared = path.join(userHome, '.agents', 'skills', 'shared-id');
  fs.mkdirSync(wsShared, { recursive: true });
  fs.mkdirSync(userShared, { recursive: true });
  fs.writeFileSync(path.join(wsShared, 'SKILL.md'), '---\nname: shared-id\ndescription: WS\n---\n# Shared\n');
  fs.writeFileSync(path.join(userShared, 'SKILL.md'), '---\nname: shared-id\ndescription: User\n---\n# Shared\n');
  // Add an escaping symlink file inside wsShared to ensure traversal / symlink rejection
  fs.symlinkSync(path.join(escapeDir, 'secret.txt'), path.join(wsShared, 'leak.txt'));

  const openedDirs: string[] = [];
  const query = createEffectiveSkillsQuery(
    { readSkillsManifestForWrite: () => [{ id: 'mod-skill' }] },
    {
      userHome,
      openDirectory: async (target) => {
        openedDirs.push(target);
        return { requested: true as const };
      },
    },
  );

  const list = query.listEffectiveSkills(workspaceRoot);
  const modEntry = list.skills.find((item) => item.id === 'mod-skill')!;
  assert.equal(modEntry.ownership, 'buildr-managed');
  assert.equal(modEntry.status, 'modified');
  assert.match(modEntry.statusReason || '', /本地修改/);

  const dupEntries = list.skills.filter((item) => item.id === 'dup-skill');
  assert.equal(dupEntries.length, 2);
  assert.ok(dupEntries.every((item) => item.status === 'conflict'));

  const sharedEntries = list.skills.filter((item) => item.id === 'shared-id');
  assert.equal(sharedEntries.length, 2);
  assert.ok(sharedEntries.every((item) => item.status === 'conflict'));

  // Traversal & symlink escape must fail closed
  assert.throws(() => query.effectiveSkillFile(workspaceRoot, modEntry.entryId, '../secret.txt'));
  assert.throws(() => query.effectiveSkillFile(workspaceRoot, sharedEntries[0].entryId, 'leak.txt'));

  // workspaceRoot === userHome deduplication prevents self-conflicts
  const sameHomeQuery = createEffectiveSkillsQuery(
    { readSkillsManifestForWrite: () => [] },
    { userHome },
  );
  const userOnlyList = sameHomeQuery.listEffectiveSkills(userHome);
  assert.equal(userOnlyList.skills.length, 1);
  assert.equal(userOnlyList.skills[0].scope, 'workspace');
  assert.equal(userOnlyList.skills[0].status, 'normal');

  // HTTP contract, query parameter checks (?file=), write auth on POST /open, and zero mutations
  const beforeFiles = fs.readdirSync(agentsDup);
  const http = createAgentAssetsHttpContribution({
    listEffectiveSkills: query.listEffectiveSkills,
    effectiveSkillDetail: query.effectiveSkillDetail,
    effectiveSkillFile: query.effectiveSkillFile,
    openEffectiveSkill: query.openEffectiveSkill,
  });

  const validate = (schemaId: string, body: unknown) => {
    const res = AGENT_ASSETS_HTTP_VALIDATORS.validate(schemaId, body);
    assert.equal(res.valid, true, JSON.stringify(res.errors));
  };

  const httpList: any = await http.handle({
    request: { method: 'GET' },
    root: workspaceRoot,
    suffix: '/agent-assets/effective-skills',
    searchParams: new URLSearchParams(),
  });
  assert.equal(httpList.status, 200);
  validate(AGENT_ASSETS_HTTP_SCHEMAS.effectiveSkillsListResponse.$id, httpList.body);

  const targetId = modEntry.entryId;
  const httpDetail: any = await http.handle({
    request: { method: 'GET' },
    root: workspaceRoot,
    suffix: `/agent-assets/effective-skills/${encodeURIComponent(targetId)}`,
    searchParams: new URLSearchParams(),
  });
  assert.equal(httpDetail.status, 200);
  validate(AGENT_ASSETS_HTTP_SCHEMAS.effectiveSkillDetailResponse.$id, httpDetail.body);

  const httpFile: any = await http.handle({
    request: { method: 'GET' },
    root: workspaceRoot,
    suffix: `/agent-assets/effective-skills/${encodeURIComponent(targetId)}/file`,
    searchParams: new URLSearchParams({ file: 'LOCAL_PATCH.md' }),
  });
  assert.equal(httpFile.status, 200);
  assert.match(httpFile.body.content, /patched locally/);
  validate(AGENT_ASSETS_HTTP_SCHEMAS.effectiveSkillFileResponse.$id, httpFile.body);

  await assert.rejects(
    http.handle({
      request: { method: 'GET' },
      root: workspaceRoot,
      suffix: `/agent-assets/effective-skills/${encodeURIComponent(targetId)}/file`,
      searchParams: new URLSearchParams({ path: 'SKILL.md' }),
    }),
    (error: any) => error.code === 'agent_assets_http_request_invalid',
  );

  let writeAuthorized = 0;
  const httpOpen: any = await http.handle({
    request: { method: 'POST' },
    root: workspaceRoot,
    suffix: `/agent-assets/effective-skills/${encodeURIComponent(targetId)}/open`,
    searchParams: new URLSearchParams(),
    authorizeWrite: () => { writeAuthorized++; },
    readJsonBody: async () => ({}),
  });
  assert.equal(httpOpen.status, 200);
  assert.equal(writeAuthorized, 1);
  assert.equal(openedDirs[0], fs.realpathSync(modDir));
  validate(AGENT_ASSETS_HTTP_SCHEMAS.effectiveSkillOpenResponse.$id, httpOpen.body);
  assert.deepEqual(fs.readdirSync(agentsDup), beforeFiles);
});
