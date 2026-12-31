import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { isFinderMetadata } from '../../../infrastructure/filesystem/finder-metadata.ts';
import { normalizeFilesystemPath, sameFilesystemPath } from '../../../infrastructure/filesystem/filesystem-path-identity.ts';
import { openDirectory } from '../../../infrastructure/filesystem/open-directory.ts';
import {
  listSkillProjectionOwnershipReceipts,
  runtimeFileMatches,
} from '../infrastructure/runtime/skills/projection-files.ts';
import {
  listSkillFiles,
  readSkillText,
  skillContentError,
  skillHeading,
  skillReadingBody,
  skillReadMessage,
} from '../persistence/skill-content-repository.ts';

export type EffectiveSkillScope = 'workspace' | 'user';
export type EffectiveSkillRoot = '.agents/skills' | '.claude/skills';
export type EffectiveSkillOwnership = 'buildr-managed' | 'external';
export type EffectiveSkillStatus = 'normal' | 'modified' | 'conflict';

export type EffectiveSkillSummary = {
  entryId: string;
  id: string;
  title: string;
  description: string;
  scope: EffectiveSkillScope;
  primaryRoot: EffectiveSkillRoot;
  runtimeRoots: EffectiveSkillRoot[];
  runtimePath: string;
  locationPath: string;
  resolvedPath: string;
  isSymlink: boolean;
  ownership: EffectiveSkillOwnership;
  status: EffectiveSkillStatus;
  statusReason: string | null;
  registeredInWorkspace: boolean;
  contentIssue: string | null;
  digest: string | null;
  sourceWorkspaceId: string | null;
};

type Dependencies = {
  readSkillsManifestForWrite(root: string): any[];
};

type Options = {
  userHome?: string;
  openDirectory?: typeof openDirectory;
};

type DiscoveredSkill = {
  entryId: string;
  id: string;
  title: string;
  description: string;
  scope: EffectiveSkillScope;
  primaryRoot: EffectiveSkillRoot;
  runtimeRoots: EffectiveSkillRoot[];
  runtimePath: string;
  locationPath: string;
  resolvedPath: string;
  isSymlink: boolean;
  contentIssue: string | null;
  digest: string | null;
  receipt: any | null;
};

const MAX_SCAN_DEPTH = 6;
const MAX_ROOT_ENTRIES = 200;
const SCOPE_ROOTS: ReadonlyArray<{ relativeRoot: '.agents' | '.claude'; displayRoot: EffectiveSkillRoot; adapterId: string }> = [
  { relativeRoot: '.agents', displayRoot: '.agents/skills', adapterId: 'agents-standard' },
  { relativeRoot: '.claude', displayRoot: '.claude/skills', adapterId: 'claude-code' },
];

function effectiveEntryId(scope: EffectiveSkillScope, primaryRoot: EffectiveSkillRoot, runtimePath: string): string {
  const hash = crypto.createHash('sha256').update(JSON.stringify([scope, primaryRoot, runtimePath])).digest('hex').slice(0, 24);
  return `eff-${hash}`;
}

function parseSkillMetadata(content: string, fallbackId: string): { id: string; title: string; description: string; issue: string | null } {
  const normalized = content.replace(/^\uFEFF/, '');
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  let id = fallbackId;
  let description = '';
  let issue: string | null = null;
  if (match) {
    try {
      const parsed = YAML.parse(match[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof (parsed as { name?: unknown }).name === 'string' && (parsed as { name: string }).name.trim()) {
          id = (parsed as { name: string }).name.trim();
        } else {
          issue = 'SKILL.md frontmatter 缺少 name 字段，已按目录名展示。';
        }
        if (typeof (parsed as { description?: unknown }).description === 'string') {
          description = (parsed as { description: string }).description.trim();
        }
      }
    } catch {
      issue = 'SKILL.md frontmatter YAML 解析失败，已按目录名展示。';
    }
  } else {
    issue = 'SKILL.md 缺少 YAML frontmatter，已按目录名展示。';
  }
  const title = skillHeading(normalized) || id;
  return { id, title, description, issue };
}

function hasUnexpectedOrMissingReceiptFiles(targetDir: string, receipt: any): boolean {
  const files = Array.isArray(receipt?.files) ? receipt.files : [];
  if (files.some((file: any) => !runtimeFileMatches(path.join(targetDir, ...String(file.path).split('/')), file.integrity, file.executable))) {
    return true;
  }
  const expected = new Set(files.map((file: any) => String(file.path)));
  const walk = (directory: string, prefix: string): boolean => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { return true; }
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      let stat: fs.Stats;
      try { stat = fs.lstatSync(fullPath); } catch { return true; }
      if (isFinderMetadata(entry.name, stat)) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (stat.isSymbolicLink()) return true;
      if (stat.isDirectory()) {
        if (walk(fullPath, rel)) return true;
      } else if (stat.isFile()) {
        if (!expected.has(rel)) return true;
      } else {
        return true;
      }
    }
    return false;
  };
  return walk(targetDir, '');
}

function resolveUserHome(explicit?: string): string | null {
  const configured = explicit?.trim() || process.env.BUILDR_HOST_HOME?.trim() || os.homedir();
  return configured ? path.resolve(configured) : null;
}

export function createEffectiveSkillsQuery(dependencies: Dependencies, options: Options = {}) {
  const open = options.openDirectory ?? openDirectory;

  function scanEffectiveSkills(workspaceRoot: string): {
    skills: EffectiveSkillSummary[];
    resolvedPaths: Map<string, string>;
    diagnostics: string[];
    observedAt: string;
  } {
    const diagnostics: string[] = [];
    const discovered: DiscoveredSkill[] = [];
    const resolvedPaths = new Map<string, string>();
    const registeredIds = new Set<string>();

    try {
      const manifestEntries = dependencies.readSkillsManifestForWrite(workspaceRoot);
      for (const entry of manifestEntries) {
        if (typeof entry?.id === 'string' && entry.id) registeredIds.add(entry.id);
      }
    } catch (error) {
      diagnostics.push(`未能读取工作空间技能清单：${error instanceof Error ? error.message : String(error)}`);
    }

    let resolvedWorkspaceRoot: string | null = null;
    try {
      resolvedWorkspaceRoot = fs.realpathSync(workspaceRoot);
    } catch (error) {
      diagnostics.push(`工作空间目录当前不可读取：${error instanceof Error ? error.message : String(error)}`);
    }

    const userHome = resolveUserHome(options.userHome);
    const sameAsWorkspaceHome = Boolean(resolvedWorkspaceRoot && userHome && sameFilesystemPath(resolvedWorkspaceRoot, userHome));
    const scopeBases: Array<{ scope: EffectiveSkillScope; targetRoot: string | null }> = [
      { scope: 'workspace', targetRoot: resolvedWorkspaceRoot },
      ...(sameAsWorkspaceHome ? [] : [{ scope: 'user' as const, targetRoot: userHome }]),
    ];

    for (const { scope, targetRoot } of scopeBases) {
      if (!targetRoot) continue;
      const targetStat = fs.statSync(targetRoot, { throwIfNoEntry: false });
      if (!targetStat || !targetStat.isDirectory()) {
        if (scope === 'workspace') diagnostics.push(`工作空间根目录不可用：${targetRoot}`);
        continue;
      }

      const agentsEntriesByRealPath: DiscoveredSkill[] = [];

      for (const { relativeRoot, displayRoot, adapterId } of SCOPE_ROOTS) {
        const skillsRoot = path.join(targetRoot, relativeRoot, 'skills');
        const skillsRootLstat = fs.lstatSync(skillsRoot, { throwIfNoEntry: false });
        if (!skillsRootLstat) continue;
        let resolvedSkillsRoot: string;
        try {
          resolvedSkillsRoot = fs.realpathSync(skillsRoot);
          if (!fs.statSync(resolvedSkillsRoot).isDirectory()) {
            diagnostics.push(`${displayRoot}（${scope}）不是有效目录，已跳过。`);
            continue;
          }
        } catch (error) {
          diagnostics.push(`读取 ${displayRoot}（${scope}）失败：${error instanceof Error ? error.message : String(error)}`);
          continue;
        }

        const receipts: any[] = [];
        try {
          receipts.push(...listSkillProjectionOwnershipReceipts({
            targetRoot,
            runtimeRoot: relativeRoot,
            destination: scope,
            adapterId,
          }));
        } catch (error) {
          diagnostics.push(`读取 ${displayRoot}（${scope}）投射回执异常：${error instanceof Error ? error.message : String(error)}`);
        }

        let visited = 0;
        let truncated = false;
        const visitedRealDirs = new Set<string>();

        const walk = (currentDir: string, currentRel: string, depth: number) => {
          if (depth > MAX_SCAN_DEPTH || truncated) {
            if (depth > MAX_SCAN_DEPTH) truncated = true;
            return;
          }
          let names: string[];
          try {
            names = fs.readdirSync(currentDir).sort();
          } catch (error) {
            diagnostics.push(`读取目录 ${currentDir} 失败：${error instanceof Error ? error.message : String(error)}`);
            return;
          }

          for (const name of names) {
            if (++visited > MAX_ROOT_ENTRIES) {
              truncated = true;
              break;
            }
            if (name.startsWith('.') || name === 'node_modules') continue;
            const entryPath = path.join(currentDir, name);
            const rel = currentRel ? `${currentRel}/${name}` : name;
            let entryLstat: fs.Stats;
            try { entryLstat = fs.lstatSync(entryPath); } catch { continue; }
            const isSymlink = entryLstat.isSymbolicLink();
            if (!isSymlink && !entryLstat.isDirectory()) continue;

            let realDir: string;
            try {
              realDir = fs.realpathSync(entryPath);
              if (!fs.statSync(realDir).isDirectory()) continue;
            } catch {
              diagnostics.push(`技能入口 ${entryPath} 指向无效或不可读取的目录，已跳过。`);
              continue;
            }

            const skillFileStat = fs.statSync(path.join(realDir, 'SKILL.md'), { throwIfNoEntry: false });
            if (skillFileStat) {
              if (!skillFileStat.isFile()) {
                diagnostics.push(`技能入口 ${entryPath}/SKILL.md 不是普通文件，已跳过。`);
                continue;
              }
              if (displayRoot === '.claude/skills' && isSymlink) {
                const matched = agentsEntriesByRealPath.find((item) => sameFilesystemPath(item.resolvedPath, realDir));
                if (matched) {
                  if (!matched.runtimeRoots.includes('.claude/skills')) matched.runtimeRoots.push('.claude/skills');
                  continue;
                }
              }

              const fallbackId = path.posix.basename(rel);
              let title = fallbackId;
              let id = fallbackId;
              let description = '';
              let contentIssue: string | null = null;
              let digest: string | null = null;
              try {
                const text = readSkillText(realDir, 'SKILL.md');
                digest = text.digest;
                const parsed = parseSkillMetadata(text.content, fallbackId);
                id = parsed.id;
                title = parsed.title;
                description = parsed.description;
                contentIssue = parsed.issue;
              } catch (error) {
                contentIssue = skillReadMessage(error);
              }

              const matchedReceipt = receipts.find((item) => {
                if (isSymlink) return false;
                return normalizeFilesystemPath(item.targetDir) === normalizeFilesystemPath(entryPath)
                  || sameFilesystemPath(item.targetDir, entryPath);
              })?.receipt ?? null;

              const record: DiscoveredSkill = {
                entryId: effectiveEntryId(scope, displayRoot, rel),
                id,
                title,
                description,
                scope,
                primaryRoot: displayRoot,
                runtimeRoots: [displayRoot],
                runtimePath: rel,
                locationPath: entryPath,
                resolvedPath: realDir,
                isSymlink,
                contentIssue,
                digest,
                receipt: matchedReceipt,
              };
              discovered.push(record);
              resolvedPaths.set(record.entryId, realDir);
              if (displayRoot === '.agents/skills') agentsEntriesByRealPath.push(record);
              continue;
            }

            if (!isSymlink) {
              const normalizedReal = normalizeFilesystemPath(realDir);
              if (visitedRealDirs.has(normalizedReal)) continue;
              visitedRealDirs.add(normalizedReal);
              walk(entryPath, rel, depth + 1);
            }
          }
        };

        walk(skillsRoot, '', 0);
        if (truncated) {
          diagnostics.push(`${displayRoot}（${scope}）目录条目过多，已按安全上限（${MAX_ROOT_ENTRIES}）截断展示。`);
        }
      }
    }

    const bySkillId = new Map<string, DiscoveredSkill[]>();
    for (const item of discovered) {
      const list = bySkillId.get(item.id) || [];
      list.push(item);
      bySkillId.set(item.id, list);
    }

    const skills: EffectiveSkillSummary[] = discovered.map((item) => {
      const peers = (bySkillId.get(item.id) || []).filter((other) => other.entryId !== item.entryId);
      const ownership: EffectiveSkillOwnership = item.receipt ? 'buildr-managed' : 'external';
      const modified = item.receipt ? hasUnexpectedOrMissingReceiptFiles(item.locationPath, item.receipt) : false;
      const receiptIdConflict = Boolean(item.receipt && item.receipt.skillId && item.receipt.skillId !== item.id);

      let status: EffectiveSkillStatus = 'normal';
      let statusReason: string | null = null;

      if (receiptIdConflict) {
        status = 'conflict';
        statusReason = `投射回执标识（${item.receipt.skillId}）与 SKILL.md 声明（${item.id}）不一致。`;
      } else if (peers.length > 0) {
        status = 'conflict';
        const peerDescriptions = peers.map((peer) => {
          const peerScopeLabel = peer.scope === 'workspace' ? '工作空间' : '用户级';
          const contentRelation = item.digest && peer.digest
            ? (item.digest === peer.digest ? '内容一致（重复生效）' : '内容或版本不同')
            : '存在同名技能';
          return `与${peerScopeLabel} ${peer.primaryRoot}/${peer.runtimePath} ${contentRelation}`;
        });
        statusReason = peerDescriptions.join('；') + '。';
      } else if (modified) {
        status = 'modified';
        statusReason = '受管目录中的文件或权限与 Buildr 投射回执不一致，存在本地修改。';
      }

      return {
        entryId: item.entryId,
        id: item.id,
        title: item.title,
        description: item.description,
        scope: item.scope,
        primaryRoot: item.primaryRoot,
        runtimeRoots: item.runtimeRoots,
        runtimePath: item.runtimePath,
        locationPath: item.locationPath,
        resolvedPath: item.resolvedPath,
        isSymlink: item.isSymlink,
        ownership,
        status,
        statusReason,
        registeredInWorkspace: registeredIds.has(item.id),
        contentIssue: item.contentIssue,
        digest: item.digest,
        sourceWorkspaceId: item.receipt?.sourceWorkspaceId || null,
      };
    });

    skills.sort((left, right) => {
      const scopeOrder = (value: EffectiveSkillScope) => (value === 'workspace' ? 0 : 1);
      return scopeOrder(left.scope) - scopeOrder(right.scope)
        || left.id.localeCompare(right.id)
        || left.primaryRoot.localeCompare(right.primaryRoot)
        || left.runtimePath.localeCompare(right.runtimePath);
    });

    return {
      skills,
      resolvedPaths,
      diagnostics: [...new Set(diagnostics)],
      observedAt: new Date().toISOString(),
    };
  }

  function findEffectiveSkill(workspaceRoot: string, entryId: string) {
    const scanned = scanEffectiveSkills(workspaceRoot);
    const skill = scanned.skills.find((item) => item.entryId === entryId);
    const resolvedPath = scanned.resolvedPaths.get(entryId);
    if (!skill || !resolvedPath) {
      throw Object.assign(skillContentError('当前环境中未找到该实际生效技能，请刷新后重试。', 404), { code: 'effective_skill_not_found' });
    }
    return { skill, resolvedPath };
  }

  return Object.freeze({
    listEffectiveSkills(root: string) {
      const { skills, diagnostics, observedAt } = scanEffectiveSkills(root);
      return { skills, diagnostics, observedAt };
    },
    effectiveSkillDetail(root: string, entryId: string) {
      const { skill, resolvedPath } = findEffectiveSkill(root, entryId);
      try {
        return { skill, ...listSkillFiles(resolvedPath), issue: skill.contentIssue };
      } catch (error) {
        return { skill, files: [], truncated: false, issue: skillReadMessage(error) };
      }
    },
    effectiveSkillFile(root: string, entryId: string, file: string) {
      const { resolvedPath } = findEffectiveSkill(root, entryId);
      try {
        const result = readSkillText(resolvedPath, file);
        return {
          ...result,
          readingContent: result.format === 'markdown' ? skillReadingBody(result.content) : result.content,
        };
      } catch (error) {
        throw skillContentError(skillReadMessage(error), (error as { status?: number }).status || 400);
      }
    },
    async openEffectiveSkill(root: string, entryId: string) {
      const { resolvedPath } = findEffectiveSkill(root, entryId);
      const stat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
      if (!stat || !stat.isDirectory()) {
        throw skillContentError('该技能所在目录当前不存在，请刷新后重试。', 404);
      }
      return open(resolvedPath);
    },
  });
}
