import { expect, test } from '@playwright/test';

type ConfirmationTool = 'talent_register_from_document' | 'job_open' | 'job_close';

type ConfirmationChallenge = {
  id: string;
  tool: ConfirmationTool;
  tool_call_id: string;
  job_id: string;
  expires_at: string;
  review_summary: string;
  review_details: {
    action: 'register_talent' | 'open_job' | 'close_job';
    target_job_id: string;
    fields: Array<{
      label: string;
      value: string;
      sensitivity: 'masked' | 'non_sensitive';
    }>;
  };
};

function registrationReview(jobId: string): ConfirmationChallenge['review_details'] {
  return {
    action: 'register_talent',
    target_job_id: jobId,
    fields: [
      { label: 'Identidade', value: 'Identidade protegida', sensitivity: 'masked' },
      { label: 'Função', value: 'Backend Engineer', sensitivity: 'non_sensitive' },
      { label: 'Skills', value: 'Python, AWS', sensitivity: 'non_sensitive' },
    ],
  };
}

function confirmationStream(challenge: ConfirmationChallenge): string {
  return [
    {
      type: 'tool-input-available',
      toolCallId: challenge.tool_call_id,
      toolName: challenge.tool,
      input: { job_id: challenge.job_id },
    },
    { type: 'data-confirmation', data: challenge },
    { type: 'finish' },
  ]
    .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
    .join('');
}

function completedConfirmationResponse(challenge: ConfirmationChallenge) {
  return {
    status: 'completed',
    confirmation_id: challenge.id,
    tool: challenge.tool,
    tool_call_id: challenge.tool_call_id,
    result:
      challenge.tool === 'talent_register_from_document'
        ? {
            talent_id: 'TAL_042',
            job_id: challenge.job_id,
            status: 'registered',
            proposed: { role: 'Backend Engineer' },
            contact_preview: { display_name: 'Identidade protegida' },
            highlights: ['Python'],
            document_id: 'DOC_101',
            pdf_saved: true,
            storage: 'local',
          }
        : { job_id: challenge.job_id },
  };
}

function authoritativeMatchList(jobId: string, talentId = 'TAL_042') {
  return {
    job_id: jobId,
    matches: [
      {
        talent_id: talentId,
        display_name: 'Candidata Real',
        role: 'Backend Engineer',
        seniority: 'senior',
        skills: ['Python', 'AWS'],
        location: 'Remoto',
        shortlisted: true,
        match_ats: 87,
      },
    ],
  };
}

test('renders the active shell and Artemis chat', async ({ page }) => {
  await page.goto('/');

  await expect(page.locator('.docflow-shell-root')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ártemis Chat & Recrutamento Auditável' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recrutamento Auditável' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recrutamento Auditável Pronto' })).toBeVisible();
  await expect(page.getByText('Enviar currículo (PDF)', { exact: true })).toHaveCount(0);

  await expect(page.getByRole('button', { name: 'Anexar PDF ou CSV', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Anexar PDF', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Importar CSV', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ImportWizardModal (CSV)', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Anexar PDF ou CSV', { exact: true })).toHaveAttribute(
    'accept',
    '.pdf,.csv,application/pdf,text/csv,application/csv',
  );
});

test('keeps the chat component mounted with a stable view identity', async ({ page }) => {
  await page.goto('/');
  const chat = page.locator('.chat-workspace-root');
  await chat.evaluate((element) => {
    element.setAttribute('data-mount-marker', 'stable-chat');
  });

  await page.getByRole('button', { name: 'ContextualConstellation (Grafo)' }).click();
  await expect(page.locator('.chat-view-panel')).toBeHidden();
  await page.getByRole('button', { name: 'Ártemis Chat & Recrutamento Auditável' }).click();

  await expect(chat).toBeVisible();
  await expect(chat).toHaveAttribute('data-mount-marker', 'stable-chat');
});

test('follows new sent and streamed messages only while already near the bottom', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Element.prototype.scrollIntoView;
    let callCount = 0;
    Element.prototype.scrollIntoView = function (arg?: boolean | ScrollIntoViewOptions) {
      if ((this as HTMLElement).dataset.testid === 'chat-messages-end') {
        callCount += 1;
        document.documentElement.dataset.chatScrollCalls = String(callCount);
        document.documentElement.dataset.chatScrollBehavior =
          typeof arg === 'object' ? (arg.behavior ?? '') : '';
      }
      original.call(this, arg);
    };
  });
  await page.route('**/api/chat/stream', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: [
        'data: {"type":"start-step"}\n\n',
        'data: {"type":"text-start","id":"assistant-text"}\n\n',
        'data: {"type":"text-delta","id":"assistant-text","delta":"Resposta transmitida."}\n\n',
        'data: {"type":"text-end","id":"assistant-text"}\n\n',
        'data: {"type":"finish-step"}\n\n',
        'data: {"type":"finish"}\n\n',
      ].join(''),
    });
  });
  await page.goto('/');

  const viewport = page.getByTestId('chat-messages-viewport');
  await page.evaluate(() => {
    delete document.documentElement.dataset.chatScrollCalls;
    delete document.documentElement.dataset.chatScrollBehavior;
  });
  await page.getByLabel('Mensagem para a Ártemis').fill('Mostre uma nova resposta');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.getByText('Mostre uma nova resposta', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-chat-scroll-behavior', 'smooth');
  expect(Number(await page.locator('html').getAttribute('data-chat-scroll-calls'))).toBeGreaterThan(0);
  await expect(page.locator('.chat-message-user').last()).toHaveCSS('animation-duration', '0.48s');

  await viewport.evaluate((element) => {
    const spacer = document.createElement('div');
    spacer.dataset.historySpacer = 'true';
    spacer.style.height = '1200px';
    element.prepend(spacer);
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await page.evaluate(() => {
    delete document.documentElement.dataset.chatScrollCalls;
    delete document.documentElement.dataset.chatScrollBehavior;
  });
  await page.getByLabel('Mensagem para a Ártemis').fill('Não interrompa a leitura do histórico');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(page.getByText('Não interrompa a leitura do histórico', { exact: true })).toBeAttached();
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-chat-scroll-calls');
});

test('sends a stubbed message and renders the stream', async ({ page }) => {
  await page.goto('/');

  await page.getByLabel('Mensagem para a Ártemis').fill('Monte a shortlist para JOB_101');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.locator('main').getByText(/Shortlist pronta/)).toBeVisible({ timeout: 15_000 });
});

test('uploads a selected PDF on send and renders the real indexed document card', async ({ page }) => {
  let uploadCalls = 0;
  await page.route('**/api/chat/*/documents', async (route) => {
    uploadCalls += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        document_id: 'DOC_REAL_2026',
        status: 'indexed',
        pages: 3,
        chunks: 7,
      }),
    });
  });
  await page.route('**/api/chat/stream', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: 'data: {"type":"finish"}\n\n',
    });
  });

  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'curriculo-real.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  });

  await expect(page.locator('[data-attachment-status="selected"]')).toContainText('curriculo-real.pdf');
  await expect(page.locator('[data-attachment-status="selected"]')).toContainText('Selecionado');
  expect(uploadCalls).toBe(0);

  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.getByText('Currículo enviado', { exact: true })).toBeVisible();
  await expect(page.getByText('Indexado', { exact: true })).toBeVisible();
  await expect(page.getByText('3 páginas · 7 chunks', { exact: true })).toBeVisible();
  await expect(page.getByText('Currículo anexado para análise.', { exact: true })).toBeVisible();
  expect(uploadCalls).toBe(1);
});

test('prevents duplicate PDF uploads from synchronous repeated sends', async ({ page }) => {
  let uploadCalls = 0;
  await page.route('**/api/chat/*/documents', async (route) => {
    uploadCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        document_id: 'DOC_ONCE',
        status: 'indexed',
        pages: 1,
        chunks: 2,
      }),
    });
  });
  await page.route('**/api/chat/stream', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: 'data: {"type":"finish"}\n\n',
    });
  });

  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'curriculo-unico.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  });
  const send = page.getByRole('button', { name: 'Enviar mensagem' });
  await send.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });

  await expect(page.getByText('Currículo enviado', { exact: true })).toBeVisible();
  expect(uploadCalls).toBe(1);
});

test('groups completed tool state with its assistant response', async ({ page }) => {
  await page.route('**/api/chat/stream', async (route) => {
    const chunks = [
      {
        type: 'tool-input-available',
        toolCallId: 'tool-grouped',
        toolName: 'job_matches',
        input: { job_id: 'JOB_101' },
      },
      {
        type: 'tool-output-available',
        toolCallId: 'tool-grouped',
        toolName: 'job_matches',
        output: { matches: [] },
      },
      { type: 'text-start', id: 'grouped-response' },
      { type: 'text-delta', id: 'grouped-response', delta: 'Análise concluída.' },
      { type: 'text-end', id: 'grouped-response' },
      { type: 'finish' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Mostre os matches');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  const response = page.locator('.chat-assistant-response');
  await expect(response).toContainText('Concluído');
  await expect(response).toContainText('job_matches');
  await expect(response).toContainText('Análise concluída.');
  await expect(response.locator('[data-tool-state="done"]')).toHaveCount(1);
  await expect(page.locator('.chat-assistant-response')).toHaveCount(1);
});

test('renders one collapsed safe JSON disclosure per distinct tool call', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/chat/stream', async (route) => {
    const chunks = [
      {
        type: 'tool-input-available',
        toolCallId: 'tool-safe-failure',
        toolName: 'document_search',
        input: {
          document_id: 'DOC_SAFE_41',
          query: 'CPF 12345678900 e texto privado',
          api_token: 'secret-token',
          limit: 101,
        },
      },
      {
        type: 'tool-output-error',
        toolCallId: 'tool-safe-failure',
        errorText: 'provider_error: segredo privado',
      },
      {
        type: 'tool-input-available',
        toolCallId: 'tool-safe-success',
        toolName: 'document_search',
        input: {
          document_id: 'DOC_SAFE_42',
          query: 'texto livre proibido',
          client_secret: 'client-secret',
          limit: 3,
        },
      },
      {
        type: 'tool-output-available',
        toolCallId: 'tool-safe-success',
        toolName: 'document_search',
        output: {
          document_id: 'DOC_SAFE_42',
          results: [
            { display_name: 'Nome Privado', summary: 'CPF 98765432100' },
            { display_name: 'Outra Pessoa', summary: 'Outro texto privado' },
          ],
          citations: ['cit-a', 'cit-b'],
          provider_error: 'erro bruto do provedor',
          secret: 'never-show-this',
        },
      },
      { type: 'finish' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Busque evidências no documento');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  const failed = page.locator('[data-tool-state="error"]');
  const completed = page.locator('[data-tool-state="done"]');
  await expect(failed).toHaveCount(1);
  await expect(completed).toHaveCount(1);
  await expect(page.locator('.chat-tool-item')).toHaveCount(2);

  const failedDisclosure = failed.getByTestId('chat-tool-json-disclosure');
  const completedDisclosure = completed.getByTestId('chat-tool-json-disclosure');
  await expect(failedDisclosure).not.toHaveAttribute('open');
  await expect(completedDisclosure).not.toHaveAttribute('open');
  await expect(completedDisclosure.locator('summary')).toHaveText('JSON');
  await expect(completed.getByRole('tab')).toHaveCount(0);
  await expect(completed.locator('[role="tablist"]')).toHaveCount(0);

  await completedDisclosure.locator('summary').click();
  await expect(completedDisclosure).toHaveAttribute('open', '');
  await expect(page.getByTestId('chat-tool-json').filter({ visible: true })).toHaveCount(1);

  const jsonText = await completedDisclosure.getByTestId('chat-tool-json').textContent();
  expect(jsonText).toBeTruthy();
  const json = JSON.parse(jsonText!);
  expect(Object.keys(json)).toEqual(['tool', 'state', 'summary', 'input', 'output', 'metrics']);
  expect(json).toMatchObject({
    tool: 'document_search',
    state: 'done',
    input: { document_id: 'DOC_SAFE_42', limit: 3 },
    output: { document_id: 'DOC_SAFE_42' },
    metrics: { results: 2, citations: 2 },
  });
  for (const forbidden of [
    'CPF 12345678900',
    'CPF 98765432100',
    'texto privado',
    'texto livre proibido',
    'Nome Privado',
    'secret-token',
    'client-secret',
    'provider_error',
    'erro bruto do provedor',
    'never-show-this',
  ]) {
    expect(jsonText).not.toContain(forbidden);
  }
  await expect(page.locator('.chat-thinking-dots')).toHaveCount(0);
});

test('stops the working indicator when a tool ends in error', async ({ page }) => {
  await page.route('**/api/chat/stream', async (route) => {
    const chunks = [
      {
        type: 'tool-input-available',
        toolCallId: 'tool-failed',
        toolName: 'job_get',
        input: { job_id: 'JOB_404' },
      },
      {
        type: 'tool-output-error',
        toolCallId: 'tool-failed',
        errorText: 'Detalhe técnico privado',
      },
      { type: 'finish' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Consulte uma vaga');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  const item = page.locator('[data-tool-state="error"]');
  await expect(item).toContainText('Falha na ferramenta');
  await expect(item.locator('.chat-thinking-dots')).toHaveCount(0);
  await expect(item).not.toContainText('Detalhe técnico privado');
});

test('stops thinking dots before a delayed server delete resolves', async ({ page }) => {
  let deleteStarted = false;
  let deleteFinished = false;
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      if (url.endsWith('/api/chat/stream')) {
        const encoder = new TextEncoder();
        const body = [
          {
            type: 'data-session',
            data: {
              sessionId: 'chat-stop-test',
              resumed: false,
              turnLockToken: 'turn-lock-delayed-stop',
            },
          },
          {
            type: 'tool-input-available',
            toolCallId: 'tool-delayed-stop',
            toolName: 'job_get',
            input: { job_id: 'JOB_101' },
          },
        ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('');
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(body));
          },
        }), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return originalFetch(input, init);
    };
  });
  await page.route('**/api/chat/*/turn', async (route) => {
    deleteStarted = true;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    deleteFinished = true;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ cancelled: true, confirmations_revoked: 0 }),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Aguarde enquanto consulto a vaga');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.locator('.chat-thinking-dots')).toHaveCount(1);
  await page.getByRole('button', { name: 'Parar geração' }).click();
  await expect(page.locator('.chat-thinking-dots')).toHaveCount(0, { timeout: 500 });
  await expect.poll(() => deleteStarted).toBe(true);
  expect(deleteFinished).toBe(false);
});

test('routes CSV into the import wizard without a chat document request', async ({ page }) => {
  let documentCalls = 0;
  let streamCalls = 0;
  let importCalls = 0;
  await page.route('**/api/integrations', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{
        integration_id: 'INT_CHAT_CSV',
        display_name: 'CSV do chat',
        source_type: 'csv',
        status: 'connected',
      }]),
    });
  });
  await page.route('**/api/chat/*/documents', async (route) => {
    documentCalls += 1;
    await route.abort();
  });
  await page.route('**/api/chat/stream', async (route) => {
    streamCalls += 1;
    await route.abort();
  });
  await page.route('**/api/integrations/**/imports', async (route) => {
    importCalls += 1;
    await route.abort();
  });
  await page.goto('/');
  await page.getByLabel('Anexar PDF ou CSV', { exact: true }).setInputFiles({
    name: 'talentos-chat.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('external_id,display_name\nCSV_1,Ana', 'utf8'),
  });

  const wizard = page.getByRole('dialog', { name: /Importar CSV/i });
  await expect(wizard).toBeVisible();
  await expect(wizard.getByText('talentos-chat.csv', { exact: true })).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Enviar e analisar CSV' })).toBeEnabled();
  expect(documentCalls).toBe(0);
  expect(streamCalls).toBe(0);
  expect(importCalls).toBe(0);
});

test('rejects unsupported attachment formats before any upload or import request', async ({ page }) => {
  let requestCount = 0;
  const countMutation = (route: Parameters<Parameters<typeof page.route>[1]>[0]) => {
    requestCount += 1;
    return route.abort();
  };
  await page.route('**/api/chat/*/documents', countMutation);
  await page.route('**/api/integrations/**/imports', countMutation);
  await page.route('**/api/chat/stream', countMutation);
  await page.goto('/');

  await page.getByLabel('Anexar PDF ou CSV', { exact: true }).setInputFiles({
    name: 'talentos.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('not-an-excel-file'),
  });

  await expect(page.getByRole('alert').filter({ hasText: 'Formato não suportado' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: /Importar CSV/i })).toHaveCount(0);
  await expect(page.locator('[data-attachment-status]')).toHaveCount(0);
  expect(requestCount).toBe(0);
});

test('treats malformed 200 PDF upload metadata as failure', async ({ page }) => {
  let uploadCalls = 0;
  let streamCalls = 0;
  await page.route('**/api/chat/*/documents', async (route) => {
    uploadCalls += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        document_id: '   ',
        status: 'indexed',
        pages: 1.5,
        chunks: null,
      }),
    });
  });
  await page.route('**/api/chat/stream', async (route) => {
    streamCalls += 1;
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: 'data: {"type":"finish"}\n\n',
    });
  });

  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'curriculo-malformado.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  });
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.locator('[data-attachment-status="error"]')).toContainText('curriculo-malformado.pdf');
  await expect(page.getByText('O servidor confirmou o upload sem metadados válidos do documento.', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Currículo enviado', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Indexado', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-document-status="indexed"]')).toHaveCount(0);
  await expect(page.getByText('Currículo anexado para análise.', { exact: true })).toHaveCount(0);
  expect(uploadCalls).toBe(1);
  expect(streamCalls).toBe(0);
});

test('keeps a failed PDF attachment in the composer and shows no success', async ({ page }) => {
  let uploadCalls = 0;
  await page.route('**/api/chat/*/documents', async (route) => {
    uploadCalls += 1;
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'document_unavailable', message: 'Documento indisponível.' }),
    });
  });

  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'curriculo-falha.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  });
  expect(uploadCalls).toBe(0);

  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.locator('[data-attachment-status="error"]')).toContainText('curriculo-falha.pdf');
  await expect(page.locator('[data-attachment-status="error"]')).toContainText('Documento indisponível');
  await expect(page.getByText('Currículo enviado', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Indexado', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remover anexo' })).toBeVisible();
});

test('disables attachment movement under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'curriculo-motion.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  });

  const previewAnimation = await page.locator('[data-attachment-status="selected"]').evaluate((element) =>
    getComputedStyle(element).animationName,
  );
  expect(previewAnimation).toBe('none');
});

test('shows a clear voice fallback when microphone APIs are unavailable', async ({ page }) => {
  await page.goto('/');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
  });
  await page.getByRole('button', { name: 'Gravar mensagem de voz' }).click();

  await expect(page.locator('.voice-error')).toContainText(/não é suportada|não foi possível/i);
});

test('blocks PII and does not start the agent', async ({ page }) => {
  await page.goto('/');

  await page.getByLabel('Mensagem para a Ártemis').fill('Passe o CPF do TAL_042');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.getByText(/Não posso compartilhar CPF|CPF, telefone ou e-mail/i).first()).toBeVisible({ timeout: 15_000 });
});

test('populates the canvas only after an authoritative shortlist refetch', async ({ page }) => {
  await page.route('**/api/chat/stream', async (route) => {
    const chunks = [
      {
        type: 'data-shortlist',
        data: { job_id: 'JOB_101', talent_id: 'TAL_042', source: 'talent_shortlist' },
      },
      { type: 'finish' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''),
    });
  });
  await page.route('**/api/jobs/JOB_101/matches', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(authoritativeMatchList('JOB_101')),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Shortliste TAL_042 na vaga JOB_101');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.getByRole('heading', { name: 'Candidata Real' })).toBeVisible();
  await expect(page.getByText('Match 87%')).toBeVisible();
  await expect(page.getByText('Backend Engineer')).toBeVisible();
});

test('keeps the canvas idle and shows a clearable error for mismatched evidence', async ({ page }) => {
  await page.route('**/api/chat/stream', async (route) => {
    const chunks = [
      {
        type: 'data-shortlist',
        data: { job_id: 'JOB_101', talent_id: 'TAL_042', source: 'job_matches' },
      },
      { type: 'finish' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''),
    });
  });
  await page.route('**/api/jobs/JOB_101/matches', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(authoritativeMatchList('JOB_ATTACKER')),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Mostre a shortlist da vaga ativa');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  await expect(page.getByRole('heading', { name: 'Recrutamento Auditável Pronto' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText(/shortlist não encontrou a linha real/i);

  await page.route('**/api/chat/*/documents', async (route) => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'document_unavailable', message: 'document_unavailable' }),
    });
  });
  await page.locator('input[type="file"]').setInputFiles({
    name: 'curriculo.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4'),
  });
  await expect(page.locator('[data-attachment-status="selected"]')).toContainText('Selecionado');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(page.locator('[data-attachment-status="error"]')).toContainText('document_unavailable');
});

test('confirms and cancels a pending registration without adding a user message', async ({ page }) => {
  let streamSequence = 0;
  let confirmationPostCount = 0;
  let confirmationDeleteCount = 0;
  let latestChallenge: ConfirmationChallenge | null = null;
  await page.route('**/api/chat/stream', async (route) => {
    streamSequence += 1;
    const challenge = {
      id: crypto.randomUUID(),
      tool: 'talent_register_from_document' as const,
      tool_call_id: `tool-call-${streamSequence}`,
      job_id: 'JOB_101',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      review_summary: 'Registrar na vaga JOB_101 o perfil extraído do documento autorizado.',
      review_details: registrationReview('JOB_101'),
    };
    latestChallenge = challenge;
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: confirmationStream(challenge),
    });
  });
  await page.route('**/api/chat/**/confirmation/**', async (route) => {
    if (route.request().method() === 'POST') {
      confirmationPostCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(completedConfirmationResponse(latestChallenge!)),
      });
      return;
    }
    confirmationDeleteCount += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ revoked: true, state: 'revoked' }),
    });
  });
  await page.route('**/api/jobs/JOB_101/matches', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(authoritativeMatchList('JOB_101')),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Registrar o talento do PDF');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();

  const dialog = page.getByRole('dialog', { name: 'Confirmação Humana Obrigatória' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Identidade protegida');
  await expect(dialog).toContainText('Backend Engineer');
  await expect(dialog).toContainText('Python, AWS');
  await expect(dialog).toContainText('Mascarado');
  await expect(dialog).toContainText('audit_logs');
  await expect(dialog).toContainText('Redis One-Time Lock');
  await expect(dialog).toContainText('confirmação única');
  const userMessagesBeforeConfirm = await page.getByText('Registrar o talento do PDF', { exact: true }).count();
  await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Registro concluído' })).toBeVisible();
  expect(confirmationPostCount).toBe(1);
  expect(await page.getByText('Registrar o talento do PDF', { exact: true }).count()).toBe(userMessagesBeforeConfirm);
  await page.getByRole('button', { name: 'Fechar', exact: true }).click();

  await page.getByLabel('Mensagem para a Ártemis').fill('Registrar outro talento do PDF');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(confirmationDeleteCount).toBe(1);
  await expect(dialog).toBeHidden();
});

test('keeps a failed revocation retryable until the server confirms it', async ({ page }) => {
  let deleteCount = 0;
  const challenge = {
    id: crypto.randomUUID(),
    tool: 'talent_register_from_document' as const,
    tool_call_id: 'retry-revocation',
    job_id: 'JOB_101',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    review_summary: 'Registrar na vaga JOB_101 o perfil extraído do documento autorizado.',
    review_details: registrationReview('JOB_101'),
  };
  await page.route('**/api/chat/stream', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: confirmationStream(challenge),
    });
  });
  await page.route('**/api/chat/**/confirmation/**', async (route) => {
    deleteCount += 1;
    await route.fulfill({
      status: deleteCount === 1 ? 503 : 200,
      contentType: 'application/json',
      body: JSON.stringify(
        deleteCount === 1
          ? { revoked: false, state: 'pending' }
          : { revoked: true, state: 'revoked' },
      ),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Registrar com revogação retentável');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/continua pendente/i);
  expect(deleteCount).toBe(1);

  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(deleteCount).toBe(2);
});

test('keeps uncertain confirmations terminal and supports keyboard modal navigation', async ({ page }) => {
  let streamSequence = 0;
  let confirmationPostCount = 0;
  let confirmationDeleteCount = 0;
  await page.route('**/api/chat/stream', async (route) => {
    streamSequence += 1;
    const challenge = {
      id: crypto.randomUUID(),
      tool: 'talent_register_from_document' as const,
      tool_call_id: streamSequence === 1 ? 'keyboard-call' : 'uncertain-call',
      job_id: 'JOB_101',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      review_summary: 'Registrar na vaga JOB_101 o perfil extraído do documento autorizado.',
      review_details: registrationReview('JOB_101'),
    };
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: confirmationStream(challenge),
    });
  });
  await page.route('**/api/chat/**/confirmation/**', async (route) => {
    if (route.request().method() === 'POST') {
      confirmationPostCount += 1;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'confirmation_execution_uncertain' }),
      });
      return;
    }
    confirmationDeleteCount += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ revoked: true, state: 'revoked' }),
    });
  });

  await page.goto('/');
  const composer = page.getByLabel('Mensagem para a Ártemis');
  const send = page.getByRole('button', { name: 'Enviar mensagem' });
  await composer.fill('Abrir confirmação por teclado');
  await send.click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Confirmar', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(send).toBeFocused();
  expect(confirmationDeleteCount).toBe(1);

  await composer.fill('Executar com resultado incerto');
  await send.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Confirmação encerrada' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Confirmar', exact: true })).toHaveCount(0);
  await expect(dialog).toContainText(/não pode ser repetida/i);
  expect(confirmationPostCount).toBe(1);

  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(dialog).toBeHidden();
  await composer.fill('Não reabrir a confirmação incerta');
  await send.click();
  await expect(dialog).toBeHidden();
  expect(confirmationPostCount).toBe(1);
});

test('guards double clicks synchronously and never replays the approval', async ({ page }) => {
  let postCount = 0;
  const challenge = {
    id: crypto.randomUUID(),
    tool: 'job_close' as const,
    tool_call_id: 'double-click-close',
    job_id: 'JOB_101',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    review_summary: 'Fechar a vaga JOB_101 e alterar seu status no sistema.',
    review_details: {
      action: 'close_job' as const,
      target_job_id: 'JOB_101',
      fields: [{ label: 'Efeito', value: 'A vaga ficará fechada', sensitivity: 'non_sensitive' as const }],
    },
  };
  await page.route('**/api/chat/stream', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: confirmationStream(challenge),
    });
  });
  await page.route('**/api/chat/**/confirmation/**', async (route) => {
    postCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 150));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(completedConfirmationResponse(challenge)),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Fechar JOB_101');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirmar', exact: true }).evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });

  await expect(page.getByRole('heading', { name: 'Operação concluída' })).toBeVisible();
  expect(postCount).toBe(1);
});

test('opens correlated confirmations in FIFO order', async ({ page }) => {
  const first = {
    id: crypto.randomUUID(),
    tool: 'job_open' as const,
    tool_call_id: 'fifo-open',
    job_id: 'JOB_101',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    review_summary: 'Abrir a vaga JOB_101 e alterar seu status no sistema.',
    review_details: {
      action: 'open_job',
      target_job_id: 'JOB_101',
      fields: [{ label: 'Efeito', value: 'A vaga ficará aberta', sensitivity: 'non_sensitive' }],
    },
  };
  const second = {
    id: crypto.randomUUID(),
    tool: 'job_close' as const,
    tool_call_id: 'fifo-close',
    job_id: 'JOB_102',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    review_summary: 'Fechar a vaga JOB_102 e alterar seu status no sistema.',
    review_details: {
      action: 'close_job' as const,
      target_job_id: 'JOB_102',
      fields: [{ label: 'Efeito', value: 'A vaga ficará fechada', sensitivity: 'non_sensitive' as const }],
    },
  };
  await page.route('**/api/chat/stream', async (route) => {
    const chunks = [
      {
        type: 'tool-input-available',
        toolCallId: first.tool_call_id,
        toolName: first.tool,
        input: { job_id: first.job_id },
      },
      { type: 'data-confirmation', data: first },
      {
        type: 'tool-input-available',
        toolCallId: second.tool_call_id,
        toolName: second.tool,
        input: { job_id: second.job_id },
      },
      { type: 'data-confirmation', data: second },
      { type: 'finish' },
    ];
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''),
    });
  });
  await page.route('**/api/chat/**/confirmation/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        revoked: true,
        state: 'revoked',
      }),
    });
  });

  await page.goto('/');
  await page.getByLabel('Mensagem para a Ártemis').fill('Executar mudanças em vagas');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(first.review_summary);
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(dialog).toContainText(second.review_summary);
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(dialog).toBeHidden();
});
