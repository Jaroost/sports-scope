import { defineConfig, devices } from '@playwright/test'

// Tests visuels du créateur d'itinéraire : un même scénario est capturé sur PC et sur
// téléphone (portrait + paysage). Les captures de référence vivent dans tests/__screenshots__
// et sont versionnées ; `npm run update` les régénère après un changement voulu.
const GPU = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']

export default defineConfig({
  testDir: './tests',
  snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{testFileName}/{arg}{ext}',
  outputDir: './test-results',
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  fullyParallel: true,
  // 8 workers : captures du créateur instables (5 échecs sur 24 répétitions) ; 6 tient.
  workers: process.env.CI ? 2 : 6,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: {
    toHaveScreenshot: { timeout: 30_000, maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' },
  },
  use: {
    baseURL: 'http://127.0.0.1:4173',
    locale: 'fr-CH',
    timezoneId: 'Europe/Zurich',
    colorScheme: 'light',
    trace: 'retain-on-failure',
    launchOptions: { args: GPU },
  },
  webServer: {
    command: 'npx vite build --config vite.config.mts --logLevel warn && npx vite preview --config vite.config.mts',
    url: 'http://127.0.0.1:4173/e2e/harness/index.html',
    // Jamais de serveur réutilisé : il servirait un build d'avant les dernières modifications.
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'laptop', use: { ...devices['Desktop Chrome'], viewport: { width: 1024, height: 700 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'], deviceScaleFactor: 1 } },
    { name: 'mobile-landscape', use: { ...devices['Pixel 7 landscape'], deviceScaleFactor: 1 } },
  ],
})
