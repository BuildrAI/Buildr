import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

export async function runWorkbenchJourney({ t, page, runtime, workspaceRoot, otherWorkspaceRoot, workspaceUrl, otherWorkspaceUrl, capture }: any) {
  await t.test('链接定位与可见筛选一致，手动切换和任务变动后保持当前查询', async (subtest: any) => {
    const workbenchPage = await page.context().newPage();
    subtest.after(() => workbenchPage.close());
    const origin = new URL(workspaceUrl).origin;
    const workbench = origin + '/development-workbench';
    const endpoint = origin + '/api/v1/development-workbench/tasks';
    await workbenchPage.goto(workbench);
    const session = await workbenchPage.locator('meta[name="buildr-session"]').getAttribute('content');
    const headers = { origin, 'x-buildr-session': session };
    async function create(title: string) {
      const response = await workbenchPage.request.post(endpoint, { headers, data: { title, status: 'active', expected: '共用线索' } });
      assert.equal(response.status(), 201, await response.text());
      return response.json();
    }
    async function end(task: { id: string; revision: number }, status: 'completed' | 'abandoned') {
      const response = await workbenchPage.request.patch(endpoint + '/' + task.id, {
        headers, data: { expectedRevision: task.revision, status, result: { summary: '已记录结果' } },
      });
      assert.equal(response.status(), 200, await response.text());
    }
    const done = await create('已交付');
    await end(done, 'completed');
    // Keep the linked task off the first page so locating it exercises both query membership and pagination.
    for (let i = 0; i < 12; i++) await end(await create('较新的交付 ' + i), 'completed');
    const canceled = await create('已取消工作');
    await end(canceled, 'abandoned');
    const active = await create('未结束工作');
    const row = (id: string) => workbenchPage.locator(`[data-task-id="${id}"]`);
    const locate = async (id: string, params: Record<string, string>, status: string, label: string) => {
      await workbenchPage.goto(workbench + '?' + new URLSearchParams({ embed: 'cindy', locate: id, ...params }));
      await workbenchPage.locator(`[data-task-id="${id}"].task-row-reference-highlight`).waitFor();
      assert.equal(await workbenchPage.getByRole('tab', { selected: true }).getAttribute('data-task-status'), status);
      assert.equal(await row(id).locator('.task-compact-status').innerText(), label);
      assert.equal(new URL(workbenchPage.url()).searchParams.has('locate'), false);
    };
    const search = workbenchPage.getByRole('searchbox', { name: '搜索标题或预期结果' });
    await locate(done.id, { q: '其他搜索' }, 'completed', '已完成');
    assert.equal(await search.inputValue(), '');
    assert.equal(await row(canceled.id).count(), 0);
    await workbenchPage.getByRole('button', { name: '查看更多任务' }).click();
    await workbenchPage.getByRole('button', { name: '查看更多任务' }).waitFor({ state: 'detached' });
    assert.equal(await row(done.id).count(), 1);
    await workbenchPage.getByRole('tab', { name: '未结束', exact: true }).click();
    await row(active.id).waitFor();
    assert.equal(await row(done.id).count(), 0);
    await workbenchPage.getByRole('tab', { name: '全部', exact: true }).click();
    await search.fill('共用线索');
    await row(canceled.id).waitFor();
    await locate(canceled.id, {}, 'all', '已取消');
    assert.equal(await search.inputValue(), '共用线索');
    await workbenchPage.goto(workbench);
    await row(active.id).waitFor();
    assert.equal(await workbenchPage.getByRole('tab', { selected: true }).getAttribute('data-task-status'), 'open');
    assert.equal(await search.inputValue(), '');
    await locate(canceled.id, { status: 'completed' }, 'abandoned', '已取消');
    await search.fill('其他搜索');
    await workbenchPage.getByText('没有匹配的任务', { exact: true }).waitFor();
    assert.equal(await row(canceled.id).count(), 0);
    await locate(active.id, { status: 'open' }, 'open', '进行中');
    await end(active, 'completed');
    await workbenchPage.getByRole('button', { name: '刷新工作台' }).click();
    await workbenchPage.getByText('没有未结束的任务', { exact: true }).waitFor();
    assert.equal(await workbenchPage.getByRole('tab', { selected: true }).getAttribute('data-task-status'), 'open');
    assert.equal(await row(active.id).count(), 0);
  });

  await t.test('工作台详情打开已关联原文并保留外部资料', async (subtest: any) => {
    const workbenchPage = await page.context().newPage();
    subtest.after(() => workbenchPage.close());
    const origin = new URL(workspaceUrl).origin;
    const workspaceId = new URL(workspaceUrl).pathname.split('/')[2];
    const endpoint = origin + '/api/v1/development-workbench/tasks';
    const relativePath = '.buildr/local/artifacts/qa-checklist.md';
    const documentPath = path.join(workspaceRoot, relativePath);
    fs.mkdirSync(path.dirname(documentPath), { recursive: true });
    fs.writeFileSync(documentPath, '# 隔离部署清单\n\n- 核对候选版本\n');
    await workbenchPage.goto(origin + '/development-workbench');
    const session = await workbenchPage.locator('meta[name="buildr-session"]').getAttribute('content');
    const headers = { origin, 'x-buildr-session': session };
    const created = await workbenchPage.request.post(endpoint, {
      headers, data: { title: '部署清单接手任务', status: 'active', expected: '复核部署准备' },
    });
    assert.equal(created.status(), 201, await created.text());
    const task = await created.json();
    const legacy = await workbenchPage.request.patch(endpoint + '/' + task.id, {
      headers, data: { expectedRevision: task.revision, nextStep: '复核人确认清单', addLink: { label: '原始需求', href: 'https://example.com/requirement' } },
    });
    assert.equal(legacy.status(), 200, await legacy.text());
    const linked = await workbenchPage.request.patch(endpoint + '/' + task.id, {
      headers, data: {
        expectedRevision: (await legacy.json()).revision,
        addMaterial: { workspaceId, path: relativePath, label: '部署清单', description: '接手前查看' },
      },
    });
    assert.equal(linked.status(), 200, await linked.text());
    await workbenchPage.goto(origin + '/development-workbench?task=' + task.id);
    const legacyLink = workbenchPage.getByRole('link', { name: '原始需求', exact: true });
    await workbenchPage.getByRole('dialog').getByRole('heading', { name: '下一步', exact: true }).waitFor();
    const headings = await workbenchPage.getByRole('dialog').getByRole('heading').allTextContents();
    const indexOfHeading = (label: string) => headings.findIndex((text: string) => text.includes(label));
    assert.ok(indexOfHeading('下一步') >= 0 && indexOfHeading('下一步') < indexOfHeading('预期结果'));
    assert.ok(indexOfHeading('预期结果') < indexOfHeading('执行会话'));
    assert.ok(indexOfHeading('执行会话') < indexOfHeading('关联空间任务'));
    assert.ok(indexOfHeading('关联空间任务') < indexOfHeading('任务资料'));
    await workbenchPage.getByRole('button', { name: /任务资料/ }).click();
    await legacyLink.waitFor();
    assert.equal(await legacyLink.getAttribute('href'), 'https://example.com/requirement');
    assert.equal(await legacyLink.getAttribute('target'), '_blank');
    const material = workbenchPage.getByRole('button', { name: '部署清单', exact: true });
    await material.click();
    await workbenchPage.getByRole('heading', { name: '隔离部署清单', exact: true }).waitFor();
    await workbenchPage.getByText('核对候选版本', { exact: true }).waitFor();
    assert.equal(new URL(workbenchPage.url()).searchParams.get('task'), task.id);
    await capture(workbenchPage, 'workbench-task-material-preview.png');

    await workbenchPage.getByRole('button', { name: '放大阅读' }).click();
    const enlarged = workbenchPage.getByRole('dialog').last();
    await enlarged.getByRole('heading', { name: '隔离部署清单', exact: true }).waitFor();
    await enlarged.getByRole('button', { name: 'Close' }).click().catch(async () => {
      await workbenchPage.keyboard.press('Escape');
    });
    await workbenchPage.keyboard.press('Escape').catch(() => {});

    await material.click();
    fs.writeFileSync(documentPath, '# 更新后的隔离部署清单\n');
    await material.click();
    await workbenchPage.getByRole('heading', { name: '更新后的隔离部署清单', exact: true }).waitFor();

    const materialMenu = workbenchPage.getByRole('button', { name: '资料操作 部署清单', exact: true });
    await materialMenu.press('Enter');
    const editMaterial = workbenchPage.getByRole('menuitem', { name: '编辑资料', exact: true });
    await editMaterial.waitFor();
    await editMaterial.press('Escape');
    await editMaterial.waitFor({ state: 'hidden' });
    assert.equal(await materialMenu.evaluate((button: HTMLElement) => button === document.activeElement), true);
    assert.equal(await material.isVisible(), true);

    await materialMenu.click();
    await editMaterial.click();
    const editor = workbenchPage.getByRole('dialog', { name: '编辑资料', exact: true });
    await editor.getByRole('textbox', { name: '资料名称', exact: true }).fill('修订清单关联');
    await editor.getByRole('button', { name: /^保\s*存$/ }).click({ timeout: 5000 });
    await workbenchPage.getByRole('button', { name: '修订清单关联', exact: true }).waitFor();
    assert.equal(fs.readFileSync(documentPath, 'utf8'), '# 更新后的隔离部署清单\n');
  });

  await t.test('顶栏进入工作空间与目录，工作台筛选支持资料归属、决策和深链返回', async (subtest: any) => {
    const workbenchPage = await page.context().newPage();
    subtest.after(() => workbenchPage.close());
    const origin = new URL(workspaceUrl).origin;
    const workspaceId = new URL(workspaceUrl).pathname.split('/')[2];
    const endpoint = origin + '/api/v1/development-workbench/tasks';
    await workbenchPage.goto(origin + '/development-workbench');
    const session = await workbenchPage.locator('meta[name="buildr-session"]').getAttribute('content');
    const headers = { origin, 'x-buildr-session': session };

    const unassignedTask = await (await workbenchPage.request.post(endpoint, {
      headers, data: { title: '无空间普通任务', status: 'active', expected: '不显示确认动作' },
    })).json();
    assert.equal(unassignedTask.workspaceIds, undefined);
    const decisionTask = await (await workbenchPage.request.post(endpoint, {
      headers, data: { title: '需决策技术方案', status: 'active', expected: '选择落地方式', workspaceIds: [workspaceId] },
    })).json();
    await workbenchPage.request.patch(endpoint + '/' + decisionTask.id, {
      headers, data: { expectedRevision: decisionTask.revision, attention: { kind: 'decision', reason: '请选择方案 A 或 B' } },
    });

    await workbenchPage.reload();
    const shellWorkspaceName = workbenchPage.locator('#shell-workspace-name');
    assert.equal((await shellWorkspaceName.innerText()).trim(), '全部工作空间');
    const workspaceFilterId = workspaceId.toLowerCase();
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"]`).click();
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    assert.equal((await shellWorkspaceName.innerText()).trim(), '全部工作空间');
    await workbenchPage.getByRole('link', { name: '无空间普通任务', exact: true }).waitFor({ state: 'detached' });
    await workbenchPage.getByRole('link', { name: '部署清单接手任务', exact: true }).waitFor();
    await workbenchPage.getByRole('link', { name: '需决策技术方案', exact: true }).waitFor();

    await workbenchPage.getByRole('tab', { name: '需我处理', exact: true }).click();
    await workbenchPage.getByRole('link', { name: '需决策技术方案', exact: true }).click();
    await workbenchPage.getByRole('button', { name: '提交决策并继续', exact: true }).click();
    await workbenchPage.getByRole('dialog').getByRole('textbox').first().fill('选用方案 A');
    await workbenchPage.getByRole('button', { name: '确认决策', exact: true }).click();
    await workbenchPage.getByRole('dialog').locator('article').getByText('选用方案 A').waitFor();
    await workbenchPage.getByRole('button', { name: '关闭任务详情', exact: true }).click();
    await workbenchPage.getByRole('link', { name: '需决策技术方案', exact: true }).waitFor({ state: 'detached' });

    await workbenchPage.locator('[data-workspace-filter="unassigned"]').click();
    await workbenchPage.locator('[data-workspace-filter="unassigned"][aria-pressed="true"]').waitFor();
    assert.equal((await shellWorkspaceName.innerText()).trim(), '全部工作空间');
    await workbenchPage.getByRole('tab', { name: '全部', exact: true }).click();
    await workbenchPage.getByRole('searchbox', { name: '搜索标题或预期结果' }).fill('部署清单');

    const switcherTrigger = workbenchPage.getByRole('button', { name: '切换工作空间' });
    const switcherPopup = workbenchPage.locator('.workspace-switcher-popup:not(.ant-dropdown-hidden)');
    const topWorkbench = workbenchPage.locator('.development-mode-navigation').getByRole('link', { name: '工作台', exact: true });
    const chooseWorkspace = async (id: string) => {
      await switcherTrigger.click();
      await switcherPopup.locator(`[data-workspace-navigation="${id}"]`).click();
    };
    await chooseWorkspace(workspaceId);
    await workbenchPage.waitForURL(`${origin}/workspaces/${workspaceId}/tasks`);
    await workbenchPage.getByText('browser-e2e', { exact: true }).and(shellWorkspaceName).waitFor();
    await workbenchPage.goBack();
    await workbenchPage.locator('[data-workspace-filter="unassigned"][aria-pressed="true"]').waitFor();
    const afterReturn = new URL(workbenchPage.url());
    assert.equal(afterReturn.pathname, '/development-workbench');
    assert.equal(afterReturn.searchParams.get('workspace'), 'unassigned');
    assert.equal(afterReturn.searchParams.get('status'), 'all');
    assert.equal(afterReturn.searchParams.get('q'), '部署清单');
    assert.equal((await shellWorkspaceName.innerText()).trim(), '全部工作空间');

    await chooseWorkspace('all');
    await workbenchPage.waitForURL(`${origin}/?catalog=1`);
    await workbenchPage.getByRole('button', { name: '添加工作空间', exact: true }).waitFor();
    await workbenchPage.goBack();
    await workbenchPage.locator('[data-workspace-filter="unassigned"][aria-pressed="true"]').waitFor();

    await workbenchPage.getByRole('searchbox', { name: '搜索标题或预期结果' }).fill('');
    await workbenchPage.locator('[data-workspace-filter="unassigned"]').click();
    await workbenchPage.getByRole('tab', { name: '未结束', exact: true }).click();
    await workbenchPage.getByRole('link', { name: '无空间普通任务', exact: true }).click();
    await workbenchPage.getByRole('dialog').getByRole('heading', { name: '无空间普通任务', exact: true }).waitFor();
    assert.equal(await workbenchPage.getByRole('button', { name: '确认通过并完成' }).count(), 0);
    await workbenchPage.getByRole('button', { name: '关闭任务详情', exact: true }).click();

    await workbenchPage.goto(origin + '/development-workbench?' + new URLSearchParams({ embed: 'cindy', locate: decisionTask.id }));
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    assert.equal((await shellWorkspaceName.innerText()).trim(), '全部工作空间');
    await workbenchPage.getByRole('button', { name: '返回原筛选', exact: true }).click();
    await workbenchPage.locator('[data-workspace-filter="unassigned"][aria-pressed="true"]').waitFor();
    assert.equal(new URL(workbenchPage.url()).searchParams.get('workspace'), 'unassigned');
    assert.equal((await shellWorkspaceName.innerText()).trim(), '全部工作空间');

    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"]`).click();
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    const topbar = workbenchPage.locator('.development-topbar');
    assert.equal(await topbar.getByRole('button', { name: 'Agent', exact: true }).count(), 0);
    const topWorkspace = topbar.getByRole('button', { name: '工作空间', exact: true });
    const currentMode = workbenchPage.locator('[aria-current="page"]');
    await topWorkbench.and(currentMode).waitFor();
    await topWorkspace.click();
    await workbenchPage.waitForURL(`${origin}/?catalog=1&embed=cindy`);
    await topWorkspace.and(currentMode).waitFor();
    await topWorkbench.click();
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    await chooseWorkspace(workspaceId);
    await workbenchPage.waitForURL(`${origin}/workspaces/${workspaceId}/tasks?embed=cindy`);
    await workbenchPage.getByText('browser-e2e', { exact: true }).and(shellWorkspaceName).waitFor();
    await topWorkbench.click();
    await topWorkbench.and(currentMode).waitFor();
    await topWorkspace.click();
    await workbenchPage.waitForURL(`${origin}/workspaces/${workspaceId}/tasks?embed=cindy`);
    await topWorkspace.and(currentMode).waitFor();
    await chooseWorkspace('all');
    await workbenchPage.waitForURL(`${origin}/?catalog=1&embed=cindy`);
    await topWorkbench.click();
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    assert.equal(new URL(workbenchPage.url()).searchParams.get('embed'), 'cindy');
  });

  await t.test('工作概览展示活跃任务与待回应事项，提交回应后保存到工作摘要并移出待回应列表', async () => {
    const taskId = 'workbench-cross';
    runtime.createTask(workspaceRoot, {
      taskId,
      title: '跨项目协同任务',
      intent: '工作台跨项目目标，验证概览活跃列表与待回应流程。',
      projects: ['demo'],
      services: ['demo/api'],
      changes: [],
    });
    runtime.recordTaskWorkContext(workspaceRoot, taskId, {
      expectedContextDigest: 'absent',
      progress: '已完成接口字段梳理。',
      nextStep: '确认按共同方向推进。',
      attention: { kind: 'decision', reason: '请确认概览页待回应事项是否保存到工作摘要。' },
    });

    await page.goto(`${workspaceUrl}/overview`);
    await page.locator('#workbench-overview').waitFor({ state: 'visible' });
    await page.locator(`#workbench-active [data-workbench-task="${taskId}"]`).waitFor({ state: 'visible' });
    const card = page.locator(`#workbench-attention [data-attention-task="${taskId}"]`);
    await card.waitFor({ state: 'visible' });
    await capture(page, 'workbench-overview.png');

    await card.getByRole('link', { name: '跨项目协同任务', exact: true }).click();
    await page.waitForURL(`${workspaceUrl}/tasks`);
    await page.locator('#task-detail-id').filter({ hasText: taskId }).waitFor({ state: 'visible' });

    await page.locator('#task-attention-respond').click();
    await page.locator('#task-attention-response-input').fill('同意按共同方向推进。');
    await page.locator('#task-context-save').click();
    await page.locator('#task-attention-response').filter({ hasText: '同意按共同方向推进。' }).waitFor({ state: 'visible' });
    assert.equal(await page.locator('#task-attention').count(), 0);

    await page.goto(`${workspaceUrl}/overview`);
    await page.locator('#workbench-overview').waitFor({ state: 'visible' });
    assert.equal(await page.locator(`#workbench-attention [data-attention-task="${taskId}"]`).count(), 0);
    assert.equal(runtime.inspectTask(workspaceRoot, taskId).record.status, 'active');
  });

  await t.test('其他工作空间概览保持隔离且呈现真实空态', async () => {
    await page.goto(`${otherWorkspaceUrl}/overview`);
    await page.locator('#workbench-overview').waitFor({ state: 'visible' });
    await page.locator('#workbench-attention').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-attention-task], [data-workbench-task]').count(), 0);
    assert.doesNotMatch(await page.locator('#workbench-resources').innerText(), /收藏的演示项目|跨项目协同任务/);
  });

  await t.test('工作台按原设备关联会话、显示标题和 PR 跟进', async (subtest: any) => {
    const view = await page.context().newPage();
    subtest.after(() => view.close());
    const origin = new URL(workspaceUrl).origin;
    const endpoint = origin + '/api/v1/development-workbench/tasks';
    const requests: Array<{ sessionId: string; deviceId?: string }> = [];
    const token = randomBytes(32).toString('hex');
    let legacy = false;
    const cindy = createServer(async (request, response) => {
      if (request.headers.authorization !== 'Bearer ' + token) {
        response.writeHead(403).end('{}');
        return;
      }
      let json = '';
      for await (const chunk of request) json += chunk.toString();
      const payload = JSON.parse(json);
      response.setHeader('Content-Type', 'application/json');
      if (request.url?.endsWith('/sessions')) {
        response.end(JSON.stringify({
          sessions: payload.targets.map((target: { deviceId?: string }) => ({
            ...target, available: true, workspaceName: null,
            ...(!legacy && { title: target.deviceId === 'desk' ? '远程原会话' : '修正方案三全系列客户运费确认', pullRequests: [{
              url: 'https://github.com/synthetic/example/pull/' + (target.deviceId === 'desk' ? '42' : '41'),
              followUpStatus: target.deviceId === 'desk' ? 'active' : 'paused',
            }] }),
          })),
        }));
      } else if (request.url?.endsWith('/open')) {
        requests.push(payload);
        response.end(JSON.stringify({ navigationRequested: true }));
      } else response.writeHead(404).end('{}');
    });
    const binding = fs.mkdtempSync(path.join(os.tmpdir(), 'buildr-test-cindy-'));
    const previous = process.env.BUILDR_CINDY_WORKBENCH_BINDING;
    subtest.after(async () => {
      if (previous === undefined) delete process.env.BUILDR_CINDY_WORKBENCH_BINDING;
      else process.env.BUILDR_CINDY_WORKBENCH_BINDING = previous;
      await new Promise<void>(resolve => cindy.close(() => resolve()));
      fs.rmSync(binding, { recursive: true, force: true });
    });
    cindy.listen(0, '127.0.0.1');
    await once(cindy, 'listening');
    const address = cindy.address();
    assert(address && typeof address !== 'string');
    const descriptor = path.join(binding, 'paired.json');
    fs.writeFileSync(descriptor, JSON.stringify({ version: 1, port: address.port, token }), { mode: 0o600 });
    process.env.BUILDR_CINDY_WORKBENCH_BINDING = descriptor;

    const workbench = origin + '/development-workbench';
    await view.goto(workbench);
    const session = await view.locator('meta[name="buildr-session"]').getAttribute('content');
    const headers = { origin, 'x-buildr-session': session };
    const created = await view.request.post(endpoint, { headers, data: { title: 'PR 跟进验收任务', expected: '查看原有绑定' } });
    assert.equal(created.status(), 201);
    let task = await created.json();
    for (const target of [{ sessionId: 'same-id', label: '方案三全系列运费修正' }, { sessionId: 'same-id', deviceId: 'desk', label: '远程执行' }]) {
      const linked = await view.request.patch(endpoint + '/' + task.id, {
        headers, data: { expectedRevision: task.revision, addExecutionSession: target },
      });
      assert.equal(linked.status(), 200);
      task = await linked.json();
    }
    await view.goto(workbench + '?task=' + task.id);
    await view.getByRole('button', { name: /执行会话/ }).click();
    const rows = view.locator('li.development-association-row');
    const remoteRow = rows.filter({ hasText: 'desk · same-id' });
    const localRow = rows.filter({ hasText: '本机 · same-id' });
    await remoteRow.getByText('远程原会话', { exact: true }).waitFor();
    await localRow.getByText('修正方案三全系列客户运费确认', { exact: true }).waitFor();
    await view.getByRole('button', { name: '关联会话', exact: true }).click();
    const association = view.getByRole('dialog', { name: '关联执行会话' });
    await association.getByLabel('Cindy 会话 ID').fill('cindy://session/new-id?device=desk');
    assert.equal(await association.getByLabel('Cindy 会话 ID').inputValue(), 'new-id');
    assert.equal(await association.getByLabel('设备 ID').inputValue(), 'desk');
    await capture(view, 'workbench-session-association.png');
    await association.getByRole('button', { name: /^保\s*存$/ }).click({ timeout: 5000 });
    await association.waitFor({ state: 'hidden' });
    const newRow = rows.filter({ hasText: 'desk · new-id' });
    await newRow.getByText('远程原会话', { exact: true }).waitFor();
    await newRow.getByRole('button', { name: '会话操作 远程原会话' }).click();
    await view.getByRole('menuitem', { name: '改显示名' }).click();
    const rename = view.getByRole('dialog', { name: '更改会话显示名' });
    await rename.getByLabel('显示名').fill('显式改名');
    await rename.getByRole('button', { name: /^保\s*存$/ }).click({ timeout: 5000 });
    await newRow.getByText('显式改名', { exact: true }).waitFor();
    const pr = remoteRow.getByRole('link', { name: 'synthetic/example #42' });
    await pr.waitFor();
    assert.equal(await pr.getAttribute('href'), 'https://github.com/synthetic/example/pull/42');
    assert.equal(await pr.getAttribute('target'), '_blank');
    await remoteRow.getByText('跟进中', { exact: true }).waitFor();
    await localRow.getByText('跟进已暂停', { exact: true }).waitFor();
    await Promise.all([
      view.waitForResponse((response: any) => response.url().endsWith('/cindy/open') && response.ok()),
      remoteRow.getByRole('button', { name: '打开会话', exact: true }).click(),
    ]);
    assert.deepEqual(requests, [{ sessionId: 'same-id', deviceId: 'desk' }]);
    await capture(view, 'workbench-pr-follow-up.png');
    legacy = true;
    const describe = view.waitForResponse((response: any) => response.url().endsWith('/cindy/sessions') && response.ok());
    await view.reload();
    await describe;
    await view.getByRole('button', { name: /执行会话/ }).click();
    await remoteRow.getByText('远程执行', { exact: true }).waitFor();
    await localRow.getByText('方案三全系列运费修正', { exact: true }).waitFor();
    await newRow.getByText('显式改名', { exact: true }).waitFor();
    await view.getByRole('button', { name: '关联会话', exact: true }).click();
    await association.getByLabel('Cindy 会话 ID').fill('offline-id');
    await association.getByRole('button', { name: /^保\s*存$/ }).click({ timeout: 5000 });
    await association.getByText('未能读取 Cindy 会话标题，请填写显示名后保存。', { exact: true }).waitFor();
    await association.getByLabel('显示名').fill('离线备用名称');
    await association.getByRole('button', { name: /^保\s*存$/ }).click({ timeout: 5000 });
    await rows.filter({ hasText: '本机 · offline-id' }).getByText('离线备用名称', { exact: true }).waitFor();
    assert.equal(await remoteRow.getByRole('link', { name: 'synthetic/example #42' }).count(), 0);
    await Promise.all([
      view.waitForResponse((response: any) => response.url().endsWith('/cindy/open') && response.ok()),
      remoteRow.getByRole('button', { name: '打开会话', exact: true }).click(),
    ]);
    assert.deepEqual(requests, [{ sessionId: 'same-id', deviceId: 'desk' }, { sessionId: 'same-id', deviceId: 'desk' }]);
  });
}
