import assert from 'node:assert/strict';
import test from 'node:test';
import {
  effectiveSkillOwnershipLabel,
  effectiveSkillScopeLabel,
  effectiveSkillStatusLabel,
  filterEffectiveSkills,
  filterSkills,
  resolveSkillLink,
  skillActionPrompt,
} from '../src/features/agent-assets/skill-presentation.ts';
const skill = { id: 'ux', title: '用户体验', description: '审查流程', sourceLabel: 'Buildr 提供', sourcePath: 'skills/ux', enabled: true };
test('技能搜索覆盖用途且与来源筛选相交', () => {
  assert.equal(filterSkills([skill], '审查', '').length, 1);
  assert.equal(filterSkills([skill], 'UX', 'Buildr 提供').length, 1);
  assert.equal(filterSkills([skill], '', '外部').length, 0);
});
test('资料链接保持技能根边界并支持同级与父级引用', () => {
  assert.equal(resolveSkillLink('SKILL.md', 'references/guide.md'), 'references/guide.md');
  assert.equal(resolveSkillLink('references/guide.md', '../SKILL.md#内容'), 'SKILL.md');
  for (const value of ['../secret.md', '%2e%2e/secret.md', '/etc/passwd', 'file:test', 'a\\b', '%zz']) assert.equal(resolveSkillLink('SKILL.md', value), null);
});
test('维护指令携带工作空间与技能身份，并要求重新核对源和同步', () => {
  const prompt = skillActionPrompt('/workspace/one', 'adjust', '优先三个问题', skill);
  assert.match(prompt, /\/workspace\/one/); assert.match(prompt, /"ux"/); assert.match(prompt, /优先三个问题/); assert.match(prompt, /核对维护归属/); assert.match(prompt, /必要同步/);
  assert.match(skillActionPrompt('/workspace/two', 'add', '/candidate'), /\/candidate/);
});

test('实际生效技能筛选覆盖关键词、生效范围与归属状态', () => {
  const effectiveList = [
    {
      entryId: 'eff-1',
      id: 'managed-one',
      title: '托管技能',
      description: '工作空间受管方法',
      scope: 'workspace',
      primaryRoot: '.agents/skills',
      runtimeRoots: ['.agents/skills', '.claude/skills'],
      runtimePath: 'managed-one',
      locationPath: '/ws/.agents/skills/managed-one',
      resolvedPath: '/ws/.agents/skills/managed-one',
      isSymlink: false,
      ownership: 'buildr-managed',
      status: 'normal',
      statusReason: null,
      registeredInWorkspace: true,
      contentIssue: null,
      digest: 'sha256-a',
      sourceWorkspaceId: 'ws-1',
    },
    {
      entryId: 'eff-2',
      id: 'user-ext',
      title: '用户外部技能',
      description: '用户个人工具',
      scope: 'user',
      primaryRoot: '.claude/skills',
      runtimeRoots: ['.claude/skills'],
      runtimePath: 'user-ext',
      locationPath: '/home/.claude/skills/user-ext',
      resolvedPath: '/external/user-ext',
      isSymlink: true,
      ownership: 'external',
      status: 'conflict',
      statusReason: '存在同名冲突',
      registeredInWorkspace: false,
      contentIssue: null,
      digest: 'sha256-b',
      sourceWorkspaceId: null,
    },
    {
      entryId: 'eff-3',
      id: 'managed-mod',
      title: '本地已改技能',
      description: '本地存在补充修改',
      scope: 'workspace',
      primaryRoot: '.agents/skills',
      runtimeRoots: ['.agents/skills'],
      runtimePath: 'managed-mod',
      locationPath: '/ws/.agents/skills/managed-mod',
      resolvedPath: '/ws/.agents/skills/managed-mod',
      isSymlink: false,
      ownership: 'buildr-managed',
      status: 'modified',
      statusReason: '本地修改',
      registeredInWorkspace: true,
      contentIssue: null,
      digest: 'sha256-c',
      sourceWorkspaceId: 'ws-1',
    },
  ];

  assert.equal(effectiveSkillScopeLabel('workspace'), '当前工作空间');
  assert.equal(effectiveSkillScopeLabel('user'), '用户目录 (~)');
  assert.equal(effectiveSkillOwnershipLabel('buildr-managed'), 'Buildr 托管');
  assert.equal(effectiveSkillStatusLabel('conflict'), '同名冲突');
  assert.equal(filterEffectiveSkills(effectiveList, '', '', '').length, 3);
  assert.equal(filterEffectiveSkills(effectiveList, '', 'user', '').length, 1);
  assert.equal(filterEffectiveSkills(effectiveList, '', 'workspace', 'modified').map(s => s.id).join(','), 'managed-mod');
  assert.equal(filterEffectiveSkills(effectiveList, '', '', 'external').map(s => s.id).join(','), 'user-ext');
  assert.equal(filterEffectiveSkills(effectiveList, '/external/', '', 'conflict').length, 0);
  assert.equal(filterEffectiveSkills(effectiveList, '/home/.claude', '', 'conflict').length, 1);
});
