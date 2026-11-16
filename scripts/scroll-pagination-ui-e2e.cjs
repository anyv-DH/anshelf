/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { _electron } = require(process.env.ANSHELF_PLAYWRIGHT || 'playwright');
const { seed } = require('./idle-profile.cjs');
const root = path.resolve(__dirname, '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function main() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-scroll-pagination-'));
  const library = path.join(temporary, 'library'), profile = path.join(temporary, 'profile');
  const output = process.env.ANSHELF_SCROLL_PAGINATION_OUTPUT || path.join(root, 'test-output/scroll-pagination-ui');
  await fs.mkdir(output, { recursive: true });
  await seed(library, 150);
  const indexFile = path.join(library, 'library.json');
  const fixture = JSON.parse(await fs.readFile(indexFile));
  fixture.assets.slice(0, 64).forEach(asset => { asset.name += ' · 单页验收'; });
  await fs.writeFile(indexFile, JSON.stringify(fixture));
  const assetFile = path.join(library, 'assets/fixture.fla');
  const originalHash = sha256(await fs.readFile(assetFile));
  let app, page;
  const checks = [], geometries = [], contexts = [], errors = [];
  const packaged = Boolean(process.env.ANSHELF_UI_EXECUTABLE);
  const executable = process.env.ANSHELF_UI_EXECUTABLE || require(path.join(root, 'node_modules/electron'));
  const tick = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const ids = () => page.locator('.asset-card').evaluateAll(cards => cards.map(card => card.dataset.asset));
  async function launch() {
    app = await _electron.launch({ executablePath: executable, args: [...(packaged ? [] : [root]), '--user-data-dir=' + profile], env: { ...process.env, ANSHELF_DATA_DIR: library }, timeout: 60000 });
    const context = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(), executable: process.execPath, profile: app.getPath('userData'), library: process.env.ANSHELF_DATA_DIR }));
    assert.equal(context.packaged, packaged);
    assert.equal(context.version, require(path.join(root, 'package.json')).version);
    for (const [actual, expected] of [[context.executable, executable], [context.profile, profile], [context.library, library]]) assert.equal(path.resolve(actual).toLowerCase(), path.resolve(expected).toLowerCase());
    contexts.push(context);
    page = await app.firstWindow(); page.setDefaultTimeout(7000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('.asset-card');
    if (contexts.length === 1) {
      await page.locator('#onboarding-dialog[open]').waitFor({ state: 'visible' });
      await page.locator('[data-onboarding-action="skip"]').click();
      await page.locator('#onboarding-dialog').waitFor({ state: 'hidden' });
    }
    await page.evaluate(() => localStorage.setItem('anshelf-check-updates-on-start', 'false'));
    assert.equal((await page.evaluate(() => window.shelf.snapshot())).assets.length, 150);
  }
  async function resize(width, height) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find(window => window.getTitle() === '安安素材管理器').setContentSize(...size), [width, height]);
    await page.waitForFunction(([width, height]) => Math.abs(innerWidth - width) < 3 && Math.abs(innerHeight - height) < 3, [width, height]);
    await tick();
  }
  async function browse(kind, value) {
    await page.locator('#browse').click();
    if (kind === 'custom') {
      await page.locator('#browse-size-input').fill(String(value));
      await page.locator('[data-action="browse-custom-size"]').click();
    } else await page.locator(`[data-action="browse-${kind}"][data-browse-${kind}="${value}"]`).click();
    await page.locator('#search').click(); await tick();
  }
  async function layout(value) {
    await page.locator('#workspace-tools > summary').click();
    await page.locator('[data-action="appearance-settings"]').click();
    await page.locator(`[data-appearance-layout="${value}"]`).click();
    await page.locator('[data-appearance-close]').first().click(); await tick();
    assert.equal(await page.locator('html').getAttribute('data-layout'), value);
  }
  async function bottomGeometry(label) {
    await page.locator('.main').evaluate(main => { main.scrollTop = main.scrollHeight; main.dispatchEvent(new Event('scroll')); });
    await tick();
    const geometry = await page.evaluate(() => {
      const rectangle = element => { const { left, right, top, bottom, width, height } = element.getBoundingClientRect(); return { left, right, top, bottom, width, height }; };
      const main = document.querySelector('.main'), pager = document.querySelector('#asset-pagination'), next = pager.querySelector('[data-action="next-page"]');
      const last = document.querySelector('.asset-card:last-child');
      const nextRect = rectangle(next), center = { x: (nextRect.left + nextRect.right) / 2, y: (nextRect.top + nextRect.bottom) / 2 };
      const hit = document.elementFromPoint(center.x, center.y);
      return { width: innerWidth, height: innerHeight, layout: document.documentElement.dataset.layout, mode: document.querySelector('#asset-grid').dataset.browseMode, main: rectangle(main), scrollTop: main.scrollTop, scrollHeight: main.scrollHeight, clientHeight: main.clientHeight, pager: rectangle(pager), next: nextRect, lastCard: rectangle(last), pageText: pager.innerText, pagerHidden: pager.hidden, hitNext: Boolean(hit && next.contains(hit)), horizontalOverflow: document.documentElement.scrollWidth > innerWidth };
    });
    geometries.push({ label, ...geometry });
    await page.screenshot({ path: path.join(output, label + '.png') });
    assert.equal(geometry.pagerHidden, false, label + ': more than one page must expose pagination');
    assert.ok(geometry.next.top >= Math.max(0, geometry.main.top) && geometry.next.bottom <= Math.min(geometry.height, geometry.main.bottom) + 1, label + ': next-page button is fully reachable at the bottom');
    assert.equal(geometry.hitNext, true, label + ': next-page button can receive a pointer click');
    assert.equal(geometry.horizontalOverflow, false);
    return geometry;
  }
  async function journey(value, label) {
    const first = await ids();
    assert.equal(first.length, value);
    await bottomGeometry(label + '-page1');
    assert.deepEqual(await ids(), first, 'bottom scrolling does not append assets');
    await page.locator('[data-action="next-page"]').click(); await tick();
    const second = await ids();
    assert.equal(second.length, Math.min(value, 150 - value));
    assert.equal(second.some(id => first.includes(id)), false);
    assert.equal(await page.locator('.main').evaluate(main => main.scrollTop), 0, 'manual page turn returns to the new page top');
    await bottomGeometry(label + '-page2');
    await page.locator('[data-action="previous-page"]').click(); await tick();
    assert.deepEqual(await ids(), first, 'returning to page one restores its assets');
    await bottomGeometry(label + '-return');
    await page.locator('[data-action="next-page"]').click(); await tick();
    const visited = [...first, ...second];
    while (!(await page.locator('[data-action="next-page"]').isDisabled())) {
      await bottomGeometry(label + '-page' + Math.ceil(visited.length / value));
      await page.locator('[data-action="next-page"]').click(); await tick();
      visited.push(...await ids());
    }
    assert.equal(visited.length, 150);
    assert.equal(new Set(visited).size, 150, 'every remaining asset can be reached exactly once');
    assert.equal((await ids()).length, 150 % value || value);
    await bottomGeometry(label + '-last');
    await page.locator('#search').fill('合成素材 150'); await tick();
    assert.equal(await page.locator('.asset-card').count(), 1);
    assert.equal(await page.locator('#asset-pagination').isVisible(), false);
    await page.locator('#search').fill(''); await tick();
    assert.deepEqual(await ids(), first, 'clearing a search resets to page one');
    checks.push(label + ': all150 assets reachable without duplication; previous/next/search/last-page bounds pass');
  }
  try {
    await launch(); await resize(1480, 940); await browse('mode', 'scroll'); await browse('custom', 64);
    for (const appearance of ['modern', 'classic']) {
      await layout(appearance);
      for (const [width, height] of [[1480, 940], [850, 600]]) {
        await resize(width, height); await journey(64, appearance + '-' + width + '-64');
      }
    }
    await page.locator('#search').fill('单页验收'); await tick();
    assert.equal(await page.locator('.asset-card').count(), 64);
    assert.match(await page.locator('#asset-count').innerText(), /64/);
    assert.equal(await page.locator('#asset-pagination').isVisible(), false, 'exactly64 matched assets form one complete page');
    assert.deepEqual((await ids()).sort(), fixture.assets.slice(0, 64).map(asset => asset.id).sort(), 'the single page contains every matched asset');
    await page.locator('.main').evaluate(main => { main.scrollTop = main.scrollHeight; }); await tick();
    const singlePage = await page.locator('.asset-card').last().boundingBox();
    assert.ok(singlePage.y + singlePage.height <= (await page.evaluate(() => innerHeight)) + 1, 'the last of64 matched assets is reachable by scrolling');
    await page.screenshot({ path: path.join(output, 'exact64-single-page.png') });
    checks.push('exactly64 matches mount all64 and correctly omit a redundant next page');
    await page.locator('#search').fill(''); await tick();
    await layout('modern'); await resize(1480, 940); await browse('size', 24); await journey(24, 'modern-preset24');
    await browse('custom', 64); await app.close(); app = null; await launch();
    assert.equal(await page.locator('#asset-grid').getAttribute('data-browse-mode'), 'scroll');
    assert.equal(await page.locator('.asset-card').count(), 64);
    await bottomGeometry('restart-64');
    checks.push('restart remembers scroll browsing and custom64, with reachable pagination');
    assert.equal(sha256(await fs.readFile(assetFile)), originalHash);
    assert.deepEqual(errors, []);
    const result = { passed: true, groups: checks.length, checks, contexts, geometries, pageErrors: errors, originalsUnchanged: true, isolatedLibrary: true };
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    await fs.writeFile(path.join(output, 'failure.json'), JSON.stringify({ checks, contexts, errors, geometries, message: error.message, stack: error.stack }, null, 2));
    throw error;
  } finally {
    if (app) await app.close();
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('anshelf-scroll-pagination-'));
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
