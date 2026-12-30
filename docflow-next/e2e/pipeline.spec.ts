import { expect, test } from '@playwright/test';

test('renders operational pipeline board, moves with undo, gates terminal decision, and uses detail drawer', async ({
  page,
}) => {
  await page.goto('/');

  await page.getByRole('button', { name: 'ProcessBoard (Pipeline de Talentos)' }).click();

  // Verify SLA summary strip, filter bar, and 7 Kanban columns render cleanly
  await expect(page.getByRole('region', { name: 'Resumo de SLA do pipeline' })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole('region', { name: 'Filtros do pipeline' })).toBeVisible();
  const board = page.getByLabel('Quadro Kanban de processos');
  await expect(board).toBeVisible();
  await expect(board.locator('.pipeline-column')).toHaveCount(7);
  await expect(board.getByText('Bloqueado', { exact: true })).toHaveCount(0);
  await expect(page.locator('.pipeline-pii-alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Importar CSV' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Explicabilidade LGPD' })).toHaveCount(0);
  const columnWidths = await board.locator('.pipeline-column').evaluateAll((columns) =>
    columns.map((column) => Math.round(column.getBoundingClientRect().width)),
  );
  expect(columnWidths).toEqual(Array(7).fill(256));
  await expect(page.locator('.pipeline-board-viewport')).toHaveCSS('overflow-x', 'auto');

  // Move PROC_001 (Camila R.) from triagem -> entrevista via <select>
  const procSelect = page.getByLabel('Etapa de Camila R.');
  await expect(procSelect).toHaveValue('triagem', { timeout: 10_000 });
  await procSelect.selectOption('entrevista');

  // Verify undo toast appears and click Desfazer
  const undoToast = page.locator('.pipeline-undo-toast');
  await expect(undoToast).toBeVisible({ timeout: 10_000 });
  await undoToast.getByRole('button', { name: 'Desfazer' }).click();

  // Card returns to triagem
  await expect(page.getByLabel('Etapa de Camila R.')).toHaveValue('triagem', {
    timeout: 10_000,
  });

  // The same authorized move is available through visual drag-and-drop and remains undoable
  const camilaCard = page.locator('.pipeline-card', { hasText: 'Camila R.' }).first();
  const interviewColumn = board
    .locator('.pipeline-column')
    .filter({ hasText: 'Entrevista' })
    .first();
  await camilaCard.dragTo(interviewColumn);
  await expect(undoToast).toBeVisible({ timeout: 10_000 });
  await undoToast.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByLabel('Etapa de Camila R.')).toHaveValue('triagem', {
    timeout: 10_000,
  });

  // Select terminal stage recusado -> confirmation modal opens with disabled confirm button until checked
  await page.getByLabel('Etapa de Camila R.').selectOption('recusado');
  const confirmDialog = page.getByRole('dialog', { name: /Confirmar decisão definitiva/i });
  await expect(confirmDialog).toBeVisible({ timeout: 10_000 });

  const reasonField = confirmDialog.getByLabel('Motivo (opcional)');
  const confirmBtn = confirmDialog.getByRole('button', { name: 'Confirmar movimentação' });
  await expect(reasonField).toBeFocused();
  await expect(confirmBtn).toBeDisabled();
  await expect.poll(() =>
    procSelect.evaluate((element) => element.closest('[inert]') !== null),
  ).toBe(true);

  await page.keyboard.press('Shift+Tab');
  await expect(confirmDialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(reasonField).toBeFocused();

  await confirmDialog.getByRole('checkbox').check();
  await expect(confirmBtn).toBeEnabled();

  // Escape cancels safely and restores focus without closing PROC_001.
  await page.keyboard.press('Escape');
  await expect(confirmDialog).toBeHidden();
  await expect(procSelect).toHaveValue('triagem');
  await expect(procSelect).toBeFocused();

  // Open Abrir detalhes drawer on PROC_001 (Camila R.)
  await camilaCard.getByRole('button', { name: 'Abrir detalhes' }).click();

  const drawer = page.getByRole('dialog', { name: 'Camila R.' });
  await expect(drawer).toBeVisible({ timeout: 10_000 });

  // Add a clean note in Notas tab
  const noteText = `Nota E2E objetiva ${Date.now()}`;
  await drawer.getByRole('tab', { name: 'Notas' }).click();
  await drawer.getByLabel('Conteúdo da nota').fill(noteText);
  await drawer.getByRole('button', { name: 'Adicionar nota' }).click();
  await expect(drawer.locator('.pipeline-item-card', { hasText: noteText })).toBeVisible({
    timeout: 10_000,
  });

  // Add a task in Tarefas tab
  const taskText = `Tarefa E2E ${Date.now()}`;
  await drawer.getByRole('tab', { name: 'Tarefas' }).click();
  await drawer.getByLabel('Título').fill(taskText);
  await drawer.getByRole('button', { name: 'Criar tarefa' }).click();
  await expect(drawer.locator('.pipeline-item-card', { hasText: taskText })).toBeVisible({
    timeout: 10_000,
  });

  // Check Histórico timeline renders movement entries (from our move + undo)
  await drawer.getByRole('tab', { name: 'Histórico' }).click();
  await expect(drawer.locator('.pipeline-timeline-item').first()).toBeVisible({
    timeout: 10_000,
  });

  // Close drawer cleanly
  await drawer.getByRole('button', { name: 'Fechar' }).click();
  await expect(drawer).toBeHidden();
});

test('rolls back and reconciles failed process movements without showing success', async ({
  page,
}) => {
  type PatchFailure =
    | { kind: 'http'; status: 403 | 409 | 422; body: Record<string, unknown>; message: string }
    | { kind: 'body'; message: string }
    | { kind: 'network'; message: string };

  let activeFailure: PatchFailure | null = null;
  await page.route('**/api/processes*', async (route) => {
    if (route.request().method() !== 'PATCH' || !activeFailure) {
      await route.continue();
      return;
    }
    if (activeFailure.kind === 'network') {
      await route.abort('failed');
      return;
    }
    if (activeFailure.kind === 'body') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: 'not-json',
      });
      return;
    }
    await route.fulfill({
      status: activeFailure.status,
      contentType: 'application/json',
      body: JSON.stringify(activeFailure.body),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ProcessBoard (Pipeline de Talentos)' }).click();
  const processStage = page.getByLabel('Etapa de Camila R.');
  await expect(processStage).toHaveValue('triagem', { timeout: 10_000 });

  const failures: PatchFailure[] = [
    {
      kind: 'http',
      status: 403,
      body: { error: { code: 'forbidden', message: 'Permissão revogada.' } },
      message: 'Permissão revogada.',
    },
    {
      kind: 'http',
      status: 409,
      body: { error: 'Conflito de versão.', code: 'conflict' },
      message: 'Conflito de versão.',
    },
    {
      kind: 'http',
      status: 422,
      body: { error: 'Dados inválidos.', code: 'validation_error' },
      message: 'Dados inválidos.',
    },
    { kind: 'body', message: 'resposta inválida' },
    { kind: 'network', message: 'Erro de rede' },
  ];

  for (const failure of failures) {
    activeFailure = failure;
    await processStage.selectOption('entrevista');
    await expect(page.getByRole('alert')).toContainText(failure.message, {
      timeout: 10_000,
    });
    await expect(processStage).toHaveValue('triagem', { timeout: 10_000 });
    await expect(page.locator('.pipeline-undo-toast')).toBeHidden();
    await page
      .getByRole('button', { name: 'Dispensar aviso de movimentação' })
      .click();
  }
});
