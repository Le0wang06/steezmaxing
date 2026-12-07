import { defineConfig, devices } from '@playwright/test';

// The dev server runs on 5180 (strict) unless STEEZ_PORT names another port. On macOS, ask headless Chromium for the
// Metal GPU backend; elsewhere Chromium picks its own (often software) WebGL.
// SOFTWARE_GL=1 forces SwiftShader (CPU rendering) to measure the worst case.
const gpuArgs = process.env['SOFTWARE_GL']
  ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : process.platform === 'darwin'
    ? ['--use-angle=metal', '--ignore-gpu-blocklist']
    : ['--ignore-gpu-blocklist'];

// Dev server port: 5180 by default; parallel worktrees pick another with STEEZ_PORT.
const PORT = Number(process.env['STEEZ_PORT'] ?? 5180);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1280, height: 720 },
    launchOptions: { args: gpuArgs },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } } }],
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env['CI'],
    timeout: 60_000,
  },
});
