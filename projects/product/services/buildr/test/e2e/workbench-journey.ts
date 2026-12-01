import assert from 'node:assert/strict';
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
    await workbenchPage.getByRole('button', { name: '刷新开发工作台' }).click();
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
    await legacyLink.waitFor();
    assert.equal(await legacyLink.getAttribute('href'), 'https://example.com/requirement');
    assert.equal(await legacyLink.getAttribute('target'), '_blank');
    const headings = await workbenchPage.getByRole('dialog').getByRole('heading').allTextContents();
    assert.ok(headings.indexOf('任务资料') >= 0 && headings.indexOf('任务资料') < headings.indexOf('下一步'));
    assert.ok(headings.indexOf('下一步') < headings.indexOf('执行会话'));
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

  await t.test('工作空间筛选兼容资料派生归属、需我处理支持决策且深链接可返回原筛选', async (subtest: any) => {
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
    assert.equal((await shellWorkspaceName.innerText()).trim(), 'browser-e2e');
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
    assert.equal((await shellWorkspaceName.innerText()).trim(), '未关联');
    await workbenchPage.getByRole('tab', { name: '全部', exact: true }).click();
    await workbenchPage.getByRole('searchbox', { name: '搜索标题或预期结果' }).fill('部署清单');

    const switcherTrigger = workbenchPage.locator('.workspace-switcher');
    const switcherPopup = workbenchPage.locator('.workspace-switcher-popup:not(.ant-dropdown-hidden)');
    await switcherTrigger.click();
    await switcherPopup.waitFor({ state: 'visible' });
    assert.equal(await switcherPopup.locator('[data-action="open-workspace-tasks"]').count(), 0);
    await switcherPopup.locator('[data-action="open-workspace-catalog"]').waitFor({ state: 'visible' });
    await switcherPopup.locator(`[data-workbench-workspace-option="${workspaceFilterId}"]`).click();
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    const afterTopbarSelect = new URL(workbenchPage.url());
    assert.equal(afterTopbarSelect.pathname, '/development-workbench');
    assert.equal(afterTopbarSelect.searchParams.get('workspace'), workspaceFilterId);
    assert.equal(afterTopbarSelect.searchParams.get('status'), 'all');
    assert.equal(afterTopbarSelect.searchParams.get('q'), '部署清单');
    assert.equal((await shellWorkspaceName.innerText()).trim(), 'browser-e2e');
    await workbenchPage.getByRole('link', { name: '部署清单接手任务', exact: true }).waitFor();

    await switcherTrigger.click();
    await switcherPopup.waitFor({ state: 'visible' });
    await switcherPopup.locator('[data-action="open-workspace-tasks"]').waitFor({ state: 'visible' });
    await switcherPopup.locator('[data-workbench-workspace-option="all"]').click();
    await workbenchPage.locator('[data-workspace-filter="all"][aria-pressed="true"]').waitFor();
    const afterTopbarAll = new URL(workbenchPage.url());
    assert.equal(afterTopbarAll.pathname, '/development-workbench');
    assert.equal(afterTopbarAll.searchParams.has('workspace'), false);
    assert.equal(afterTopbarAll.searchParams.get('status'), 'all');
    assert.equal(afterTopbarAll.searchParams.get('q'), '部署清单');
    assert.equal((await shellWorkspaceName.innerText()).trim(), '全部工作空间');

    await workbenchPage.getByRole('searchbox', { name: '搜索标题或预期结果' }).fill('');
    await workbenchPage.locator('[data-workspace-filter="unassigned"]').click();
    await workbenchPage.getByRole('tab', { name: '未结束', exact: true }).click();
    await workbenchPage.getByRole('link', { name: '无空间普通任务', exact: true }).click();
    await workbenchPage.getByRole('dialog').getByRole('heading', { name: '无空间普通任务', exact: true }).waitFor();
    assert.equal(await workbenchPage.getByRole('button', { name: '确认通过并完成' }).count(), 0);
    await workbenchPage.getByRole('button', { name: '关闭任务详情', exact: true }).click();

    await workbenchPage.goto(origin + '/development-workbench?' + new URLSearchParams({ embed: 'cindy', locate: decisionTask.id }));
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    assert.equal((await shellWorkspaceName.innerText()).trim(), 'browser-e2e');
    await workbenchPage.getByRole('button', { name: '返回原筛选', exact: true }).click();
    await workbenchPage.locator('[data-workspace-filter="unassigned"][aria-pressed="true"]').waitFor();
    assert.equal(new URL(workbenchPage.url()).searchParams.get('workspace'), 'unassigned');
    assert.equal((await shellWorkspaceName.innerText()).trim(), '未关联');

    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"]`).click();
    await workbenchPage.locator(`[data-workspace-filter="${workspaceFilterId}"][aria-pressed="true"]`).waitFor();
    await switcherTrigger.click();
    await switcherPopup.waitFor({ state: 'visible' });
    await switcherPopup.locator('[data-action="open-workspace-tasks"]').click();
    await workbenchPage.waitForURL(`${origin}/workspaces/${workspaceId}/tasks`);
    assert.equal((await shellWorkspaceName.innerText()).trim(), 'browser-e2e');
    await switcherTrigger.click();
    await switcherPopup.waitFor({ state: 'visible' });
    await switcherPopup.locator('.ant-dropdown-menu-item').filter({ hasText: '全部工作空间' }).click();
    await workbenchPage.waitForURL(`${origin}/?catalog=1`);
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
}
