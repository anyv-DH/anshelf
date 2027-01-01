/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { _electron } = require(process.env.ANSHELF_PLAYWRIGHT || 'playwright');
const root = path.resolve(__dirname, '..');
const wav = Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000006f00', 'hex');

async function main() {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-local-agent-ui-')));
  const profile = path.join(temp, 'profile');
  const source = path.join(temp, '素材原件');
  const filename = path.join(source, '周野.wav');
  const packaged = process.env.ANSHELF_UI_EXECUTABLE;
  const executable = packaged || require('electron');
  const script = packaged ? path.join(path.dirname(executable), 'resources', 'Agent', 'Invoke-AnShelf.ps1') : path.join(root, 'desktop', 'Invoke-AnShelf.ps1');
  const env = { ...process.env, ANSHELF_DATA_DIR: path.join(temp, 'library') };
  let app;
  async function command(args) {
    const q = value => `'${value.replaceAll("'", "''")}'`;
    const argsText = args.map((arg, index) => index % 2 === 0 && arg[0] === '-' ? arg : q(arg)).join(' ');
    const call = `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference='Stop'; & ${q(script)} -ProfileDirectory ${q(profile)} ${packaged ? '' : `-Executable ${q(executable)} -AppDirectory ${q(root)}`} -TimeoutSeconds 20 ${argsText}`;
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(call, 'utf16le').toString('base64')], { env, timeout: 30000, windowsHide: true });
    const reply = JSON.parse(stdout);
    assert.equal(reply.ok, true);
    return reply.result;
  }
  const tool = (name, args, extra = []) => command(['-Tool', name, '-Json', JSON.stringify(args), ...extra]);
  try {
    await fs.mkdir(profile);
    await fs.mkdir(source);
    await fs.writeFile(filename, wav);
    app = await _electron.launch({ executablePath: executable, args: [...(packaged ? [] : [root]), '--user-data-dir=' + profile], env, timeout: 30000 });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.waitForFunction(() => document.getElementById('onboarding-dialog')?.open || localStorage.getItem('anshelf-onboarding-v1'));
    await page.evaluate(() => localStorage.setItem('anshelf-check-updates-on-start', 'false'));
    await app.evaluate(({ clipboard, dialog }) => {
      clipboard.writeText = () => { throw new Error('unexpected clipboard access'); };
      dialog.showOpenDialog = () => { throw new Error('unexpected file picker'); };
    });
    assert.ok((await command(['-List'])).tools.some(tool => tool.name === 'asset_show_in_app'));
    const { assets: [asset] } = await tool('asset_import', { mode: 'audio', paths: ['周野.wav'] }, ['-ImportDirectory', source]);
    const { category } = await tool('category_create', { name: '角色对白', scope: 'audio' });
    await tool('asset_categorize', { ids: [asset.id], action: 'add', categoryId: category.id });
    await tool('asset_update', { id: asset.id, name: '周野的对白', tags: ['样本'] });
    assert.equal((await tool('asset_search', { query: '样本' })).items[0].id, asset.id);
    await page.evaluate(() => { const search = document.querySelector('#search'); search.value = 'no such asset'; search.dispatchEvent(new Event('input', { bubbles: true })); });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    const result = await tool('asset_show_in_app', { query: '周野' });
    assert.equal(result.items[0].id, asset.id);
    await page.waitForFunction(() => document.querySelector('#search').value === '周野');
    assert.equal(await page.locator('#onboarding-dialog').evaluate(dialog => dialog.open), false);
    await page.locator('#asset-grid').getByRole('heading', { name: '周野的对白.wav', exact: true }).waitFor();
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), false);
    assert.deepEqual(await fs.readFile(filename), wav);
    assert.deepEqual(pageErrors, []);
    console.log('Passed: Windows local tool list, import, search, rename, categorize, restore window, show matching card; no clipboard or file picker.');
  } finally {
    if (app) await app.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.stderr || error.message); process.exitCode = 1; });
