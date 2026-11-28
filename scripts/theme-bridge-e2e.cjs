/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.ANSHELF_PLAYWRIGHT || 'playwright');
const { Queue } = require('../plugin/queue.cjs');

async function run() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-theme-bridge-'));
  const root = path.resolve(__dirname, '..');
  const library = path.join(temp, 'library');
  const profile = path.join(temp, 'profile');
  const bridgeFile = path.join(library, 'bridge', 'panel-theme.json');
  let app;
  async function openManager() {
    app = await _electron.launch({ executablePath: require('electron'), args: [root, '--user-data-dir=' + profile, '--host-resolver-rules=MAP * ~NOTFOUND'], env: { ...process.env, ANSHELF_DATA_DIR: library }, timeout: 20000 });
    const page = await app.firstWindow();
    await page.evaluate(() => localStorage.setItem('anshelf-check-updates-on-start', 'false'));
    return page;
  }
  async function waitTheme(theme) {
    const until = Date.now() + 5000;
    for (;;) {
      try {
        assert.deepEqual(JSON.parse(await fs.readFile(bridgeFile, 'utf8')), { version: 1, theme });
        assert.equal(new Queue(library).panelTheme(), theme);
        return;
      } catch (error) {
        if (Date.now() >= until) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  }
  try {
    const page = await openManager();
    await waitTheme('dark');
    const guide = page.locator('#onboarding-dialog[open] [data-onboarding-action="skip"]');
    if (await guide.isVisible()) await guide.click();
    await page.locator('#workspace-tools summary').click();
    await page.locator('[data-action="appearance-settings"]').click();
    await page.locator('[data-appearance-theme="bluewhite"]').click();
    await waitTheme('bluewhite');
    await page.locator('[data-appearance-an-panel-palette="animate"]').click();
    await waitTheme('animate');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'bluewhite');
    const screenshots = path.join(root, 'test-output', 'audio-panel-0326-unified');
    await fs.mkdir(screenshots, { recursive: true });
    await page.locator('#appearance-dialog').screenshot({ path: path.join(screenshots, 'manager-palette.png'), scale: 'css' });
    await page.locator('[data-appearance-theme="sage"]').click();
    await waitTheme('animate');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'sage');
    await app.close(); app = null;
    await fs.unlink(bridgeFile);
    const reopened = await openManager();
    await waitTheme('animate');
    await reopened.locator('#workspace-tools summary').click();
    await reopened.locator('[data-action="appearance-settings"]').click();
    assert.equal(await reopened.locator('[data-appearance-an-panel-palette="animate"]').getAttribute('aria-pressed'), 'true');
    await reopened.locator('[data-appearance-an-panel-palette="follow"]').click();
    await waitTheme('sage');
    console.log('Changing the AN palette keeps the manager theme independent, survives restart, and returns to the current manager theme in follow mode.');
  } finally {
    if (app) await app.close();
    const resolved = await fs.realpath(temp);
    assert.ok(path.basename(resolved).startsWith('anshelf-theme-bridge-') && path.dirname(resolved) === await fs.realpath(os.tmpdir()));
    await fs.rm(resolved, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
