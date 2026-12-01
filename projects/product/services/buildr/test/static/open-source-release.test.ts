import { PUBLISHER_PAIR_DIAGNOSIS_SCOPE } from '../verification/release/package-pair-publisher-diagnosis.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

import {
  inspectCandidateFile,
  inspectPackageMetadata,
  inspectPackageVersionConsistency,
  inspectTarballFiles,
} from '../verification/release/open-source-candidate.ts';
import { resolveReleaseContract } from '../../../../../../skills/buildr-release/scripts/release-contract.ts';
import { extractReleaseNotes } from '../../../../../../skills/buildr-release/scripts/release-notes.ts';
import { releasePublicationRepositoryRoot } from '../../../../../../skills/buildr-release/scripts/release-publication.ts';
import { ensureGitHubRelease } from '../../../../../../skills/buildr-release/scripts/github-release-ensure.ts';
import {
  assertRegistryArtifact,
  assertRegistryTagTransition,
  confirmRegistryRelease,
  registryDistTagsState,
  registryVersionState,
  waitForRegistryRelease,
} from '../../../../../../skills/buildr-release/scripts/registry-version-state.ts';
import { cleanupPackageConsumptionRoot, resolvePackageConsumptionSource } from '../verification/release/package-consumption.ts';

const serviceRoot: any = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workspaceRoot: any = path.resolve(serviceRoot, '../../../..');

function tagSnapshot(latest: any, next: any): any  {
  return {
    schemaVersion: 'buildr.registry-dist-tags/v1',
    package: '@buildr-ai/buildr',
    tags: { latest, next },
    registry: 'https://registry.npmjs.org/',
  };
}

test('open-source candidate content rules block secrets without echoing values', () => {
  const secret: any = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
  const findings: any = inspectCandidateFile('fixture.txt', secret);
  assert.equal(findings[0].rule, 'secret.private-key');
  assert.equal(JSON.stringify(findings).includes(secret), false);
  assert.equal(inspectCandidateFile('README.md', 'https://github.com/BuildrAI/Buildr').length, 0);
  assert.equal(inspectCandidateFile('fixture.md', 'buildr@example.com').length, 0);
  assert.equal(inspectCandidateFile('fixture.md', 'fixture@example.invalid').length, 0);
  assert.equal(inspectCandidateFile('fixture.md', ['person', 'private.invalid'].join('@'))[0].rule, 'private.email-address');
  assert.equal(inspectCandidateFile('fixture.md', ['person', 'private.test'].join('@'))[0].rule, 'private.email-address');
});

test('open-source metadata and tarball contracts enforce public identity and inventory', () => {
  const valid: any = {
    name: '@buildr-ai/buildr',
    bin: { buildr: 'bin/buildr.mjs' },
    repository: { url: 'git+https://github.com/BuildrAI/Buildr.git', directory: 'projects/product/services/buildr' },
    homepage: 'https://github.com/BuildrAI/Buildr#readme',
    bugs: { url: 'https://github.com/BuildrAI/Buildr/issues' },
    publishConfig: { access: 'public', registry: 'https://registry.npmjs.org/' },
  };
  assert.deepEqual(inspectPackageMetadata(valid), []);
  assert.equal(inspectPackageMetadata({ ...valid, name: '@wrong/buildr' })[0].rule, 'package.identity');
  const files: any = [
    'LICENSE',
    'README.md',
    'package.json',
    'bin/buildr.mjs',
    'application-payload.json',
    'installation-origin.json',
    'runtime/buildr.cjs',
    'payload/product/resources/manifest.yml',
    'payload/product/web-dist/index.html',
  ].map((path: any) => ({ path }));
  assert.deepEqual(inspectTarballFiles(files), []);
  assert.equal(inspectTarballFiles([...files, { path: 'openspec/spec.md' }]).at(-1).rule, 'tarball.forbidden');
  assert.equal(inspectTarballFiles([...files, { path: 'src/application/self-bootstrap-closeout/self-bootstrap-closeout.mjs' }]).at(-1).rule, 'tarball.self-bootstrap-runner');
});

test('package and lockfile versions remain identical', () => {
  const metadata: any = { version: '0.1.0-rc.5' };
  const lockfile: any = { version: '0.1.0-rc.5', packages: { '': { version: '0.1.0-rc.5' } } };
  assert.deepEqual(inspectPackageVersionConsistency(metadata, lockfile), []);
  assert.equal(inspectPackageVersionConsistency(metadata, { ...lockfile, version: '0.1.0-rc.3' })[0].rule, 'package.version-lock');
  assert.equal(inspectPackageVersionConsistency(metadata, { ...lockfile, packages: { '': { version: '0.1.0-rc.3' } } })[0].rule, 'package.root-version-lock');
});

test('official registry version check distinguishes published, absent, and unavailable states', async () => {
  const published: any = await registryVersionState('@buildr-ai/buildr', '0.1.0-rc.1', async () => ({
    status: 200,
    async json(): Promise<any>  {
      return {
        name: '@buildr-ai/buildr',
        version: '0.1.0-rc.1',
        dist: { integrity: 'sha512-fixture', shasum: 'fixture-sha1', tarball: 'https://registry.npmjs.org/package.tgz' },
      };
    },
  }));
  assert.equal(published.published, true);
  assert.equal(published.integrity, 'sha512-fixture');
  const absent: any = await registryVersionState('@buildr-ai/buildr', '0.1.0-rc.1', async () => ({ status: 404 }));
  assert.equal(absent.published, false);
  await assert.rejects(
    registryVersionState('@buildr-ai/buildr', '0.1.0-rc.1', async () => ({ status: 503 })),
    /HTTP 503/,
  );
});

test('official registry recovery compares artifact integrity and both dist-tags', async () => {
  const responses: any[] = [
    {
      status: 200,
      async json(): Promise<any>  {
        return { name: '@buildr-ai/buildr', version: '0.1.0-rc.8', dist: { integrity: 'sha512-same' } };
      },
    },
    {
      status: 200,
      async json(): Promise<any>  {
        return { 'dist-tags': { latest: '0.1.0-rc.1', next: '0.1.0-rc.8' } };
      },
    },
  ];
  const state: any = await confirmRegistryRelease({
    packageName: '@buildr-ai/buildr',
    version: '0.1.0-rc.8',
    npmTag: 'next',
    integrity: 'sha512-same',
    beforeTags: tagSnapshot('0.1.0-rc.1', '0.1.0-rc.7'),
    fetchImpl: async () => responses.shift(),
  });
  assert.equal(state.taggedVersion, '0.1.0-rc.8');
  assert.throws(
    () => assertRegistryArtifact({
      package: '@buildr-ai/buildr', version: '0.1.0-rc.8', published: true, integrity: 'sha512-other',
    }, {
      packageName: '@buildr-ai/buildr', version: '0.1.0-rc.8', integrity: 'sha512-same',
    }),
    /integrity mismatch/,
  );
});

test('official registry confirmation retries only within a bounded window', async () => {
  let attempts: any = 0;
  const state: any = await waitForRegistryRelease({
    packageName: '@buildr-ai/buildr', version: '0.1.0-rc.8', npmTag: 'next', integrity: 'sha512-same',
    beforeTags: tagSnapshot('0.1.0-rc.1', '0.1.0-rc.7'),
  }, {
    attempts: 2,
    delayMs: 0,
    sleep: async () => {},
    fetchImpl: async (url: any) => {
      if (new URL(url).pathname.endsWith('/0.1.0-rc.8')) {
        attempts += 1;
        if (attempts === 1) return { status: 404 };
        return {
          status: 200,
          async json(): Promise<any>  {
            return { name: '@buildr-ai/buildr', version: '0.1.0-rc.8', dist: { integrity: 'sha512-same' } };
          },
        };
      }
      return { status: 200, async json(): Promise<any>  { return { 'dist-tags': { latest: '0.1.0-rc.1', next: '0.1.0-rc.8' } }; } };
    },
  });
  assert.equal(attempts, 2);
  assert.equal(state.published, true);
});

test('release tag transition only advances the selected GA or RC tag', async () => {
  const observed: any = await registryDistTagsState('@buildr-ai/buildr', async () => ({
    status: 200,
    async json(): Promise<any>  { return { 'dist-tags': { latest: '0.1.0', next: '0.2.0-rc.1' } }; },
  }));
  assert.deepEqual(observed.tags, { latest: '0.1.0', next: '0.2.0-rc.1' });

  assert.deepEqual(assertRegistryTagTransition({
    packageName: '@buildr-ai/buildr', version: '0.1.0-rc.13', npmTag: 'next',
    before: tagSnapshot('0.1.0-rc.1', '0.1.0-rc.12'),
    after: tagSnapshot('0.1.0-rc.1', '0.1.0-rc.13'),
  }), {
    targetTag: 'next', targetVersion: '0.1.0-rc.13', unchangedTag: 'latest', unchangedVersion: '0.1.0-rc.1',
  });
  assert.deepEqual(assertRegistryTagTransition({
    packageName: '@buildr-ai/buildr', version: '0.1.0', npmTag: 'latest',
    before: tagSnapshot('0.1.0-rc.1', '0.1.0-rc.13'),
    after: tagSnapshot('0.1.0', '0.1.0-rc.13'),
  }).unchangedTag, 'next');
  assert.throws(() => assertRegistryTagTransition({
    packageName: '@buildr-ai/buildr', version: '0.1.0', npmTag: 'next',
    before: tagSnapshot(null, '0.1.0-rc.13'), after: tagSnapshot(null, '0.1.0'),
  }), /must publish to latest/);
  assert.throws(() => assertRegistryTagTransition({
    packageName: '@buildr-ai/buildr', version: '0.1.0-rc.13', npmTag: 'next',
    before: tagSnapshot('0.1.0-rc.1', '0.1.0-rc.12'),
    after: tagSnapshot('0.1.0-rc.2', '0.1.0-rc.13'),
  }), /non-target dist-tag latest changed/);
  assert.throws(() => assertRegistryTagTransition({
    packageName: '@buildr-ai/buildr', version: '0.1.0-rc.13', npmTag: 'next',
    before: tagSnapshot('0.1.0', '0.1.0'), after: tagSnapshot('0.1.0', '0.1.0-rc.13'),
  }), /next points to stable version/);
});

test('release smoke selects one explicit immutable source', () => {
  assert.deepEqual(resolvePackageConsumptionSource({ BUILDR_RELEASE_PACKAGE_SPEC: '@buildr-ai/buildr@0.1.0-rc.8' }), {
    kind: 'official-registry',
    installTarget: '@buildr-ai/buildr@0.1.0-rc.8',
    expectedName: '@buildr-ai/buildr',
    expectedVersion: '0.1.0-rc.8',
    offline: false,
  });
  assert.throws(
    () => resolvePackageConsumptionSource({
      BUILDR_RELEASE_PACKAGE_SPEC: '@buildr-ai/buildr@0.1.0-rc.8',
      BUILDR_RELEASE_ARTIFACT_MANIFEST: '/tmp/release-artifact.json',
    }),
    /exactly one explicit package source/,
  );
  assert.throws(
    () => resolvePackageConsumptionSource({ BUILDR_RELEASE_PACKAGE_SPEC: '@buildr-ai/buildr@next' }),
    /requires exact/,
  );
});

test('release smoke cleanup reports retained temporary roots without masking verification', () => {
  const cleanupError: any = Object.assign(new Error('locked'), { code: 'EPERM' });
  const warnings: any[] = [];
  const retained: any = cleanupPackageConsumptionRoot('C:\\temporary\\release-smoke', {
    platform: 'win32',
    removeRoot(): any  { throw cleanupError; },
    warn(message: any): any  { warnings.push(message); },
  });

  assert.equal(retained.status, 'retained');
  assert.equal(retained.error, cleanupError);
  assert.deepEqual(warnings, ['Buildr verification retained temporary root C:\\temporary\\release-smoke: EPERM']);

  assert.throws(() => cleanupPackageConsumptionRoot('C:\\temporary\\release-smoke', {
    platform: 'win32',
    removeRoot(): any  { throw Object.assign(new Error('unexpected cleanup defect'), { code: 'EINVAL' }); },
  }), /unexpected cleanup defect/);

  const cleaned: any = cleanupPackageConsumptionRoot('/tmp/release-smoke', { removeRoot(): any  {} });
  assert.deepEqual(cleaned, { status: 'cleaned', root: '/tmp/release-smoke' });
});

test('GitHub Release ensure reuses an exact release and fails closed on drift', async () => {
  const expected: any = {
    repository: 'BuildrAI/Buildr',
    tag: 'v0.1.0-rc.8',
    title: 'v0.1.0-rc.8',
    body: 'release notes\n',
    prerelease: true,
    targetCommit: 'commit-sha',
  };
  const release: any = {
    tag_name: expected.tag,
    name: expected.title,
    body: expected.body,
    draft: false,
    prerelease: true,
  };
  const responses: any[] = [
    { status: 200, async json(): Promise<any>  { return { object: { type: 'commit', sha: 'commit-sha' } }; } },
    { status: 200, async json(): Promise<any>  { return release; } },
    { status: 200, async json(): Promise<any>  { return { tag_name: 'v0.1.0' }; } },
  ];
  const result: any = await ensureGitHubRelease(expected, { token: 'fixture', fetchImpl: async () => responses.shift() });
  assert.equal(result.action, 'reused');

  const drifted: any[] = [
    { status: 200, async json(): Promise<any>  { return { object: { type: 'commit', sha: 'commit-sha' } }; } },
    { status: 200, async json(): Promise<any>  { return { ...release, body: 'wrong\n' }; } },
  ];
  await assert.rejects(
    ensureGitHubRelease(expected, { token: 'fixture', fetchImpl: async () => drifted.shift() }),
    /body does not match/,
  );

  const binaryAsset: any[] = [
    { status: 200, async json(): Promise<any>  { return { object: { type: 'commit', sha: 'commit-sha' } }; } },
    { status: 200, async json(): Promise<any>  { return { ...release, assets: [{ name: 'buildr.pkg' }] }; } },
  ];
  await assert.rejects(
    ensureGitHubRelease(expected, { token: 'fixture', fetchImpl: async () => binaryAsset.shift() }),
    /must not contain binary Assets/,
  );
});

test('GitHub Release ensure creates only a missing release', async () => {
  const expected: any = {
    repository: 'BuildrAI/Buildr', tag: 'v0.1.0', title: 'v0.1.0', body: 'stable\n', prerelease: false, targetCommit: 'commit-sha',
  };
  const requests: any[] = [];
  const responses: any[] = [
    { status: 200, async json(): Promise<any>  { return { object: { type: 'commit', sha: 'commit-sha' } }; } },
    { status: 404 },
    { status: 404 },
    { status: 201, async json(): Promise<any>  { return { tag_name: expected.tag, name: expected.title, body: expected.body, draft: false, prerelease: false }; } },
    { status: 200, async json(): Promise<any>  { return { tag_name: expected.tag }; } },
  ];
  const result: any = await ensureGitHubRelease(expected, {
    token: 'fixture',
    fetchImpl: async (url: any, options: any) => {
      requests.push({ url, method: options.method });
      return responses.shift();
    },
  });
  assert.equal(result.action, 'created');
  assert.equal(requests.filter((request: any) => request.method === 'POST').length, 1);
});

test('GitHub Release metadata preflight is read-only for missing state and fails closed on drift', async () => {
  const expected: any = {
    repository: 'BuildrAI/Buildr', tag: 'v0.1.0', title: 'v0.1.0', body: 'stable\n', prerelease: false, targetCommit: 'commit-sha',
  };
  const requests: any[] = [];
  const missingResponses: any[] = [
    { status: 200, async json(): Promise<any>  { return { object: { type: 'commit', sha: 'commit-sha' } }; } },
    { status: 404 },
    { status: 404 },
  ];
  const missing: any = await ensureGitHubRelease(expected, {
    token: 'fixture', mode: 'preflight',
    fetchImpl: async (url: any, options: any) => { requests.push({ url, method: options.method }); return missingResponses.shift(); },
  });
  assert.equal(missing.action, 'release-missing');
  assert.equal(missing.mutation, false);
  assert.equal(requests.every((request: any) => request.method === 'GET'), true);

  const newerLatest: any[] = [
    { status: 200, async json(): Promise<any>  { return { object: { type: 'commit', sha: 'commit-sha' } }; } },
    { status: 404 },
    { status: 200, async json(): Promise<any>  { return { tag_name: 'v0.2.0' }; } },
  ];
  await assert.rejects(ensureGitHubRelease(expected, {
    token: 'fixture', mode: 'preflight', fetchImpl: async () => newerLatest.shift(),
  }), /cannot replace existing Latest v0\.2\.0/);

  const driftResponses: any[] = [
    { status: 200, async json(): Promise<any>  { return { object: { type: 'commit', sha: 'commit-sha' } }; } },
    { status: 200, async json(): Promise<any>  { return { tag_name: expected.tag, name: 'drift', body: expected.body, draft: false, prerelease: false }; } },
  ];
  await assert.rejects(ensureGitHubRelease(expected, {
    token: 'fixture', mode: 'preflight', fetchImpl: async () => driftResponses.shift(),
  }), /title does not match/);
});

test('release contract maps prerelease to next and stable to latest', () => {
  assert.deepEqual(resolveReleaseContract('0.1.0-rc.1', 'v0.1.0-rc.1'), {
    version: '0.1.0-rc.1', refName: 'v0.1.0-rc.1', npmTag: 'next', prerelease: true,
  });
  assert.equal(resolveReleaseContract('0.1.0', 'v0.1.0').npmTag, 'latest');
  assert.throws(() => resolveReleaseContract('0.1.0', 'v0.1.1'), /does not match/);
  const formal: any = resolveReleaseContract('0.1.0', 'v0.1.0', {
    sourceCommit: 'a'.repeat(40),
    protocolIdentity: 'buildr.web-protocol/v1',
    enginesNode: '>=24.15.0 <25',
    releaseNotes: 'notes\n',
  });
  assert.equal(formal.schemaVersion, 'buildr.release-contract/v2');
  assert.deepEqual(formal.distribution, {
    channel: 'npm', registry: 'https://registry.npmjs.org/', package: '@buildr-ai/buildr',
  });
  assert.equal(formal.github.binaryAssets, false);
  assert.deepEqual(formal.publishAuthority, {
    provider: 'github-actions',
    repository: 'BuildrAI/Buildr',
    workflow: 'publish.yml',
    environment: 'npm-production',
    allowedActions: ['npm publish'],
  });
  for (const retired of ['productNodeVersion', 'platformTargets', 'generation', 'previousPlatformRelease']) {
    assert.equal(Object.hasOwn(formal, retired), false, retired);
  }
});

test('release notes extract the exact target changelog section', () => {
  const changelog: any = `# Changelog

## 0.1.0-rc.2 - 2026-07-14

- Added release notes.
- Fixed projection cleanup.

## 0.1.0-rc.1 - 2026-07-13

- Initial candidate.
`;
  const notes: any = extractReleaseNotes(changelog, '0.1.0-rc.2');
  assert.equal(notes, `## 0.1.0-rc.2 - 2026-07-14

- Added release notes.
- Fixed projection cleanup.
`);
  assert.equal(notes.includes('Initial candidate'), false);
});

test('release notes fail closed for missing, duplicate, or empty target sections', () => {
  assert.throws(
    () => extractReleaseNotes('# Changelog\n', '0.1.0-rc.2'),
    /missing release section ## 0\.1\.0-rc\.2 - <YYYY-MM-DD>/,
  );
  assert.throws(
    () => extractReleaseNotes(`## 0.1.0-rc.2 - 2026-07-14

- First

## 0.1.0-rc.2 - 2026-07-15

- Second
`, '0.1.0-rc.2'),
    /duplicate release sections/,
  );
  assert.throws(
    () => extractReleaseNotes(`## 0.1.0-rc.2 - 2026-07-14

<!-- pending -->

## 0.1.0-rc.1 - 2026-07-13

- Initial
`, '0.1.0-rc.2'),
    /has no content/,
  );
});

test('publish workflow delegates one protected transaction and consumes the Candidate bytes', () => {
  const workflow = fs.readFileSync(path.join(workspaceRoot, '.github/workflows/publish.yml'), 'utf8');
  const document = YAML.parse(workflow);
  assert.deepEqual(Object.keys(document.on), ['workflow_dispatch']);
  assert.deepEqual(Object.keys(document.jobs), ['contract', 'candidate', 'release']);
  assert.deepEqual(document.jobs.release.needs, ['contract', 'candidate']);
  assert.deepEqual(Object.entries(document.jobs).filter(([, job]: any) => job.environment).map(([id, job]: any) => [id, job.environment]), [['release', 'npm-production']]);
  assert.equal(document.jobs.release.permissions['id-token'], 'write');
  assert.equal(document.jobs.release.permissions.contents, 'write');
  for (const job of Object.values(document.jobs) as any[]) {
    assert.equal(job.steps.find((step: any) => step.uses === 'actions/checkout@v7').with.ref, '${{ fromJSON(inputs.release_context).executorRecovery.sourceCommit || inputs.source_commit }}');
    for (const step of job.steps.filter((step: any) => step.with?.name === 'candidate-package')) assert.equal(step.with['run-id'], '${{ inputs.candidate_run_id }}');
  }
  assert.equal(document.jobs.candidate.steps.filter((step: any) => step.run?.includes('release-consumption.ts verify')).length, 1);
  assert.equal(document.jobs.release.steps.filter((step: any) => step.run?.includes('release-publication.ts')).length, 1);
  assert.equal(document.jobs.release.steps.filter((step: any) => step.run === 'node tools/verification/candidate-environment.ts prepare --profile publisher').length, 1);
  assert.equal(document.jobs.contract['runs-on'], 'ubuntu-latest');
  assert.equal(document.jobs.candidate['runs-on'], 'ubuntu-latest');
  assert.equal(document.jobs.candidate.needs, undefined);
  assert.equal(document.jobs.release['runs-on'], 'macos-latest');
  assert.match(document.jobs.contract.steps.find((step: any) => step.name === 'Confirm the frozen dispatch identity').run, /inputs.source_commit.*\^\{tree\}/u);
  assert.equal(document.jobs.contract.steps.find((step: any) => step.name === 'Download the original failed publisher evidence').with['run-id'], '${{ fromJSON(inputs.release_context).executorRecovery.previousRunId }}');
  assert.doesNotMatch(workflow, /NODE_AUTH_TOKEN|NPM_TOKEN|npm publish|npm pack|artifacts:prepare|application-payload.*build/);
});

test('protected publication resolves the Workspace repository root', () => {
  assert.equal(releasePublicationRepositoryRoot, workspaceRoot);
  assert.equal(fs.statSync(path.join(releasePublicationRepositoryRoot, '.github', 'workflows', 'publish.yml')).isFile(), true);
});

test('CI and publish workflows use the supported Node runtime', async () => {
  const verifyWorkflow: any = fs.readFileSync(path.join(workspaceRoot, '.github/workflows/verify.yml'), 'utf8');
  const publishWorkflow: any = fs.readFileSync(path.join(workspaceRoot, '.github/workflows/publish.yml'), 'utf8');
  const verifyDocument: any = YAML.parseDocument(verifyWorkflow, { uniqueKeys: true }).toJS();
  const hostNodeSmoke: any = fs.readFileSync(path.join(serviceRoot, 'test/verification/host-node/cli-consumption.ts'), 'utf8');
  assert.deepEqual(Object.keys(verifyDocument.on).sort(), ['pull_request', 'workflow_dispatch']);
  assert.deepEqual(verifyDocument.on.pull_request.branches, ['main']);
  assert.equal(verifyDocument.on.push, undefined, 'daily dev pushes must not start remote platform verification');
  assert.equal(verifyDocument.env.BUILDR_VERIFICATION_BASE, '${{ inputs.selection_baseline || \'\' }}', 'Candidate and formal repair share their already frozen selection baseline');
  assert.equal(verifyDocument.jobs['dev-feedback-macos'].if, "(github.event_name == 'pull_request' && github.base_ref == 'dev') || (github.event_name == 'push' && github.ref == 'refs/heads/dev')");
  assert.equal(verifyDocument.jobs['dev-feedback-windows'].if, "(github.event_name == 'pull_request' && github.base_ref == 'dev') || (github.event_name == 'push' && github.ref == 'refs/heads/dev')");
  assert.equal(verifyDocument.jobs['dev-feedback-macos']['runs-on'], 'macos-latest');
  assert.equal(verifyDocument.jobs['dev-feedback-windows']['runs-on'], 'windows-latest');
  assert.equal(verifyDocument.jobs['candidate-plan'].if, "inputs.purpose != 'local-package' && (!inputs.diagnostic_scope || inputs.diagnostic_scope == 'none') && (github.event_name == 'workflow_dispatch' || (github.event_name == 'pull_request' && github.base_ref == 'main' && github.head_ref == 'dev'))");
  assert.deepEqual(verifyDocument.on.workflow_dispatch.inputs.purpose.options, ['candidate', 'release-rehearsal', 'local-package']);
  assert.deepEqual(verifyDocument.on.workflow_dispatch.inputs.diagnostic_scope.options, ['none', 'development-windows', 'harness-runtime-windows', 'harness-storage-runtime-windows', 'harness-storage-windows', 'harness-host-git-windows', 'harness-host-process-windows', 'harness-scale-windows', 'core-project-task-macos', 'nested-git-isolation-windows', 'runtime-windows', 'failed-windows', 'package-consumer-windows', 'nested-lifecycle-windows', 'app-process-windows', 'readonly-files-windows', 'task-lifecycle-windows', 'preview-lifecycle-windows', 'publication-effects-windows', 'package-pair-publisher']);
  assert.equal(verifyDocument.on.workflow_dispatch.inputs.diagnostic_scope.default, 'none');

  const explicitWindows = verifyDocument.jobs['development-windows'];
  assert.equal(explicitWindows.if, "github.event_name == 'workflow_dispatch' && (inputs.diagnostic_scope == 'development-windows' || inputs.diagnostic_scope == 'harness-runtime-windows' || inputs.diagnostic_scope == 'harness-storage-runtime-windows' || inputs.diagnostic_scope == 'harness-storage-windows' || inputs.diagnostic_scope == 'harness-host-git-windows' || inputs.diagnostic_scope == 'harness-host-process-windows' || inputs.diagnostic_scope == 'harness-scale-windows')");
  assert.equal(explicitWindows['runs-on'], 'windows-2025');
  const setup = explicitWindows.steps.find((step: any) => step.id === 'windows-node');
  assert.match(setup.with['node-version'], /^24\.\d+\.\d+$/);
  assert.equal(setup.with['package-manager-cache'], false);
  assert.equal(verifyDocument.on.workflow_dispatch.inputs.windows_npm_cache.type, 'boolean');
  assert.ok(explicitWindows.steps.some((step: any) => step.name === 'Record Windows source environment' && step.run.includes('testTempFilesystem')));
  assert.equal(explicitWindows.needs, undefined, 'explicit Windows source checks do not need a release candidate');
  for (const id of ['dev-feedback-macos', 'dev-feedback-windows', 'development-windows']) {
    const job = verifyDocument.jobs[id];
    const preparation = job.steps.findIndex((step: {run?: string}) => step.run === 'node tools/verification/candidate-environment.ts prepare --profile base');
    assert.ok(preparation >= 0, id + ' prepares the private agent before the product postinstall');
    assert.equal(job.steps.some((step: {name?: string; run?: string}) => step.name === 'Install product dependencies' && step.run === 'npm ci'), false);
  }
  const sourceCheck = explicitWindows.steps.find((step: {name?: string}) => step.name === 'Run selected Windows source checks');
  assert.ok(sourceCheck);
  assert.equal(sourceCheck.env.WINDOWS_SOURCE_SCOPE, '${{ inputs.diagnostic_scope }}');
  assert.match(sourceCheck.run, /^  development-windows\) checks=\(--check integration-windows-native\) ;;/m);
  assert.match(sourceCheck.run, /^  harness-runtime-windows\) checks=\(--check agent-integration-runtime-unit\) ;;/m);
  assert.match(sourceCheck.run, /^  harness-storage-windows\) checks=\(--check agent-integration-storage-runtime\) ;;/m);
  assert.match(sourceCheck.run, /^  harness-host-git-windows\) checks=\(--check agent-integration-host-git\) ;;/m);
  assert.match(sourceCheck.run, /^  harness-host-process-windows\) checks=\(--check agent-integration-host-process\) ;;/m);
  assert.match(sourceCheck.run, /^  harness-scale-windows\) checks=\(--check agent-integration-git-scale --check agent-integration-sqlite-benchmark\) ;;/m);
  assert.match(sourceCheck.run, /^  harness-storage-runtime-windows\) checks=\(--check agent-integration-runtime-unit --check agent-integration-storage-runtime --check agent-integration-host-git --check agent-integration-host-process --check agent-integration-git-scale --check agent-integration-sqlite-benchmark\) ;;/m);
  assert.match(sourceCheck.run, /npm run test:related -- "\$\{checks\[@\]\}"/);
  assert.equal(sourceCheck.env.BUILDR_VERIFICATION_BASE, 'HEAD');
  assert.notEqual(sourceCheck['continue-on-error'], true);
  assert.ok(explicitWindows.steps.some((step: {if?: string; uses?: string}) => step.if === 'always()' && step.uses?.startsWith('actions/upload-artifact@')));

  assert.equal(verifyDocument.on.workflow_dispatch.inputs.expected_source_tree.required, false);
  assert.equal(verifyDocument.on.workflow_dispatch.inputs.rehearsal_identity.required, false);
  const candidateJobs: any[] = ['candidate-bootstrap', 'candidate-source', 'candidate-artifact-consumers', 'candidate-host-node'].map(id => verifyDocument.jobs[id]);
  for (const job of candidateJobs) {
    assert.equal(job.steps.filter((step: any) => /candidate-environment\.ts prepare --profile/u.test(step.run || '')).length, 1);
    assert.equal(job.steps.some((step: any) => step.run === 'npm ci' || /artifacts:prepare|prepare-development-web\.ts/u.test(step.run || '')), false);
  }
  // Preparation is a closed contract: every prepare invocation names a declared
  // profile or the plan-emitted matrix value, never a free-form command.
  const { CANDIDATE_ENVIRONMENT_PROFILES } = await import('../../tools/verification/candidate-environment.ts');
  const { CANDIDATE_CI_SHARDS, CANDIDATE_CI_HOST_NODE_TUPLES } = await import('../verification/registry.ts');
  const declaredPreparations = new Set<string>([
    ...CANDIDATE_CI_SHARDS.map((shard: any) => shard.preparation ?? 'base'),
    ...CANDIDATE_CI_HOST_NODE_TUPLES.map((tuple: any) => tuple.id === 'host-minimum-macos' ? 'publisher' : 'host'),
  ]);
  for (const profile of declaredPreparations) assert.ok((CANDIDATE_ENVIRONMENT_PROFILES as readonly string[]).includes(profile), `declared preparation ${profile} must be a known profile`);
  const prepareInvocations: any[] = Object.entries(verifyDocument.jobs as Record<string, any>)
    .flatMap(([jobId, job]) => (job.steps ?? [])
      .map((step: any, index: number) => ({ jobId, index, run: String(step.run ?? ''), preparationId: step.env?.BUILDR_CANDIDATE_PREPARATION_ID }))
      .filter((step: any) => step.run.includes('candidate-environment.ts prepare')));
  for (const step of prepareInvocations) {
    const profileMatch = /--profile (\$\{\{[\s\S]*?\}\}|\S+)/.exec(step.run);
    assert.ok(profileMatch, `${step.jobId} step ${step.index} must name --profile`);
    const selected = profileMatch![1];
    assert.ok((CANDIDATE_ENVIRONMENT_PROFILES as readonly string[]).includes(selected)
      || selected === '${{ matrix.preparation }}' || selected.includes('inputs.diagnostic_scope'),
      `${step.jobId} step ${step.index} selects an undeclared profile ${selected}`);
    const isTuple = CANDIDATE_CI_HOST_NODE_TUPLES.some((item: any) => item.id === step.preparationId);
    const shard = CANDIDATE_CI_SHARDS.find((item: any) => item.id === step.preparationId);
    if ((shard || isTuple) && !selected.includes('${{')) {
      const expected = isTuple
        ? (step.preparationId === 'host-minimum-macos' ? 'publisher' : 'host')
        : (shard.preparation ?? 'base');
      assert.equal(selected, expected, `${step.jobId} preparation id ${step.preparationId} must run its declared profile ${expected}, not ${selected}`);
    }
  }
  // Every environment profile builds the private Agent package before the
  // enclosing install: artifact-consuming shards still run source tools that
  // import node_modules/@buildr-ai/buildr-harness/build/index.js.
  const { candidateEnvironmentPlan } = await import('../../tools/verification/candidate-environment.ts');
  for (const profile of ['base', 'artifact', 'frontend', 'browser-artifact', 'source-runtime', 'consumer', 'host', 'publisher']) {
    const ids = candidateEnvironmentPlan(profile).map((step: {id: string}) => step.id);
    const dependencies = ids.indexOf('buildr-dependencies');
    assert.ok(ids.indexOf('buildr-harness-dependencies') >= 0 && ids.indexOf('buildr-harness-build') >= 0, profile + ' prepares the private agent');
    assert.ok(ids.indexOf('buildr-harness-build') < dependencies, profile + ' builds the agent before the product install');
  }
  const pluginSourceCandidate: any = verifyDocument.jobs['plugin-source-candidate'];
  const pluginSteps: any[] = pluginSourceCandidate.steps;
  const agentPreparation = pluginSteps.findIndex((step: any) => step.name === 'Prepare the private Agent package');
  const generatedInputs = pluginSteps.findIndex((step: any) => step.name === 'Prepare shared release-tool generated test inputs');
  assert.ok(agentPreparation >= 0 && generatedInputs > agentPreparation, 'the plugin candidate builds the private agent before artifacts:prepare');
  assert.equal(verifyDocument.jobs['candidate-gate'].if, "always() && inputs.purpose != 'local-package' && (!inputs.diagnostic_scope || inputs.diagnostic_scope == 'none') && (github.event_name == 'workflow_dispatch' || (github.event_name == 'pull_request' && github.base_ref == 'main'))");
  const diagnosis = verifyDocument.jobs['diagnostic-core-project-task-macos'];
  assert.equal(diagnosis.if, "github.event_name == 'workflow_dispatch' && inputs.diagnostic_scope == 'core-project-task-macos'");
  assert.equal(diagnosis.needs, undefined);
  assert.equal(diagnosis['runs-on'], 'macos-15');
  assert.equal(diagnosis['timeout-minutes'], 20);
  assert.equal(diagnosis.steps[0].name, 'Verify the closed diagnosis inputs');
  assert.equal(diagnosis.steps.filter((step: any) => step.run === 'node tools/verification/candidate-environment.ts prepare --profile source-runtime').length, 1);
  const diagnosedShard = diagnosis.steps.find((step: any) => step.run === 'node test/verification/candidate-ci.ts run core-project-task-macos');
  assert.equal(diagnosedShard.env.BUILDR_VERIFICATION_PROFILE, 'ci-workspace-limited');
  assert.equal(diagnosedShard.env.BUILDR_ARCHIFY_COST_DIAGNOSTICS, '1');
  assert.equal(diagnosis.steps.find((step: any) => step.uses?.startsWith('actions/upload-artifact@')).with.name, 'diagnostic-core-project-task-macos');
  assert.equal(diagnosis.steps.some((step: any) => /aggregate|publish|npm (?:pack|publish)/u.test(step.run || '')), false);
  const gateSteps: any[] = verifyDocument.jobs['candidate-gate'].steps;
  assert.equal(gateSteps.find((step: any) => step.name === 'Verify existing Candidate for release pull request').run, 'node test/verification/release/verify-pr-candidate.ts');
  for (const name of ['Prepare aggregate evidence directory', 'Download all Candidate evidence', 'Aggregate the closed Candidate evidence set']) {
    assert.equal(gateSteps.find((step: any) => step.name === name).if, "(github.event_name == 'workflow_dispatch' || github.head_ref == 'dev') && needs.candidate-plan.outputs.buildr == 'true'");
  }
  assert.equal(verifyDocument.jobs['candidate-gate'].permissions.actions, 'read');
  assert.match(fs.readFileSync(path.join(serviceRoot, '../../../../skills/buildr-release/scripts/release-orchestration-runner.ts'), 'utf8'), /Candidate run ID: \$\{state\.candidate\.runId\}/u);
  assert.doesNotMatch(verifyWorkflow, /os: \[macos-latest, windows-latest\]/);
  assert.match(verifyWorkflow, /npm run check -- --base/);
  assert.match(verifyWorkflow, /npm run test:related -- --base/);
  assert.match(verifyWorkflow, /npm run test:related -- --check integration-windows-native/);
  assert.doesNotMatch(verifyWorkflow, /npm run test:(?:changed|browser:changed)/);
  assert.match(verifyWorkflow, /development-service-plan\.json/);
  assert.match(verifyWorkflow, /github\.base_ref == 'dev'/);
  assert.match(verifyWorkflow, /github\.base_ref == 'main'/);
  assert.match(verifyWorkflow, /github\.head_ref == 'dev'/);
  assert.doesNotMatch(verifyWorkflow, /^  release-smoke:/m);
  assert.equal((verifyWorkflow.match(/node test\/verification\/candidate-ci\.ts run/g) || []).length, 4);
  assert.equal((verifyWorkflow.match(/node test\/verification\/candidate-ci\.ts host/g) || []).length, 1);
  assert.equal((verifyWorkflow.match(/node test\/verification\/candidate-ci\.ts aggregate/g) || []).length, 1);
  assert.match(hostNodeSmoke, /cliIdentity\.runtime\?\.role, 'host'/);
  assert.doesNotMatch(hostNodeSmoke, /WorkspaceOwnedRuntime|workspaceNode|BUILDR_NODE_RUNTIME/);
  assert.match(verifyWorkflow, /^  candidate-bootstrap:/m);
  assert.match(verifyWorkflow, /^  candidate-artifact-consumers:/m);
  assert.match(verifyWorkflow, /^  candidate-source:/m);
  assert.match(verifyWorkflow, /^  candidate-gate:/m);
  assert.match(verifyWorkflow, /node-version: '24\.x'/);
  assert.equal((verifyWorkflow.match(/release-tarball-smoke/g) || []).length, 0);
  assert.match(verifyWorkflow, /BUILDR_VERIFICATION_PROFILE: ci-workspace-limited/);
  assert.match(publishWorkflow, /node-version: "24\.15\.0"/);
  assert.doesNotMatch(`${verifyWorkflow}\n${publishWorkflow}`, /node-version: ?(?:20|22)|node: \[20, 22\]/);
});

test('Windows original-package diagnosis remains separate from complete Candidate and publication', () => {
  const document: any = YAML.parse(fs.readFileSync(path.join(workspaceRoot, '.github/workflows/verify.yml'), 'utf8'));
  const diagnosis = document.jobs['diagnostic-runtime-windows'];
  assert.equal(diagnosis.needs, undefined);
  assert.equal(diagnosis['runs-on'], 'windows-2025');
  assert.equal(diagnosis.defaults.run.shell, undefined);
  assert.equal(diagnosis.steps[0].shell, 'bash');
  assert.deepEqual(diagnosis.permissions, { contents: 'read', actions: 'read' });
  assert.equal(diagnosis.strategy['fail-fast'], false);
  assert.match(diagnosis.if, /github.event_name == 'workflow_dispatch'/u);
  assert.match(diagnosis.if, /inputs.diagnostic_scope == 'runtime-windows'/u);
  assert.match(diagnosis.if, /inputs.diagnostic_scope == 'failed-windows'/u);
  for (const scenario of ['runtime-windows', 'worktree-windows', 'release-contract-windows', 'git-convergence-windows', 'package-consumer-windows', 'nested-lifecycle-windows', 'task-lifecycle-windows', 'preview-lifecycle-windows', 'publication-effects-windows']) assert.ok(diagnosis.strategy.matrix.scenario.includes(scenario));
  for (const scenario of ['task-lifecycle-windows', 'preview-lifecycle-windows', 'publication-effects-windows']) {
    assert.ok(document.on.workflow_dispatch.inputs.diagnostic_scope.options.includes(scenario));
    assert.ok(diagnosis.if.includes(`inputs.diagnostic_scope == '${scenario}'`));
  }
  assert.equal(diagnosis.env.DIAGNOSTIC_CANDIDATE_RUN_ID, '${{ inputs.diagnostic_candidate_run_id }}');
  assert.equal(diagnosis.env.DIAGNOSTIC_CANDIDATE_SOURCE, '${{ inputs.diagnostic_candidate_source }}');
  assert.equal(diagnosis.env.EXPECTED_SOURCE_TREE, '${{ inputs.expected_source_tree }}');
  assert.doesNotMatch(JSON.stringify(diagnosis.env), /runner\./u);
  assert.ok(diagnosis.steps[0].run.includes(`[[ "$DISPATCH_PURPOSE" == 'candidate' ]]`));
  assert.match(diagnosis.steps[0].env.EXTRA_INPUTS_PRESENT, /inputs.source_verification != ''/u);
  const download = diagnosis.steps.find((step: any) => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with.name, 'candidate-package');
  assert.equal(download.with['run-id'], '${{ inputs.diagnostic_candidate_run_id }}');
  assert.equal(download.with['github-token'], '${{ github.token }}');
  assert.equal(diagnosis.steps.find((step: any) => step.uses?.startsWith('actions/setup-node@')).with['node-version'], '24.x');
  const execution = diagnosis.steps.find((step: any) => step.run === 'node test/verification/release/windows-artifact-diagnosis.ts');
  assert.equal(execution.env.BUILDR_VERIFICATION_PROFILE, 'ci-workspace-limited');
  assert.equal(execution.shell, undefined);
  assert.match(diagnosis.if, /inputs.diagnostic_scope == 'package-consumer-windows'/u);
  assert.match(diagnosis.if, /inputs.diagnostic_scope == 'nested-lifecycle-windows'/u);
  const resolution = diagnosis.steps.find((step: any) => step.name === 'Record native Windows command resolution');
  assert.match(resolution.run, /Get-Command tar -CommandType Application/u);
  assert.match(resolution.run, /native-command-resolution\.json/u);
  assert.equal(resolution.env.DIAGNOSTIC_OUTPUT, execution.env.DIAGNOSTIC_OUTPUT);
  assert.equal(execution.env.DIAGNOSTIC_RUN_JSON, '${{ runner.temp }}/diagnostic-original-run.json');
  assert.equal(execution.env.DIAGNOSTIC_ARTIFACT_DIR, download.with.path);
  assert.equal(execution.env.DIAGNOSTIC_OUTPUT, diagnosis.steps.at(-1).with.path);
  const nativeEvents = diagnosis.steps.find((step: any) => step.name === 'Preserve bounded Windows native failure events');
  assert.equal(nativeEvents.env.DIAGNOSTIC_OUTPUT, execution.env.DIAGNOSTIC_OUTPUT);
  assert.equal(diagnosis.steps.filter((step: any) => step.run === 'node tools/verification/candidate-environment.ts prepare --profile source-runtime').length, 1);
  assert.equal(diagnosis.steps.some((step: any) => /candidate-ci\.ts|aggregate|publish|npm (?:pack|publish)/u.test(step.run || '')), false);
  assert.equal(diagnosis.steps.at(-1).if, 'always()');
  assert.equal(diagnosis.steps.at(-1).with.name, 'diagnostic-${{ matrix.scenario }}');
});

test('Windows source diagnosis keeps native owners isolated without borrowing a previous package', () => {
  const document: any = YAML.parse(fs.readFileSync(path.join(workspaceRoot, '.github/workflows/verify.yml'), 'utf8'));
  const diagnosis = document.jobs['diagnostic-app-process-windows'];
  assert.equal(diagnosis['runs-on'], 'windows-2025');
  assert.equal(diagnosis.defaults.run.shell, undefined);
  assert.deepEqual(diagnosis.permissions, { contents: 'read' });
  assert.equal(diagnosis.needs, undefined);
  assert.match(diagnosis.if, /inputs.diagnostic_scope == 'app-process-windows'/u);
  assert.match(diagnosis.if, /inputs.diagnostic_scope == 'readonly-files-windows'/u);
  const guard = diagnosis.steps[0];
  assert.equal(guard.shell, 'bash');
  assert.ok(guard.run.includes(`[[ "$DISPATCH_PURPOSE" == 'candidate' ]]`));
  for (const input of ['release_packages', 'buildr_version', 'plugin_version', 'source_verification', 'artifact_verification', 'local_runner', 'repair_candidate_run_id', 'product_source', 'verification_source', 'diagnostic_candidate_run_id', 'diagnostic_candidate_source']) assert.ok(guard.env.EXTRA_INPUTS_PRESENT.includes(`inputs.${input} != ''`));
  const execution = diagnosis.steps.find((step: any) => step.run === 'node test/verification/release/windows-source-diagnosis.ts');
  assert.equal(execution.env.EXPECTED_SOURCE_TREE, '${{ inputs.expected_source_tree }}');
  assert.equal(execution.env.DIAGNOSTIC_SCENARIO, '${{ inputs.diagnostic_scope }}');
  const preparation = diagnosis.steps.find((step: any) => step.name === 'Prepare the current Windows source environment');
  assert.equal(preparation.run, "node tools/verification/candidate-environment.ts prepare --profile ${{ inputs.diagnostic_scope == 'readonly-files-windows' && 'base' || 'source-runtime' }}");
  assert.equal(execution.env.BUILDR_VERIFICATION_PROFILE, 'ci-workspace-limited');
  assert.equal(diagnosis.steps.some((step: any) => step.uses?.startsWith('actions/download-artifact@') || /candidate-ci\.ts|npm (?:pack|publish)|gh api/u.test(step.run || '')), false);
  assert.equal(diagnosis.steps.at(-1).if, 'always()');
  assert.equal(diagnosis.steps.at(-1).with.name, 'diagnostic-${{ inputs.diagnostic_scope }}');
});

test('Windows nested Git diagnosis keeps closed inputs, original isolated assertions and honest cleanup evidence', () => {
  const document: any = YAML.parse(fs.readFileSync(path.join(workspaceRoot, '.github/workflows/verify.yml'), 'utf8'));
  const diagnosis = document.jobs['diagnostic-nested-git-isolation-windows'];
  assert.equal(diagnosis.if, "github.event_name == 'workflow_dispatch' && inputs.diagnostic_scope == 'nested-git-isolation-windows'");
  assert.equal(diagnosis.needs, undefined);
  assert.equal(diagnosis['runs-on'], 'windows-2025');
  assert.equal(diagnosis['timeout-minutes'], 20);
  assert.equal(diagnosis.defaults.run.shell, 'bash');
  assert.equal(diagnosis.defaults.run['working-directory'], 'projects/product/services/buildr');
  const guard = diagnosis.steps[0];
  assert.equal(guard.name, 'Verify the closed diagnosis inputs');
  for (const input of ['release_packages', 'buildr_version', 'plugin_version', 'buildr_peer_version', 'buildr_peer_integrity', 'selection_id', 'selection_baseline', 'selection_main', 'selection_identity', 'rehearsal_identity']) {
    assert.ok(guard.env.RELEASE_INPUTS_PRESENT.includes(`inputs.${input} != ''`), `Diagnosis must reject ${input}`);
  }
  assert.ok(guard.run.includes(`[[ "$DIAGNOSTIC_SCOPE" == 'nested-git-isolation-windows' ]] || fail`));
  assert.ok(guard.run.includes(`[[ "$DISPATCH_PURPOSE" == 'candidate' ]] || fail`));
  assert.ok(guard.run.includes(`[[ "$RELEASE_INPUTS_PRESENT" == 'false' ]] || fail`));
  assert.ok(guard.run.includes(`[[ "$EXPECTED_SOURCE_TREE" =~ ^([a-f0-9]{40}|[a-f0-9]{64})$ ]] || fail`));
  const checkout = diagnosis.steps.find((step: any) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with.ref, '${{ env.CANDIDATE_SOURCE_SHA }}');
  assert.equal(checkout.with['fetch-depth'], 0);
  const node = diagnosis.steps.find((step: any) => step.uses?.startsWith('actions/setup-node@'));
  assert.equal(node.with['node-version'], '24.x');
  const source = diagnosis.steps.find((step: any) => step.name === 'Verify the closed diagnosis source');
  assert.match(source.run, /sourceCommit !== process\.env\.CANDIDATE_SOURCE_SHA \|\| sourceTree !== process\.env\.EXPECTED_SOURCE_TREE/u);
  assert.ok(source.run.includes("assertMinimumNodeVersion(process.versions.node, '24.15.0')"));
  assert.doesNotMatch(source.run, /process\.versions\.node !== '24\.15\.0'/u);
  assert.equal(diagnosis.steps.filter((step: any) => step.run === 'node tools/verification/candidate-environment.ts prepare --profile base').length, 1);
  const measurement = diagnosis.steps.find((step: any) => step.name === 'Measure the original isolated nested Git scenario');
  assert.match(measurement.run, /'tools\/development\/run-isolated-workspace-check\.ts'/u);
  assert.match(measurement.run, /'--script', 'test\/e2e\/non-git-workspace-continuity\.test\.ts'/u);
  assert.match(measurement.run, /'--', '--nested-git-isolation-scenario'/u);
  assert.doesNotMatch(measurement.run, /worktree-create\.test|['"]--test['"]|BUILDR_SMOKE_ROOT|BUILDR_APP_DATA_DIR|BUILDR_PRODUCT_DATA_DIR/u);
  assert.match(measurement.run, /stderr\.split\('\\n'\)/u);
  assert.match(measurement.run, /receipt\.status === 'passed' && receipt\.exitCode === 0 && receipt\.cleanup === 'cleaned' && rootAbsent/u);
  assert.match(measurement.run, /!fs\.existsSync\(receipt\.temporaryRoot\)/u);
  assert.match(measurement.run, /originalSystemCaseVerified: false/u);
  assert.match(measurement.run, /phases\.length === 24/u);
  assert.match(measurement.run, /path\.join\(output, 'stdout\.log'\)/u);
  assert.match(measurement.run, /path\.join\(output, 'stderr\.log'\)/u);
  assert.match(measurement.run, /process\.stdout\.write\(`\$\{JSON\.stringify\(summary\)\}/u);
  assert.doesNotMatch(measurement.run, /process\.(?:stdout|stderr)\.write\((?:stdout|stderr|result\.)/u);
  assert.equal(diagnosis.steps.find((step: any) => step.uses?.startsWith('actions/upload-artifact@')).with.name, 'diagnostic-nested-git-isolation-windows');
  assert.equal(diagnosis.steps.some((step: any) => /aggregate|publish|npm (?:pack|publish)/u.test(step.run || '')), false);
  const scenario = fs.readFileSync(path.join(serviceRoot, 'test/e2e/non-git-workspace-continuity.test.ts'), 'utf8');
  assert.match(scenario, /timeout: 30_000/u);
  assert.match(scenario, /await nestedGitIsolationScenario\(section\)/u);
  assert.ok(scenario.includes("process.argv[process.argv.indexOf('--section') + 1] : 'full'"));
  assert.ok(scenario.includes("section === 'full' || section === 'lifecycle' || section === 'safety'"));
  assert.ok(scenario.includes("sections.length <= 1"));
});

test('publisher workflow routes one bounded macOS pair with no Linux, SDK, Candidate gate or publication authority', () => {
  const workflow = YAML.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../../../.github/workflows/verify.yml'), 'utf8'));
  assert.ok(workflow.on.workflow_dispatch.inputs.diagnostic_scope.options.includes(PUBLISHER_PAIR_DIAGNOSIS_SCOPE));
  const job = workflow.jobs['diagnostic-package-pair-publisher'];
  assert.match(job.if, /inputs\.diagnostic_scope == 'package-pair-publisher'/u);
  assert.deepEqual(job.strategy.matrix.os, ['macos-15']); assert.equal(job.strategy['fail-fast'], false);
  assert.deepEqual(job.permissions, { contents: 'read', actions: 'read' }); assert.equal(job['timeout-minutes'], 15);
  assert.equal(job.steps.filter((step: any) => step.run === 'node test/verification/release/package-pair-publisher-diagnosis.ts').length, 1);
  assert.equal(job.steps.find((step: any) => step.uses === 'actions/setup-node@v6').with['node-version'], '24.15.0');
  const download = job.steps.find((step: any) => step.uses === 'actions/download-artifact@v7');
  assert.equal(download.with.name, 'candidate-package'); assert.equal(download.with['run-id'], '${{ inputs.diagnostic_candidate_run_id }}');
  assert.ok(job.steps.some((step: any) => step.run === 'node tools/verification/candidate-environment.ts prepare --profile publisher'));
  const serialized = JSON.stringify(job);
  assert.doesNotMatch(serialized, /test:candidate|verify-all|prepare-release-sdk|npm pack|trusted-publish|id-token|source_verification.*GITHUB_ENV/u);
  assert.doesNotMatch(serialized, /ubuntu|linux/u);
  for (const id of ['candidate-plan', 'candidate-gate']) assert.equal(workflow.jobs[id]['runs-on'], 'macos-15');
  for (const id of ['candidate-plan', 'candidate-gate']) assert.match(workflow.jobs[id].if, /inputs\.diagnostic_scope == 'none'/u);
});
