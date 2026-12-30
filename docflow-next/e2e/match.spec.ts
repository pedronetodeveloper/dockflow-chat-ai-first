import { expect, test } from '@playwright/test';

const explanation = {
  job_id: 'JOB_101',
  talent_id: 'TAL_042',
  ranking: null,
  source: 'live',
  item: {
    talent_id: 'TAL_042',
    display_name: 'Candidata Real',
    role: 'Backend Engineer',
    seniority: 'senior',
    location: 'Remoto',
    shortlisted: true,
    score: 87,
    rank: 1,
    previous_rank: 2,
    rank_delta: 1,
    previous_score: 84,
    score_delta: 3,
    factors: [
      {
        factor: 'technical_skills',
        raw_score: 88,
        weight: 40,
        contribution: 35,
        matched_items: ['Python', 'AWS'],
        missing_items: [],
        rationale_code: 'skills_match',
        rationale_pt: 'Competências técnicas compatíveis com a vaga.',
      },
      {
        factor: 'related_experience',
        raw_score: 88,
        weight: 25,
        contribution: 22,
        matched_items: ['APIs'],
        missing_items: [],
        rationale_code: 'experience_match',
        rationale_pt: 'Experiência relacionada validada.',
      },
      {
        factor: 'seniority',
        raw_score: 80,
        weight: 15,
        contribution: 12,
        matched_items: ['sênior'],
        missing_items: [],
        rationale_code: 'seniority_match',
        rationale_pt: 'Senioridade alinhada à necessidade.',
      },
      {
        factor: 'location_availability',
        raw_score: 90,
        weight: 10,
        contribution: 9,
        matched_items: ['remoto'],
        missing_items: [],
        rationale_code: 'location_match',
        rationale_pt: 'Localização compatível.',
      },
      {
        factor: 'job_context',
        raw_score: 90,
        weight: 10,
        contribution: 9,
        matched_items: ['produto'],
        missing_items: [],
        rationale_code: 'context_match',
        rationale_pt: 'Contexto da vaga alinhado.',
      },
    ],
    gaps: {
      missing_skills: ['Kubernetes'],
      seniority_gap: null,
      location_mismatch: false,
      data_gaps: [],
    },
    confidence: {
      level: 'high',
      score: 0.94,
      present_signals: ['skills', 'seniority', 'location'],
      missing_signals: [],
    },
  },
};

test('opens an authoritative match explanation from the active rail without mutating', async ({
  page,
}) => {
  await page.route('**/api/jobs?**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { job_id: 'JOB_101', title: 'Backend Engineer', status: 'aberta', skills: ['Python'] },
      ]),
    });
  });
  await page.route('**/api/talents', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          talent_id: 'TAL_042',
          role: 'Backend Engineer',
          location: 'Remoto',
          skills: ['Python', 'AWS'],
          match_score: 87,
        },
      ]),
    });
  });
  await page.route('**/api/jobs/JOB_101/matches', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        job_id: 'JOB_101',
        matches: [
          {
            talent_id: 'TAL_042',
            display_name: 'Candidata Real',
            role: 'Backend Engineer',
            seniority: 'senior',
            skills: ['Python', 'AWS'],
            location: 'Remoto',
            shortlisted: true,
            match_ats: 87,
          },
        ],
      }),
    });
  });
  await page.route('**/api/jobs/JOB_101/matches/explain/TAL_042', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(explanation),
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'MatchExplainDrawer (LGPD Art. 20)' }).click();

  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible({ timeout: 10_000 });
  await expect(drawer).toContainText('Candidata Real');
  await expect(drawer.locator('.match-explain-confidence')).toBeVisible();
  await expect(drawer.locator('.match-factor-card')).toHaveCount(5);
  await expect(drawer.locator('.match-explain-score-card')).toContainText('87');
  await expect(drawer).toContainText('Lacunas identificadas');
  await expect(drawer).toContainText('Kubernetes');
  await expect(drawer.getByLabel('Aviso de transparência LGPD')).toContainText('LGPD Art. 20');

  const advanceButton = drawer.getByRole('button', { name: 'Avançar Candidato' });
  await expect(advanceButton).toBeDisabled();
  await expect(advanceButton).toHaveAttribute('aria-disabled', 'true');
  await expect(advanceButton).toHaveAttribute('title', /ainda não executa uma ação/i);
  const mutationRequests: string[] = [];
  const recordMutation = (request: { method: () => string; url: () => string }) => {
    if (request.method() !== 'GET') mutationRequests.push(request.url());
  };
  page.on('request', recordMutation);
  await advanceButton.evaluate((button) => (button as HTMLButtonElement).click());
  page.off('request', recordMutation);
  expect(mutationRequests).toEqual([]);
});
