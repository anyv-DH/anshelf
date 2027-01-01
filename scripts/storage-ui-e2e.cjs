/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.ANSHELF_PLAYWRIGHT || 'playwright');
const { sha256 } = require('../core/files.cjs');

async function main() {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-storage-e2e-')));
  const root = path.join(base, 'library');
  const profile = path.join(base, 'profile');
  const source = path.join(base, '人物.fla');
  await fs.mkdir(path.join(root, 'assets'), { recursive:true });
  await fs.writeFile(source, 'example');
  const hash = await sha256(source);
  const managedPath = 'assets/' + hash + '.fla';
  await fs.copyFile(source, path.join(root, managedPath));
  const record = { id:'abc', name:'人物', hash, kind:'fla', extension:'.fla', sourcePaths:[source], managedPath,
    categoryIds:[], tags:['人物'], favorite:true, previewStatus:'failed' };
  const index = path.join(root, 'library.json');
  await fs.writeFile(index, JSON.stringify({version:1,assets:[record],history:[],categories:[]}));
  const executable = process.env.ANSHELF_UI_EXECUTABLE;
  const app = await _electron.launch({ executablePath:executable || require('electron'),
    args:[...(executable ? [] : [path.resolve(__dirname,'..')]), '--user-data-dir=' + profile],
    env:{ ...process.env, ANSHELF_DATA_DIR:root } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(6000);
    await page.waitForLoadState('domcontentloaded');
    page.on('pageerror', error => errors.push(error.message));
    await app.evaluate(({ dialog, shell }, base) => {
      const path = process.getBuiltinModule('path');
      const fs = process.getBuiltinModule('fs').promises;
      dialog.showMessageBox = async () => ({response:0});
      shell.trashItem = async file => {
        if (path.dirname(file) !== path.join(base,'library','assets')) throw new Error('unexpected recycle path');
        await fs.rename(file, path.join(base,'recycled.fla'));
      };
    },base);
    await page.evaluate(() => {
      localStorage.setItem('anshelf-onboarding-v1',JSON.stringify({status:'skipped'}));
      localStorage.setItem('anshelf-check-updates-on-start','false');
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    });
    await page.reload();
    await page.locator('#workspace-tools summary').click();
    await page.locator('[data-action="storage"]').click();
    const letter = page.locator('#storage-panel .storage-letter');
    await page.locator('[data-action="storage-scan"]').waitFor();
    assert.equal(await letter.count(), 1, 'Storage includes the in-app letter');
    assert.ok(await letter.evaluate(node => node.open), 'Show the letter for a legacy library');
    assert.match(await letter.innerText(), /对不起，给大家添麻烦了/);
    await letter.locator('summary').click();
    await page.locator('[data-action="storage-scan"]').click();
    await page.locator('[data-action="storage-identical"]').waitFor();
    assert.equal(await letter.evaluate(node => node.open), false, 'Scanning respects a closed letter');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(850,600));
    await page.waitForFunction(() => innerWidth <= 850);
    assert.ok(await page.locator('#storage-panel').evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    if (process.env.ANSHELF_UI_CAPTURE) await page.screenshot({path:process.env.ANSHELF_UI_CAPTURE});
    await page.locator('[data-action="storage-identical"]').click();
    await page.locator('#storage-panel [role=status]').filter({hasText:'已关联 1 项'}).waitFor();
    assert.equal((await page.evaluate(async () => (await window.shelf.snapshot()).assets[0]?.linkedPath)),source);
    const current = JSON.parse(await fs.readFile(index,'utf8'));
    assert.equal(current.assets[0].linkedPath, source);
    assert.equal(current.assets[0].favorite,true);
    assert.equal(current.version,2);
    assert.equal(current.assets[0].pendingCleanup,undefined, await page.locator('#storage-panel [role=status]').textContent());
    assert.equal(await sha256(source), hash);
    assert.equal(await sha256(path.join(base,'recycled.fla')),hash);
    await page.reload();
    await page.locator('#workspace-tools summary').click();
    await page.locator('[data-action="storage"]').click();
    await letter.waitFor();
    assert.equal(await letter.evaluate(node => node.open), false, 'Linked libraries start with the letter collapsed');
    await letter.locator('summary').click();
    assert.ok(await letter.locator('p').first().isVisible());
    assert.deepEqual(errors,[]);
    console.log('Storage UI: original link, metadata, safe recycle, compact layout OK');
  } finally {
    await app.close();
    await fs.rm(base,{recursive:true,force:true,maxRetries:4});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
