import { expect, test, type Locator, type Page } from '@playwright/test';

const viewports = [
  { name: 'desktop-wide', width: 1440, height: 900 },
  { name: 'desktop', width: 1280, height: 720 },
  { name: 'lg', width: 1024, height: 768 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

const railViews = [
  'Ártemis Chat & Recrutamento Auditável',
  'ContextualConstellation (Grafo)',
  'ProcessBoard (Pipeline de Talentos)',
  'Arquitetura & Segurança (Audit Logs)',
] as const;

async function expectNoBodyOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.body.scrollWidth,
    clientWidth: document.body.clientWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth);
}

async function expectNoOverlap(first: Locator, second: Locator) {
  const firstBox = await first.boundingBox();
  const secondBox = await second.boundingBox();
  expect(firstBox).not.toBeNull();
  expect(secondBox).not.toBeNull();
  if (!firstBox || !secondBox) return;

  const overlaps =
    firstBox.x < secondBox.x + secondBox.width &&
    firstBox.x + firstBox.width > secondBox.x &&
    firstBox.y < secondBox.y + secondBox.height &&
    firstBox.y + firstBox.height > secondBox.y;
  expect(overlaps).toBe(false);
}

for (const viewport of viewports) {
  test(`${viewport.name} shell keeps the header, rail, four views, and canvas within the viewport`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/');

    const shell = page.locator('.docflow-shell-root');
    const header = page.locator('header').first();
    const rail = page
      .getByRole('button', { name: 'Ártemis Chat & Recrutamento Auditável' })
      .locator('xpath=ancestor::aside[1]');
    const main = page.locator('main');
    const hrConsole = page.locator('aside[aria-label="HR Console"]');

    await expect(shell).toBeVisible();
    await expect(header).toBeVisible();
    await expect(header).toHaveCSS('height', '56px');
    await expect(rail).toHaveCSS('width', '48px');
    await expect.poll(() => shell.evaluate((element) => element.getBoundingClientRect().height)).toBe(
      viewport.height,
    );
    await expect.poll(() => header.evaluate((element) => element.getBoundingClientRect().top)).toBe(0);
    await expectNoBodyOverflow(page);

    if (viewport.width < 1024) {
      await expect(hrConsole).toBeHidden();
      await page.getByRole('button', { name: 'Abrir ou fechar HR Console' }).click();
      await expect(hrConsole).toBeVisible();
      await hrConsole.getByRole('button', { name: 'Fechar HR Console' }).click();
      await expect(hrConsole).toBeHidden();
    } else {
      await expect(hrConsole).toBeVisible();
    }

    for (const name of railViews) {
      await expect(page.getByRole('button', { name })).toBeVisible();
    }
    if (viewport.width >= 1024) {
      for (const name of ['Ártemis Chat', 'Constelação', 'Pipeline', 'Arquitetura']) {
        await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
      }
    }

    await page.getByRole('button', { name: railViews[0] }).click();
    const chatHeading = page.getByRole('heading', { name: 'Recrutamento Auditável' });
    await expect(chatHeading).toBeVisible();
    const canvasHeading = page.getByRole('heading', { name: 'Recrutamento Auditável Pronto' });
    if (viewport.width >= 768) {
      await expect(canvasHeading).toBeVisible();
      await expectNoOverlap(chatHeading, canvasHeading);
    } else {
      await expect(canvasHeading).toBeHidden();
    }

    await page.getByRole('button', { name: railViews[1] }).click();
    const constellation = page.getByRole('region', {
      name: 'Constelação contextual de vagas e talentos',
    });
    await expect(constellation).toBeVisible({ timeout: 10_000 });
    await expectNoOverlap(header, constellation);
    await expectNoOverlap(rail, constellation);
    await expectNoBodyOverflow(page);

    await page.getByRole('button', { name: railViews[2] }).click();
    const pipeline = page.getByLabel('Quadro Kanban de processos');
    await expect(pipeline).toBeVisible({ timeout: 10_000 });
    await expectNoOverlap(header, pipeline);
    await expectNoOverlap(rail, pipeline);
    await expectNoBodyOverflow(page);

    await page.getByRole('button', { name: railViews[3] }).click();
    const architecture = page.getByRole('heading', {
      name: 'Arquitetura em Camadas · DocFlow',
    });
    await expect(architecture).toBeVisible();
    await expectNoOverlap(header, architecture);
    await expectNoOverlap(rail, architecture);
    await expectNoOverlap(header, main);
    await expectNoOverlap(rail, main);
    if (viewport.width >= 1024) await expectNoOverlap(main, hrConsole);
    await expectNoBodyOverflow(page);
  });
}

test('mobile HR Console opens as a modal drawer with backdrop and closes on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const drawer = page.getByRole('dialog', { name: 'HR Console', exact: true });
  const backdrop = page.getByRole('button', { name: 'Fechar HR Console pelo plano de fundo' });
  await expect(drawer).toBeHidden();
  await expect(backdrop).toBeHidden();

  await page.getByRole('button', { name: 'Abrir ou fechar HR Console' }).click();
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  await expect(backdrop).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Fechar HR Console' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(backdrop).toBeHidden();
  await expect(page.getByRole('button', { name: 'Abrir ou fechar HR Console' })).toBeFocused();

  await page.getByRole('button', { name: 'Abrir ou fechar HR Console' }).click();
  await expect(drawer).toBeVisible();
  await expect(backdrop).toBeVisible();
  await backdrop.click({ position: { x: 8, y: 8 } });
  await expect(drawer).toBeHidden();
  await expectNoBodyOverflow(page);
});

for (const viewport of [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 768, height: 1024 },
]) {
  test(`${viewport.name} HR Console starts closed and closes by backdrop, close button, and Escape`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/');

    const toggle = page.getByRole('button', { name: 'Abrir ou fechar HR Console' });
    const drawer = page.getByRole('dialog', { name: 'HR Console', exact: true });
    const backdrop = page.getByRole('button', { name: 'Fechar HR Console pelo plano de fundo' });
    const chatInput = page.getByRole('textbox', { name: 'Mensagem para a Ártemis' });

    await expect(drawer).toBeHidden();
    await expect(backdrop).toBeHidden();

    await chatInput.fill(`texto preservado no ${viewport.name}`);
    await expect(chatInput).toHaveValue(`texto preservado no ${viewport.name}`);

    await toggle.click();
    await expect(drawer).toBeVisible();
    await expect(backdrop).toBeVisible();
    await expect(chatInput).toHaveValue(`texto preservado no ${viewport.name}`);
    await backdrop.click({ position: { x: 8, y: 8 } });
    await expect(drawer).toBeHidden();

    await toggle.click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'Fechar HR Console' }).click();
    await expect(drawer).toBeHidden();

    await toggle.click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(backdrop).toBeHidden();
    await expect(chatInput).toHaveValue(`texto preservado no ${viewport.name}`);
  });
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 720 },
  { name: 'desktop-wide', width: 1440, height: 900 },
]) {
  test(`${viewport.name} HR Console starts open and manual close remains closed`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/');

    const hrConsole = page.locator('aside[aria-label="HR Console"]');

    await expect(hrConsole).toBeVisible();
    await hrConsole.getByRole('button', { name: 'Fechar HR Console' }).click();
    await expect(hrConsole).toBeHidden();

    await page.waitForTimeout(250);
    await expect(hrConsole).toBeHidden();
  });
}

for (const transition of [
  {
    name: 'mobile to desktop',
    initial: { width: 390, height: 844 },
    resized: { width: 1280, height: 720 },
  },
  {
    name: 'desktop to mobile',
    initial: { width: 1280, height: 720 },
    resized: { width: 390, height: 844 },
  },
]) {
  test(`${transition.name} live resize preserves a closed HR Console and chat text`, async ({ page }) => {
    await page.setViewportSize(transition.initial);
    await page.goto('/');

    const toggle = page.getByRole('button', { name: 'Abrir ou fechar HR Console' });
    const hrConsole = page.locator('aside[aria-label="HR Console"]');
    const chatInput = page.getByRole('textbox', { name: 'Mensagem para a Ártemis' });

    await chatInput.fill(`texto antes de ${transition.name}`);

    if (transition.initial.width >= 1024) {
      await expect(hrConsole).toBeVisible();
      await hrConsole.getByRole('button', { name: 'Fechar HR Console' }).click();
      await expect(hrConsole).toBeHidden();
    } else {
      await expect(hrConsole).toBeHidden();
    }

    await page.setViewportSize(transition.resized);
    await expect(hrConsole).toBeHidden();
    await expect(chatInput).toHaveValue(`texto antes de ${transition.name}`);

    await page.waitForTimeout(250);
    await expect(hrConsole).toBeHidden();
    await expect(chatInput).toHaveValue(`texto antes de ${transition.name}`);
  });
}

test('tablet to desktop live resize does not reopen the HR Console or remount chat', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto('/');

  const hrConsole = page.locator('aside[aria-label="HR Console"]');
  const chatInput = page.getByRole('textbox', { name: 'Mensagem para a Ártemis' });

  await expect(hrConsole).toBeHidden();
  await chatInput.fill('texto durante resize tablet para desktop');

  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(hrConsole).toBeHidden();
  await expect(chatInput).toHaveValue('texto durante resize tablet para desktop');

  await page.waitForTimeout(250);
  await expect(hrConsole).toBeHidden();
  await expect(chatInput).toHaveValue('texto durante resize tablet para desktop');
});

test('reduced motion stops the idle canvas pulse', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');

  const pulse = page.locator('.animate-pulse-ring');
  await expect(pulse).toBeVisible();
  const runningInfiniteAnimations = await pulse.evaluate((element) =>
    element.getAnimations().filter(
      (animation) =>
        animation.playState === 'running' &&
        animation.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY,
    ).length,
  );
  expect(runningInfiniteAnimations).toBe(0);
});

test('intercepted notifications expose loading, error, retry, and empty states', async ({ page }) => {
  let requestCount = 0;
  await page.route('**/api/notifications?**', async (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Notificações indisponíveis.' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: /Notificações de Auditoria/ }).click();
  const menu = page.getByRole('dialog', { name: 'Notificações não lidas' });
  await expect(menu.getByRole('status')).toContainText('Carregando notificações');
  await expect(menu.getByRole('alert')).toContainText('Notificações indisponíveis');
  await menu.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(menu.getByRole('status')).toContainText('Nenhuma notificação não lida');
  expect(requestCount).toBeGreaterThanOrEqual(2);
});
