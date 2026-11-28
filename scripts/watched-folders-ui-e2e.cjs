/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron } = require(process.env.ANSHELF_PLAYWRIGHT || 'playwright');

const root = path.resolve(__dirname, '..');
function wav(sample) {
  const bytes = Buffer.alloc(46);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(38, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36);
  bytes.writeUInt32LE(2, 40); bytes.writeInt16LE(sample, 44);
  return bytes;
}

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-watched-ui-'));
  const source = path.join(temp, '素材下载'), profile = path.join(temp, 'profile'), library = path.join(temp, 'library');
  const executable = process.env.ANSHELF_UI_EXECUTABLE;
  const first = path.join(source, '对白一.wav'), second = path.join(source, '重启补收.wav');
  const errors = [];
  let app, page;
  async function launch() {
    app = await _electron.launch({ executablePath: executable || require('electron'), args: [...(executable ? [] : [root]), '--user-data-dir=' + profile], env: { ...process.env, ANSHELF_DATA_DIR: library }, timeout: 30000 });
    assert.equal(await app.evaluate(({ app }) => app.getVersion()), require('../package.json').version);
    await app.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = async (_parent, options) => {
        if (!options.properties.includes('openDirectory')) throw new Error('Expected folder picker');
        return { canceled: false, filePaths: [directory] };
      };
    }, source);
    page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => typeof window.shelf?.watchedFolders === 'function');
    await page.evaluate(() => localStorage.setItem('anshelf-check-updates-on-start', 'false'));
    await page.waitForFunction(() => document.getElementById('onboarding-dialog')?.open || localStorage.getItem('anshelf-onboarding-v1'));
    const dismiss = page.locator('#onboarding-dialog[open] [data-onboarding-action="skip"]');
    if (await dismiss.isVisible()) await dismiss.click();
  }
  const openTools = async () => {
    await page.locator('#workspace-tools summary').click();
    await page.locator('#workspace-tools [data-action="watch-folders"]').click();
    await page.getByRole('heading', { name: '监控文件夹' }).waitFor();
  };
  async function waitForAssets(count) {
    const deadline = Date.now() + 20000;
    let actual;
    do {
      actual = await page.evaluate(async () => (await window.shelf.snapshot()).assets.length);
      if (actual === count) return;
      await new Promise(resolve => setTimeout(resolve, 400));
    } while (Date.now() < deadline);
    assert.equal(actual, count, 'automatic import did not complete');
  }
  try {
    await fs.mkdir(path.join(source, '子目录'), { recursive: true });
    await fs.writeFile(first, wav(111));
    await fs.writeFile(path.join(source, '截断.wav.crdownload'), wav(222));
    await fs.writeFile(path.join(source, '子目录', '排除.wav'), wav(333));
    await launch();
    await page.locator('.import-entries [data-action="import"]').click();
    await page.locator('#dialog [data-action="watch-folders"]').click();
    await page.getByText('还没有监控文件夹。').waitFor();
    await page.getByRole('button', { name: '选取文件夹' }).click();
    await page.getByText(await fs.realpath(source), { exact: true }).waitFor();
    await waitForAssets(1);
    assert.deepEqual(await fs.readFile(first), wav(111));
    await app.close(); app = null;
    await fs.writeFile(second, wav(444));
    await launch();
    await waitForAssets(2);
    await openTools();
    await page.getByRole('button', { name: '暂停', exact: true }).click();
    await page.getByText('已暂停', { exact: true }).waitFor();
    await page.getByRole('button', { name: '恢复', exact: true }).click();
    await page.getByText('监控中', { exact: true }).waitFor();
    await page.getByRole('button', { name: '移除监控' }).click();
    await page.getByText('还没有监控文件夹。').waitFor();
    const assets = await page.evaluate(async () => (await window.shelf.snapshot()).assets.map(({ originalName, kind, categoryId }) => ({ originalName, kind, categoryId })));
    assert.deepEqual(assets, [{ originalName: '对白一.wav', kind: 'audio', categoryId: null }, { originalName: '重启补收.wav', kind: 'audio', categoryId: null }]);
    assert.deepEqual(await fs.readFile(second), wav(444));
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, packaged: !!executable, nativePickerStubbed: true, checked: ['both entry points', 'native folder selection bridge', 'automatic import', 'restart catch-up', 'pause/resume/removal', 'source bytes unchanged'], pageErrors: errors }, null, 2));
  } finally {
    if (app) await app.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
