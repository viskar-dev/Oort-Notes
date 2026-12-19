import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: true,
  workers: 2,
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:1422',
    channel: process.platform === 'win32' ? 'msedge' : 'chromium',
    headless: true,
  },
  webServer: {
    command: 'bun run dev -- --port 1422 --mode test',
    url: 'http://localhost:1422',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
