import { defineConfig, devices } from '@playwright/test';

const port = process.env.PLAYWRIGHT_PORT?.trim() || '5174';
const baseURL = process.env.PLAYWRIGHT_BASE_URL?.trim() || `http://localhost:${port}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: `DOCFLOW_LLM_STUB=1 DOCFLOW_MEMORY_STUB=1 npx next dev --port ${port}`,
    url: baseURL,
    reuseExistingServer: Boolean(process.env.PLAYWRIGHT_BASE_URL?.trim()),
    timeout: 120_000,
  },
});
