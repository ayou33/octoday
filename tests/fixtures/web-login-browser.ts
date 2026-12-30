// Test-only preload for isolated browser-login integration tests.
// Registers the explicit synthetic policy and fixture-only certificate/proxy/proxy-bypass rules.
// Never imported by production code or by normal test instances.
import { configureBrowserLoginTestPolicy } from '../../server/resources/browser-admission.ts'
import { discoverBrowsers } from '../../server/resources/browser-discovery.ts'

const executablePath = process.env.OCTODAY_WEB_LOGIN_TEST_EXECUTABLE
  || discoverBrowsers().find(browser => browser.available)?.path

configureBrowserLoginTestPolicy({
  ...(executablePath ? { launch: {
    executablePath,
    headless: true,
    // Fixture-only: self-signed local CA and loopback host mapping for login.example.test.
    ignoreHTTPSErrors: true,
    args: ['--no-proxy-server', '--host-resolver-rules=MAP login.example.test 127.0.0.1'],
  } } : {}),
  manualVerification: async (context, page) => {
    if (!page.url().includes('auto=1')) return
    await new Promise(resolve => setTimeout(resolve, 150))
    const origin = new URL(page.url()).origin
    const userPage = await context.newPage()
    try {
      await userPage.goto(`${origin}/challenge-ui`, { waitUntil: 'domcontentloaded', timeout: 8000 })
      await userPage.locator('input[name="verification_code"]').fill('W02-OTP-000000')
      await Promise.all([
        userPage.waitForResponse(response => response.url().endsWith('/challenge-verify'), { timeout: 8000 }),
        userPage.locator('button[type="submit"]').click(),
      ])
    } finally {
      await userPage.close().catch(() => {})
    }
  },
})
