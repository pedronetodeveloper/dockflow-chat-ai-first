import { expect, test } from '@playwright/test';

test('renders contextual constellation, switches density and min_score, focuses JOB_101, and toggles reduced motion', async ({
  page,
}) => {
  await page.goto('/');

  await page.getByRole('button', { name: 'ContextualConstellation (Grafo)' }).click();

  const root = page.getByRole('region', {
    name: 'Constelação contextual de vagas e talentos',
  });
  await expect(root).toBeVisible({ timeout: 10_000 });

  // Verify SVG map, legend (noting global shortlist flag), and synchronized relation cards render
  const svgMap = root.getByRole('img', { name: /Mapa de relações com/i });
  await expect(svgMap).toBeVisible({ timeout: 10_000 });

  const legend = root.getByLabel('Legenda da constelação');
  await expect(legend).toBeVisible();
  await expect(legend).toContainText(/shortlist \(flag global do talento/i);

  const cards = root.getByRole('region', {
    name: 'Lista sincronizada de vagas e talentos',
  });
  await expect(cards).toBeVisible();
  await expect(cards.locator('.ctx-constellation-card').first()).toBeVisible();

  // Switch density Compacta -> Expandida
  const compactBtn = root.getByRole('button', { name: 'Compacta' });
  const expandedBtn = root.getByRole('button', { name: 'Expandida' });
  await compactBtn.click();
  await expect(compactBtn).toHaveAttribute('aria-pressed', 'true');
  await expandedBtn.click();
  await expect(expandedBtn).toHaveAttribute('aria-pressed', 'true');

  // Adjust min_score slider
  const minScoreSlider = root.getByLabel('Score mínimo para exibir matches fortes');
  await minScoreSlider.fill('80');
  await expect(minScoreSlider).toHaveValue('80');

  // Click JOB_101 node to focus and verify inspector quick actions
  const jobNode = root.getByRole('button', { name: /Vaga .*JOB_101/i });
  await expect(jobNode).toBeVisible({ timeout: 10_000 });
  await jobNode.click();

  const inspector = root.getByRole('complementary', { name: 'Detalhes e ações rápidas' });
  await expect(inspector).toContainText('JOB_101', { timeout: 10_000 });
  await expect(inspector.getByRole('button', { name: 'Ver matches' })).toBeDisabled();
  await expect(inspector.getByRole('button', { name: 'Parâmetros' })).toBeDisabled();
  await expect(inspector.getByRole('button', { name: 'Filtrar processos' })).toBeDisabled();

  const map = root.locator('.ctx-constellation-map');
  const initialTransform = await map.getAttribute('transform');
  await root.getByRole('button', { name: 'Aumentar zoom' }).click();
  await expect(map).not.toHaveAttribute('transform', initialTransform ?? '');
  const fit = root.getByRole('button', { name: 'Ajustar e centralizar grafo' });
  await expect(fit).toBeEnabled();
  await fit.click();
  await expect(map).toHaveAttribute('transform', initialTransform ?? '');

  // Toggle Reduzir movimento and verify data-reduced-motion="true"
  const reducedMotionToggle = root.getByLabel('Reduzir movimento');
  await reducedMotionToggle.check();
  await expect(root).toHaveAttribute('data-reduced-motion', 'true');
});

test('shows loading, error, retry, and authoritative empty state without synthetic nodes', async ({
  page,
}) => {
  let requestCount = 0;
  await page.route('**/api/constellation?**', async (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Constelação temporariamente indisponível.' }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generated_at: '2026-12-28T00:00:00.000Z',
        stale_threshold_days: 14,
        new_threshold_days: 7,
        algorithm_version: 'test-empty-v1',
        focus_mode: 'overview',
        filters: {
          density: 'balanced',
          min_score: 70,
          shortlisted_only: false,
          include_closed: false,
          include_stale: true,
        },
        jobs: [],
        talents: [],
        edges: [],
        meta: {
          total_jobs: 0,
          total_talents: 0,
          returned_jobs: 0,
          returned_talents: 0,
          returned_edges: 0,
          truncated: false,
        },
      }),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ContextualConstellation (Grafo)' }).click();

  const root = page.getByRole('region', {
    name: 'Constelação contextual de vagas e talentos',
  });
  await expect(root.getByRole('status')).toContainText('Carregando constelação contextual');
  await expect(root.getByRole('alert')).toContainText('temporariamente indisponível');
  await root.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(root).toContainText('Sem vagas ou talentos para exibir');
  await expect(root.locator('.ctx-constellation-node')).toHaveCount(0);
  expect(requestCount).toBeGreaterThanOrEqual(2);
});

test('respects prefers-reduced-motion: reduce and disables running infinite animations', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');

  await page.getByRole('button', { name: 'ContextualConstellation (Grafo)' }).click();
  const root = page.getByRole('region', {
    name: 'Constelação contextual de vagas e talentos',
  });
  await expect(root).toBeVisible({ timeout: 10_000 });
  await expect(root.getByRole('img', { name: /Mapa de relações com/i })).toBeVisible({
    timeout: 10_000,
  });
  await expect(root).toHaveAttribute('data-reduced-motion', 'true');

  const runningInfiniteAnimations = await root.evaluate((el) => {
    const animations = el.getAnimations({ subtree: true });
    return animations.filter(
      (anim) =>
        anim.playState === 'running' &&
        anim.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY,
    ).length;
  });
  expect(runningInfiniteAnimations).toBe(0);
});

test('keeps active operational views free of unintended infinite table animations', async ({
  page,
}) => {
  await page.goto('/');

  for (const control of [
    'Ártemis Chat & Recrutamento Auditável',
    'ProcessBoard (Pipeline de Talentos)',
  ]) {
    await page.getByRole('button', { name: control }).click();
    const infiniteCount = await page.evaluate(() => {
      const elements = document.querySelectorAll('table, tr, td');
      let count = 0;
      for (const el of elements) {
        if (window.getComputedStyle(el).animationIterationCount === 'infinite') count += 1;
      }
      return count;
    });
    expect(infiniteCount, `Expected zero infinite animations in ${control}`).toBe(0);
  }
});

test('renders grouped relation cards on mobile (390x844) and toggles Ver mapa / Ocultar mapa', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  await page.getByRole('button', { name: 'ContextualConstellation (Grafo)' }).click();
  const root = page.getByRole('region', {
    name: 'Constelação contextual de vagas e talentos',
  });
  await expect(root).toBeVisible({ timeout: 10_000 });

  const cards = root.getByRole('region', {
    name: 'Lista sincronizada de vagas e talentos',
  });
  await expect(cards).toBeVisible({ timeout: 10_000 });
  await expect(cards.getByRole('heading', { name: /Vagas \(/i })).toBeVisible();
  await expect(cards.getByRole('heading', { name: /Talentos \(/i })).toBeVisible();

  const toggleShow = root.getByRole('button', { name: 'Ver mapa' });
  await expect(toggleShow).toBeVisible();
  await expect(toggleShow).toHaveAttribute('aria-expanded', 'false');

  await toggleShow.click();
  const toggleHide = root.getByRole('button', { name: 'Ocultar mapa' });
  await expect(toggleHide).toBeVisible();
  await expect(toggleHide).toHaveAttribute('aria-expanded', 'true');
  await expect(root.getByRole('img', { name: /Mapa de relações com/i })).toBeVisible();

  await toggleHide.click();
  await expect(root.getByRole('button', { name: 'Ver mapa' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});
