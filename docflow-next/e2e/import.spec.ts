import { expect, test } from '@playwright/test';

test('imports a CSV file through the 4-step wizard with PII blocking and explicit confirmation', async ({ page }) => {
  await page.route('**/api/integrations', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          integration_id: 'INT_CSV_E2E',
          display_name: 'CSV E2E Talentos',
          source_type: 'csv',
          status: 'connected',
        },
      ]),
    });
  });
  await page.goto('/');

  // Step 1: The composer is the only visible attachment entry point and preloads the exact CSV File.
  const csvContent = [
    'external_id,display_name,role,seniority,skills,summary,email',
    'E2E_001,Marina Costa,Backend Engineer,senior,"TypeScript, AWS",Experiência com APIs escaláveis,marina@exemplo.com.br',
    'E2E_002,Rafael Pires,Data Engineer,pleno,"Python, SQL",CPF 123.456.789-00 no resumo,rafael@exemplo.com.br',
  ].join('\n');

  await page.getByLabel('Anexar PDF ou CSV', { exact: true }).setInputFiles({
    name: 'talentos.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csvContent, 'utf8'),
  });

  const wizard = page.getByRole('dialog', { name: /Importar CSV/i });
  await expect(wizard).toBeVisible();
  await expect(wizard.getByText('talentos.csv', { exact: true })).toBeVisible();
  await wizard.getByRole('button', { name: 'Enviar e analisar CSV' }).click();

  // Step 2: Verify blocked-header warning banner appears and generate preview.
  const blockedBanner = wizard.getByRole('region', { name: 'Colunas bloqueadas por segurança' });
  await expect(blockedBanner).toBeVisible({ timeout: 10_000 });
  await expect(blockedBanner).toContainText('email');
  await wizard.getByRole('button', { name: 'Gerar preview' }).click();

  // Step 3: Verify preview summary shows Novos and PII bloqueada counts, then proceed to Step 4.
  await expect(wizard.locator('.import-summary-pills .pill.create')).toContainText('1');
  await expect(wizard.locator('.import-summary-pills .pill.create')).toContainText('Novos');
  await expect(wizard.locator('.import-summary-pills .pill.pii')).toContainText('1');
  await expect(wizard.locator('.import-summary-pills .pill.pii')).toContainText('PII bloqueada');

  const previewTable = wizard.locator('.import-preview-table');
  await expect(previewTable.locator('th')).toHaveText(['Status', 'Candidato', 'Validação', 'Ação']);
  await expect(wizard.locator('.import-preview-table-wrap')).toHaveCSS('overflow-x', 'auto');
  const piiBlockedRow = previewTable.locator('tbody tr.pii-blocked', { hasText: 'pii_blocked' });
  await expect(piiBlockedRow).toBeVisible();
  await expect(piiBlockedRow).toContainText('Dados ocultados pelo servidor');
  await expect(piiBlockedRow).not.toContainText('123.456.789-00');
  await expect(piiBlockedRow).not.toContainText('rafael@exemplo.com.br');
  await wizard.getByRole('button', { name: 'Avançar para confirmação' }).click();

  // Step 4: Publish button must start disabled until explicit confirmation checkbox is checked.
  const publishButton = wizard.getByRole('button', { name: 'Publicar talentos' });
  await expect(publishButton).toBeDisabled();

  await wizard.getByRole('checkbox', {
    name: /Confirmo que revisei o preview e autorizo a publicação/i,
  }).check();
  await expect(publishButton).toBeEnabled();
  await publishButton.click();

  // Verify reconciled Sync Run receipt appears.
  const receipt = wizard.locator('.import-receipt');
  await expect(receipt).toBeVisible({ timeout: 10_000 });
  await expect(receipt).toContainText(/RUN_/);
  await expect(receipt).toContainText('Recebidos');
  await expect(receipt).toContainText('Criados');
  await expect(receipt).toContainText('Erros');
});
