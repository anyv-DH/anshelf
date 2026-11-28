/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const { chromium } = require(process.env.ANSHELF_PLAYWRIGHT || 'playwright');
const root = path.resolve(__dirname, '..');
const pluginRoot = process.env.ANSHELF_PANEL_ROOT || path.join(root, 'plugin');

async function main() {
  const media = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-panel-audio-'));
  const samples = Buffer.alloc(44 + 8000 * 2 * 12);
  samples.write('RIFF', 0); samples.writeUInt32LE(samples.length - 8, 4); samples.write('WAVEfmt ', 8);
  samples.writeUInt32LE(16, 16); samples.writeUInt16LE(1, 20); samples.writeUInt16LE(1, 22);
  samples.writeUInt32LE(8000, 24); samples.writeUInt32LE(16000, 28); samples.writeUInt16LE(2, 32);
  samples.writeUInt16LE(16, 34); samples.write('data', 36); samples.writeUInt32LE(samples.length - 44, 40);
  const urls = await Promise.all(['对白 一.wav', '对白 二.wav'].map(async name => {
    const file = path.join(media, name); await fs.writeFile(file, samples); return pathToFileURL(file).href;
  }));
  const ffmpeg = process.env.ANSHELF_TEST_FFMPEG;
  if (ffmpeg) {
    const mp3 = path.join(media, '对白 二.mp3');
    execFileSync(ffmpeg, ['-v', 'error', '-i', path.join(media, '对白 二.wav'), '-codec:a', 'libmp3lame', '-q:a', '4', mp3], { windowsHide: true });
    urls[1] = pathToFileURL(mp3).href;
  }
  const shortWav = Buffer.from(samples.subarray(0, 44 + 2240 * 2));
  shortWav.writeUInt32LE(shortWav.length - 8, 4);
  shortWav.writeUInt32LE(shortWav.length - 44, 40);
  const shortFile = path.join(media, '短音效.wav');
  await fs.writeFile(shortFile, shortWav);
  urls.push(pathToFileURL(shortFile).href);
  const browser = await chromium.launch({ headless: true, channel: 'msedge', args: ['--mute-audio'] });
  const errors = [], checks = [];
  const audioOutput = path.join(root, 'test-output/plugin-layout-preview');
  await fs.mkdir(audioOutput, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 460, height: 540 }, deviceScaleFactor: 2 });
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  try {
    await context.exposeBinding('openImportSettings', async (source, id, params) => {
      assert.equal(params, '');
      assert.equal(id, 'com.anshelf.receiver.import-settings');
      const settingsPage = await context.newPage();
      await settingsPage.setViewportSize({ width: 380, height: 440 });
      await settingsPage.addInitScript(theme => { window.testManagerTheme = theme; }, await source.page.evaluate(() => window.panelTest.theme));
      await settingsPage.goto(pathToFileURL(path.join(pluginRoot, 'import-settings.html')).href);
    });
    await context.exposeBinding('closeImportSettings', async source => { if (!source.page.isClosed()) await source.page.close(); });
    await context.exposeBinding('relayCepEvent', async (source, event) => {
      // Real CEP 6.1+ parses JSON event.data before invoking the recipient.
      const forwarded = { ...event, data: typeof event.data === 'string' ? JSON.parse(event.data) : event.data };
      for (const target of context.pages()) {
        if (target === source.page || target.isClosed()) continue;
        await target.evaluate(event => { const handler = window.panelTest.listeners[event.type]; if (handler) handler(event); }, forwarded).catch(error => { if (!target.isClosed()) throw error; });
      }
    });
    await context.addInitScript((mediaUrls) => {
      window.panelTest = { frameRate: 24, theme: 'dark', audioFailed: false, listeners: {}, pending: null, response: null, heartbeatError: false, completed: [], prepared: [], imports: [], importOptions: [], saveCodes: [], importResult: null, resized: [], remembered: [],
        settings: { categories: [{ id:'effect-root',name:'特效素材',parentId:null,scope:'effect' }, { id:'effect-child',name:'旋转特效',parentId:'effect-root',scope:'effect' }, { id:'people',name:'人物',parentId:null,scope:'ordinary' }, { id:'audio',name:'音频',parentId:null,scope:'audio' }, { id:'shared',name:'通用文件夹',parentId:null,scope:'all' }], defaults: { mode:'effect',categoryId:'effect-child',previewResolution:2048,preferExistingPreview:true }, preferences: { ordinary:{previewResolution:512,preferExistingPreview:true},effect:{previewResolution:2048,preferExistingPreview:true} } } };
      const queue = {
        root: '/managed',
        panelTheme() { return window.testManagerTheme || window.panelTest.theme; },
        audioMediaUrl(id) { return mediaUrls[id === '0' ? 0 : id === '3' ? 2 : 1]; },
        audioMetadataUrls(ids) { return new Map(ids.filter(id => id !== '4').map(id => [id, this.audioMediaUrl(id)])); },
        listAudio: () => Array.from({ length: 64 }, (_, i) => ({ id: String(i), name: i === 2 ? '对白 3 · 第十二场 雨夜车站的对白备选录音与现场底噪' : '对白 ' + (i + 1), tags: [i === 62 ? '主角' : '路人'], originalName: 'take-' + i + '.wav', extension: i === 63 ? '.ogg' : i === 1 && mediaUrls[1].endsWith('.mp3') ? '.mp3' : '.wav', insertable: i !== 63, categoryIds: i === 0 ? ['dialogue'] : i === 1 ? ['sound'] : i === 62 ? ['lead', 'bgm'] : [] })),
        audioCatalog() {
          return { assets: this.listAudio(), categories: [{ id: 'sound', parentId: null, name: '音效', systemKey: 'audio' }, { id: 'dialogue', parentId: 'sound', name: window.panelTest.renamedDialogue || '对白' }, { id: 'lead', parentId: 'dialogue', name: '主角对白' }, { id: 'bgm', parentId: null, name: '背景音乐', systemKey: 'bgm' }] };
        },
        createAudioCheck() { return { id: 'audio-check-AbCd12', url: () => mediaUrls[2], dispose: () => { window.panelTest.disposedAudioCheck = true; } }; },
        audioInsertRequest(id) { window.panelTest.audioId = id; return { name: '对白 ' + (Number(id) + 1), sourceURI: 'file:///managed/assets/example.wav' }; },
        heartbeat() { if (window.panelTest.heartbeatError) throw new Error('写入失败'); },
        pending() { return window.panelTest.pending; },
        prepare(request) { window.panelTest.prepared.push(request.requestId); return { ...request, managedRoot: 'file:///managed' }; },
        complete(request, result) { window.panelTest.completed.push({ requestId: request.requestId, result }); if (window.panelTest.pending && window.panelTest.pending.requestId === request.requestId) window.panelTest.pending = null; },
        documentImportSettings() { return window.panelTest.settings; },
        rememberDocumentImportOptions(options) { window.panelTest.remembered.push(options); },
        requestDocumentImport(file, options) { window.panelTest.imports.push(file); window.panelTest.importOptions.push(options); return { requestId:'current-document',createdAt:Date.now() }; },
        documentImportResult() { return window.panelTest.importResult; },
        clearDocumentImport() { window.panelTest.importResult = null; }
      };
      window.__adobe_cep__ = { getSystemPath: () => '/extension',
        resizeContent(width,height) { window.panelTest.resized.push([width,height]); throw new Error('Docked panel cannot resize'); },
        addEventListener(name,callback) { window.panelTest.listeners[name]=callback; },
        removeEventListener(name) { delete window.panelTest.listeners[name]; },
        dispatchEvent(event) { window.relayCepEvent(event); },
        requestOpenExtension(id,params) { window.openImportSettings(id,params); },
        closeExtension() { window.setTimeout(() => window.closeImportSettings(),40); },
        evalScript(code, callback) {
          if (code.includes('d.frameRate')) { callback(String(window.panelTest.frameRate)); return; }
          if (code.includes('AnShelfInsertAudio')) {
            window.panelTest.audioCode = code;
            if (window.panelTest.probePrevious && !code.includes('previousAudio')) {
              window.panelTest.disposedAudioCheck = false;
              callback(JSON.stringify({ version: 1, ok: false, probeFormat: 'wav', probePosition: 'same-frame' })); return;
            }
            const complete = () => callback(JSON.stringify(window.panelTest.audioFailed ? {version:1,ok:false,error:'锁定图层'} : {version:1,ok:true,frame:17}));
            if (window.panelTest.deferAudio) window.panelTest.audioResponse = complete; else complete();
            return;
          }
          if (code.includes('AnShelfCurrentDocumentInfoForLibrary')) { callback(JSON.stringify({version:1,ok:true,documentId:42,name:'当前作品.fla',file:'C:\\works\\当前作品.fla'})); return; }
          if (code.includes('AnShelfCurrentDocumentForLibrary')) { window.panelTest.saveCodes.push(code); window.panelTest.saveResponse=callback; return; }
          if (!code.includes('AnShelfInsertWhole')) { callback('42'); return; }
          window.panelTest.response=callback;
        }
      };
      window.cep_node = { require(name) {
        if (name==='path') return { join:(...parts)=>parts.join('/') };
        if (name==='crypto') return { randomBytes:()=>({toString:()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')}) };
        if (name==='process') return { env:{APPDATA:'/appdata'} };
        return { Queue:function(){return queue;},localURI:value=>'file:///'+value, documentImportOptions:options=>options };
      }};
      const intervals = [];
      window.setInterval = callback => intervals.push(callback);
      window.panelTest.tick = () => intervals.forEach(run => run());
    }, urls);
    const manifest = await fs.readFile(path.join(pluginRoot, 'CSXS/manifest.xml'), 'utf8');
    const entry = manifest.match(/<Extension Id="com\.anshelf\.receiver\.panel">[\s\S]*?<MainPath>\.\/([^<]+)<\/MainPath>/)[1];
    const panel = await context.newPage(), audio = panel;
    await panel.goto(pathToFileURL(path.join(pluginRoot, entry)).href);
    const add = panel.locator('#add-current'), insert = panel.locator('#insert');
    const addStatus = panel.locator('#add-current-status'), insertStatus = panel.locator('#insert-status');
    assert.equal(await panel.locator('#add-confirm').count(), 0);
    assert.equal(await panel.getByRole('button', { name: /收小|展开面板/ }).count(), 0);
    assert.match(await add.textContent(), /保存并加入素材库/);
    assert.match(await insert.textContent(), /插入素材/);
    for (const [width, height] of [[350, 400], [460, 540]]) {
      await panel.setViewportSize({ width, height });
      const [left, right, search] = await panel.locator('#add-current, #insert, #audio-query').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
      assert.ok(left.x < right.x && right.right < width - 75);
      assert.ok(left.width >= 96 && left.width <= 140 && right.width >= 54 && right.width <= 90);
      assert.ok(left.height >= 26 && left.height <= 31 && right.height === left.height);
      assert.equal(left.y, right.y);
      assert.ok(left.bottom < search.top);
    }
    checks.push('one manifest entry loads the compact action buttons side by side above the audio search');
    assert.match(await audio.locator('#audio-count').textContent(), /64/);
    assert.equal(await audio.locator('#audio-results li').count(), 40);
    const length = audio.locator('#audio-results li small').first();
    await length.filter({ hasText: '12 秒 · 288 帧' }).waitFor({ timeout: 2500 });
    await audio.locator('#audio-results li small').nth(4).filter({ hasText: '时长未知' }).waitFor({ timeout: 2500 });
    assert.equal(await audio.locator('#audio-preview').evaluate(player => player.paused), true);
    const shortLength = audio.locator('#audio-results li small').nth(3);
    await audio.evaluate(() => { window.panelTest.frameRate = 25; window.panelTest.tick(); });
    await shortLength.filter({ hasText: '0.28 秒 · 7 帧' }).waitFor({ timeout: 2500 });
    await audio.evaluate(() => { window.panelTest.frameRate = 30; window.panelTest.tick(); });
    await shortLength.filter({ hasText: '0.28 秒 · 9 帧' }).waitFor({ timeout: 2500 });
    await length.filter({ hasText: '12 秒 · 360 帧' }).waitFor({ timeout: 2500 });
    await audio.evaluate(() => { window.panelTest.frameRate = null; window.panelTest.tick(); });
    await length.filter({ hasText: /^12 秒$/ }).waitFor({ timeout: 2500 });
    await audio.evaluate(() => { window.panelTest.frameRate = 24; window.panelTest.tick(); });
    assert.equal(await audio.locator('#audio-results').evaluate(list => getComputedStyle(list, '::-webkit-scrollbar').width), '6px');
    const previews = path.join(root, 'test-output', 'audio-panel-0326-unified');
    await fs.mkdir(previews, { recursive: true });
    for (const [theme, color] of [['bluewhite', 'rgb(255, 255, 255)'], ['sage', 'rgb(240, 244, 241)'], ['dark', 'rgb(23, 21, 32)']]) {
      await panel.evaluate(theme => { window.panelTest.theme = theme; window.panelTest.tick(); }, theme);
      await panel.waitForFunction(color => getComputedStyle(document.documentElement).backgroundColor === color, color);
      if (theme === 'bluewhite') await panel.screenshot({ path: path.join(previews, 'bluewhite.png'), scale: 'css' });
    }
    assert.equal(await panel.getByRole('button', { name: 'AN 深灰' }).count(), 0);
    await panel.evaluate(() => { window.panelTest.theme = 'animate'; window.panelTest.tick(); });
    await panel.waitForFunction(() => getComputedStyle(document.documentElement).backgroundColor === 'rgb(50, 50, 50)');
    await panel.setViewportSize({ width: 350, height: 400 });
    await panel.screenshot({ path: path.join(previews, 'animate-dark.png'), scale: 'css' });
    await panel.evaluate(() => { window.panelTest.theme = 'dark'; window.panelTest.tick(); });
    checks.push('real audio metadata, document frame rate, slim scrollbar, and immediate application of the palette selected in the manager');
    const audioLayout = audio.getByRole('button', { name: '双排音频列表' });
    const firstTwo = async () => audio.locator('#audio-results li').evaluateAll(items => items.slice(0, 2).map(item => { const box = item.getBoundingClientRect(); return { x: box.x, y: box.y }; }));
    await audio.setViewportSize({ width: 460, height: 540 });
    const initial = await firstTwo();
    assert.equal(initial[0].x, initial[1].x);
    await audioLayout.click();
    assert.equal(await audioLayout.getAttribute('aria-pressed'), 'true');
    const double = await firstTwo();
    assert.equal(double[0].y, double[1].y);
    assert.ok(double[1].x > double[0].x);
    await audio.screenshot({ path: path.join(previews, 'double.png'), scale: 'css' });
    assert.equal(await audio.locator('#audio-results li').count(), 40);
    await audioLayout.click();
    await audio.screenshot({ path: path.join(previews, 'single.png'), scale: 'css' });
    checks.push('the audio panel switches between one and two columns');
    const listen1 = audio.getByRole('button', { name: '试听 对白 1', exact: true });
    await listen1.click({ timeout: 3500 });
    await audio.waitForFunction(() => { const player = document.getElementById('audio-preview'); return !player.paused && player.currentTime > .08 && player.duration > 10; });
    await audio.getByRole('button', { name: '暂停 对白 1', exact: true }).click();
    await audio.locator('#audio-seek').focus();
    await audio.keyboard.press('End');
    await audio.waitForFunction(() => document.getElementById('audio-preview').currentTime > 11);
    await audio.keyboard.press('Home');
    await audio.waitForFunction(() => document.getElementById('audio-preview').currentTime === 0);
    assert.equal(await audio.locator('#audio-preview').evaluate(player => player.paused), true);
    await listen1.click();
    await audio.getByRole('button', { name: '试听 对白 2', exact: true }).click();
    await audio.waitForFunction(url => { const player = document.getElementById('audio-preview'); return player.currentSrc === url && player.currentTime > .08; }, urls[1]);
    for (const [width, height] of [[350, 400], [460, 540]]) {
      await audio.setViewportSize({ width, height });
      const layout = await audio.evaluate(() => {
        const list = document.getElementById('audio-results');
        const bounded = ['#audio-refresh', '#audio-query', '#audio-category-toggle', '#audio-next', '#audio-stop', '.audio-listen', '.audio-insert'].every(selector => {
          const { left, top, right, bottom } = document.querySelector(selector).getBoundingClientRect();
          return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
        });
        return { bounded, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, scrollable: list.scrollHeight > list.clientHeight && list.scrollWidth === list.clientWidth, visibleResultSpace: list.clientHeight };
      });
      assert.deepEqual([layout.width, layout.height, layout.bounded, layout.scrollable], [width, height, true, true]);
      assert.ok(layout.visibleResultSpace >= 145, JSON.stringify(layout));
    }
    await audio.screenshot({ path: path.join(audioOutput, 'audio-search.png'), scale: 'css' });
    await audio.setViewportSize({ width: 350, height: 400 });
    await audio.getByRole('button', { name: '停止试听' }).click();
    assert.equal(await audio.locator('#audio-preview').getAttribute('src'), null);
    await audio.locator('#audio-category-toggle').click();
    assert.equal(await audio.locator('[data-category-id="dialogue"]').isVisible(), false);
    await audio.locator('[data-toggle-category="sound"]').click();
    assert.equal(await audio.locator('[data-category-id="dialogue"]').isVisible(), true);
    await audio.locator('[data-toggle-category="dialogue"]').click();
    assert.equal(await audio.locator('[data-category-id="lead"]').isVisible(), true);
    await audio.screenshot({ path: path.join(audioOutput, 'audio-categories.png'), scale: 'css' });
    await audio.locator('[data-category-id="dialogue"]').click();
    assert.equal(await audio.locator('#audio-results li').count(), 2);
    await audio.locator('#audio-category-toggle').click();
    await audio.locator('[data-toggle-category="sound"]').click();
    assert.equal(await audio.locator('[data-category-id="dialogue"]').isVisible(), false);
    assert.equal(await audio.locator('#audio-results li').count(), 2);
    await audio.evaluate(() => { window.panelTest.renamedDialogue = '已更新对白'; });
    await audio.locator('#audio-refresh').click();
    assert.match(await audio.locator('#audio-category-toggle').textContent(), /已更新对白/);
    await audio.locator('#audio-category-toggle').click();
    await audio.locator('[data-category-id="uncategorized"]').click();
    assert.match(await audio.locator('#audio-count').textContent(), /61/);
    await audio.locator('#audio-category-toggle').click();
    await audio.locator('[data-category-id="all"]').click();
    await audio.locator('#audio-next').click();
    assert.equal(await audio.locator('#audio-results li').count(), 24);
    assert.equal(await audio.getByRole('button', { name: '插入 对白 64 到当前帧' }).isDisabled(), true);
    await audio.locator('#audio-query').fill('主角 take-62');
    assert.equal(await audio.locator('#audio-results li').count(), 1);
    await audio.getByRole('button', { name: '试听 对白 63', exact: true }).click();
    await audio.waitForFunction(() => !document.getElementById('audio-preview').paused);
    await audio.evaluate(() => { window.panelTest.deferAudio = true; });
    await audio.getByRole('button', { name: '插入 对白 63 到当前帧' }).click();
    assert.ok(await add.isDisabled());
    await audio.evaluate(() => {
      window.panelTest.pending = {version:2,requestId:'first',asset:{id:'first',name:'测试素材'}};
      window.panelTest.tick();
    });
    assert.ok(await insert.isDisabled());
    await audio.evaluate(() => { window.panelTest.deferAudio = false; window.panelTest.audioResponse(); });
    assert.ok(await insert.isEnabled());
    assert.ok(await add.isEnabled());
    assert.equal(await audio.locator('#audio-preview').evaluate(player => player.paused), true);
    assert.match(await audio.locator('#audio-message').textContent(), /已作为数据流插入所选图层的第 17 帧/);
    assert.equal(await audio.evaluate(() => window.panelTest.audioId), '62');
    assert.match(await audio.evaluate(() => window.panelTest.audioCode), /AnShelfInsertAudio/);
    await audio.evaluate(() => { window.panelTest.probePrevious = true; });
    await audio.getByRole('button', { name: '插入 对白 63 到当前帧' }).click();
    await audio.waitForFunction(() => window.panelTest.disposedAudioCheck && window.panelTest.audioCode.includes('previousAudio'));
    assert.match(await audio.evaluate(() => window.panelTest.audioCode), /same-frame.*0\.28/);
    await audio.evaluate(() => { window.panelTest.probePrevious = false; });

    await audio.locator('#audio-query').fill('take-0.wav');
    await audio.getByRole('button', { name: '插入 对白 1 到当前帧' }).click();
    await audio.getByRole('button', { name: '插入 对白 1 到当前帧' }).click();
    await audio.evaluate(() => { window.panelTest.audioFailed = true; });
    await audio.locator('#audio-query').fill('take-1.wav');
    await audio.getByRole('button', { name: '插入 对白 2 到当前帧' }).click();
    await audio.locator('#audio-message').filter({ hasText: '锁定图层' }).waitFor();
    await audioLayout.click();
    assert.match(await insertStatus.textContent(), /粘贴到舞台|待插入/);
    await insert.click();
    assert.equal(await insertStatus.textContent(), '正在粘贴…');
    await panel.evaluate(() => { window.panelTest.audioCode = null; });
    await audio.getByRole('button', { name: '插入 对白 2 到当前帧' }).click();
    assert.equal(await panel.evaluate(() => window.panelTest.audioCode), null);
    await panel.evaluate(() => window.panelTest.response(JSON.stringify({version:1,ok:true})));
    assert.equal(await insertStatus.textContent(), '已粘贴 ✓');
    checks.push('audio insertion and stage paste share an operation lock and keep their own receipts');
    await audio.reload();
    assert.equal(await audioLayout.getAttribute('aria-pressed'), 'true');
    await audio.getByRole('button', { name: '常用', exact: true }).click();
    assert.deepEqual(await audio.locator('#audio-results li strong').allTextContents(), ['对白 1', '对白 63']);
    await panel.evaluate(() => { window.panelTest.theme = 'animate'; window.panelTest.tick(); });
    checks.push('audio layout and successful insertion history persist after reopen');
    checks.push('local ' + (ffmpeg ? 'WAV and MP3' : 'WAV') + ' playback, seek, category disclosure, search, refresh, and pagination for 64 audio assets');
    const originalBounds = await panel.locator('.receiver-actions').boundingBox();
    async function openSettings() {
      const opened=context.waitForEvent('page'); await add.click();
      const dialog=await opened; await dialog.locator('#add-confirm').waitFor({state:'visible'});
      assert.deepEqual(await panel.locator('.receiver-actions').boundingBox(),originalBounds);
      assert.deepEqual(await panel.evaluate(()=>window.panelTest.resized),[]);
      assert.equal(await dialog.locator('html').getAttribute('data-panel-theme'), 'animate');
      return dialog;
    }
    async function choose(dialog,name,value) {
      const button=dialog.locator(name==='category'?'#import-category':'#preview-resolution');
      const menu=dialog.locator(name==='category'?'#category-options':'#resolution-options');
      if (!await menu.isVisible()) await button.click();
      await menu.locator(`[role="option"][data-value="${value}"]`).click();
    }
    let dialog=await openSettings();
    assert.equal(await dialog.locator('#current-file').textContent(),'当前作品.fla');
    assert.equal(await dialog.locator('#preview-resolution').evaluate(e=>e.value),'2048');
    assert.equal(await dialog.locator('#import-effect').getAttribute('aria-pressed'),'true');
    assert.match(await dialog.locator('#category-options').textContent(),/特效素材 \/ 旋转特效/);
    assert.doesNotMatch(await dialog.locator('#category-options').textContent(),/人物|音频/);
    await dialog.locator('#category-search').fill('旋转');
    assert.doesNotMatch(await dialog.locator('#category-options').textContent(),/通用文件夹/);
    await dialog.locator('#import-ordinary').click();
    assert.equal(await dialog.locator('#preview-resolution').evaluate(e=>e.value),'512');
    await dialog.locator('#category-search').fill('');
    assert.match(await dialog.locator('#category-options').textContent(),/人物/);
    await dialog.locator('#import-effect').click();
    assert.equal(await dialog.locator('#preview-resolution').evaluate(e=>e.value),'2048');
    await dialog.locator('#preview-resolution').click();
    await dialog.keyboard.press('Home'); await dialog.keyboard.press('ArrowDown');
    assert.equal(await dialog.locator('#resolution-options [data-value="256"]').evaluate(e=>e===document.activeElement),true);
    await dialog.keyboard.press('End'); await dialog.keyboard.press('ArrowUp'); await dialog.keyboard.press('Enter');
    assert.equal(await dialog.locator('#preview-resolution').evaluate(e=>e.value),'1024');
    await dialog.keyboard.press('ArrowDown'); await dialog.keyboard.press('Escape');
    assert.equal(await dialog.locator('#resolution-options').isVisible(),false);
    await dialog.locator('#confirm-save').focus(); await dialog.keyboard.press('Tab');
    assert.equal(await dialog.locator('#import-ordinary').evaluate(e=>e===document.activeElement),true);
    await dialog.keyboard.press('Shift+Tab');
    assert.equal(await dialog.locator('#confirm-save').evaluate(e=>e===document.activeElement),true);
    for (const [width,height] of [[340,400],[380,440],[480,500]]) {
      await dialog.setViewportSize({width,height});
      assert.equal(await dialog.locator('#add-confirm').evaluate(e=>e.scrollWidth<=e.clientWidth&&Array.from(e.querySelectorAll('h1,.confirmation-actions button')).every(button=>{const r=button.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&button.scrollWidth<=button.clientWidth;})),true);
    }
    const out=path.join(root,'test-output');await fs.mkdir(out,{recursive:true});
    await dialog.setViewportSize({width:380,height:440});await dialog.screenshot({path:path.join(out,'panel-import-independent.png'),scale:'css'});
    const cancelled=dialog.waitForEvent('close');await dialog.locator('#confirm-cancel').click();await cancelled;
    await addStatus.filter({hasText:'已取消'}).waitFor();
    assert.equal(await panel.evaluate(()=>window.panelTest.saveCodes.length),0);
    checks.push('separate Modeless settings inherit 2K, search categories, change per-mode preferences, use themed keyboard menus, trap focus and cancel without resizing the unified panel');
    dialog=await openSettings();
    const closed=dialog.waitForEvent('close');await dialog.evaluate(()=>window.dispatchEvent(new Event('beforeunload')));await closed;
    await addStatus.filter({hasText:'已取消'}).waitFor();
    assert.equal(await panel.evaluate(()=>window.panelTest.saveCodes.length),0);
    checks.push('closing the independent settings window cancels without saving');
    dialog=await openSettings();
    await choose(dialog,'category','effect-child');await choose(dialog,'resolution','512');await dialog.locator('#prefer-existing-preview').uncheck();
    const confirmed=dialog.waitForEvent('close');await dialog.locator('#confirm-save').click();await confirmed;
    await panel.waitForFunction(()=>window.panelTest.saveCodes.length===1);
    assert.match(await panel.evaluate(()=>window.panelTest.saveCodes[0]),/AnShelfCurrentDocumentForLibrary","42"/);
    assert.equal(await panel.evaluate(()=>window.panelTest.imports.length),0);
    await panel.evaluate(()=>window.panelTest.saveResponse(JSON.stringify({version:1,ok:true,file:'C:\\works\\当前作品.fla'})));
    assert.deepEqual(await panel.evaluate(()=>window.panelTest.importOptions),[{mode:'effect',categoryId:'effect-child',previewResolution:512,preferExistingPreview:false}]);
    await panel.evaluate(()=>{window.panelTest.importResult={version:1,requestId:'current-document',ok:true,assetId:'current',name:'当前作品'};window.panelTest.tick();});
    assert.equal(await addStatus.textContent(),'已加入 ✓');assert.deepEqual(await panel.locator('.receiver-actions').boundingBox(),originalBounds);
    checks.push('confirmed options reach the import only after the fixed document-bound save and receipt completes');
    dialog=await openSettings();const nativeCancelled=dialog.waitForEvent('close');await dialog.locator('#confirm-save').click();await nativeCancelled;
    await panel.waitForFunction(()=>window.panelTest.saveCodes.length===2);
    await panel.evaluate(()=>window.panelTest.saveResponse(JSON.stringify({version:1,ok:false,cancelled:true})));
    assert.equal(await addStatus.textContent(),'已取消');assert.equal(await panel.evaluate(()=>window.panelTest.imports.length),1);
    checks.push('native Save As cancellation after settings does not queue an unsaved document');
    assert.deepEqual(errors,[]);
    await fs.writeFile(path.join(out,'panel-e2e-result.json'),JSON.stringify({checks,pageErrors:errors},null,2));
    console.log(JSON.stringify({checks,pageErrors:errors},null,2));
  } finally { await context.close();await browser.close(); await fs.rm(media, { recursive: true, force: true }); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
