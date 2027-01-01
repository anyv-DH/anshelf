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
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-agent-ui-'));
  const source = path.join(temp, '拟音');
  let app;
  try {
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, '开门.wav'), wav);
    const executable = process.env.ANSHELF_UI_EXECUTABLE;
    app = await _electron.launch({ executablePath: executable || require('electron'), args: [...(executable ? [] : [root]), '--user-data-dir=' + path.join(temp, 'profile')],
      env: { ...process.env, ANSHELF_DATA_DIR: path.join(temp, 'library') }, timeout: 30000 });
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), Boolean(executable));
    await app.evaluate(({ clipboard, dialog }, directory) => {
      clipboard.writeText = value => { globalThis.agentTestClipboard = value; };
      dialog.showOpenDialog = async (_window, options) => {
        if (!options.properties.includes('openDirectory')) throw new Error('Expected directory picker');
        return { canceled: false, filePaths: [directory] };
      };
    }, source);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.waitForFunction(() => document.getElementById('onboarding-dialog')?.open || localStorage.getItem('anshelf-onboarding-v1'));
    await page.evaluate(() => localStorage.setItem('anshelf-check-updates-on-start', 'false'));
    const dismiss = page.locator('#onboarding-dialog[open] [data-onboarding-action="skip"]');
    if (await dismiss.isVisible()) await dismiss.click();
    await page.locator('#workspace-tools summary').click();
    await page.locator('#workspace-tools').getByRole('button', { name: 'Agent 接口' }).click();
    await page.getByText('接口未开启', { exact: true }).waitFor();
    await page.getByRole('button', { name: '开启并复制提示词' }).click();
    await page.getByRole('status').filter({ hasText: '已复制。粘贴到 Agent 聊天框发送即可。' }).waitFor();
    const prompt = await app.evaluate(() => globalThis.agentTestClipboard);
    const url = /连接地址：(http:\/\/127\.0\.0\.1:\d+\/mcp)/.exec(prompt)?.[1];
    const token = /Authorization: Bearer ([\w-]{43})/.exec(prompt)?.[1];
    assert.ok(url && token, 'Copied prompt must include working address and credentials');
    const preview = await page.getByLabel('给 Agent 的提示词').inputValue();
    assert.ok(preview.includes(url) && !preview.includes(token), 'On-screen preview must redact the key');
    if (process.env.ANSHELF_AGENT_SCREENSHOT) await page.locator('#dialog').screenshot({ path: process.env.ANSHELF_AGENT_SCREENSHOT });
    const command = prompt.split('\n').filter(line => /^(?:\$|function |if |\(Invoke)/.test(line)).join('\n');
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '& ([scriptblock]::Create($env:ANSHELF_AGENT_TEST_SCRIPT))'], {
      env: { ...process.env, ANSHELF_AGENT_TEST_SCRIPT: "$ErrorActionPreference = 'Stop'\n" + command }, timeout: 15000, windowsHide: true,
    });
    assert.ok(JSON.parse(stdout).some(tool => tool.name === 'asset_import'));
    await page.getByRole('button', { name: '选取导入文件夹' }).click();
    await page.getByText(await fs.realpath(source), { exact: true }).waitFor();
    const request = async (key, body) => fetch(url, { method: 'POST', headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const rpc = (name, args) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    const result = await (await request(token, rpc('asset_import', { mode: 'audio', directory: '.' }))).json();
    assert.equal(result.result.structuredContent.added, 1);
    assert.deepEqual(await fs.readFile(path.join(source, '开门.wav')), wav);
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await page.locator('#asset-grid').getByRole('heading', { name: '开门.wav', exact: true }).waitFor();
    // The workspace menu may still be open behind the dialog.
    if (await page.locator('#workspace-tools').getAttribute('open') === null) await page.locator('#workspace-tools summary').click();
    await page.locator('#workspace-tools').getByRole('button', { name: 'Agent 接口' }).click();
    await page.getByRole('button', { name: '断开 Agent' }).click();
    await page.getByText('接口未开启', { exact: true }).waitFor();
    await assert.rejects(request(token, rpc('asset_search', {})), /fetch failed/);
    assert.deepEqual(pageErrors, []);
    console.log('Passed: one settings entry, copied prompt connects in PowerShell, folder import appears in desktop UI, disconnect revokes access.');
  } finally {
    if (app) await app.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
