/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function panel({ connected = true, themed = false, canResize = false, deferInspection = false, deferContext = false, settings = { categories: [], defaults: { mode: 'ordinary', categoryId: null, previewResolution: null, preferExistingPreview: true } }, settingsFailure = null } = {}) {
  const button = { disabled: true, textContent: '', title: '', attrs: {}, setAttribute(key, value) { this.attrs[key] = value; }, addEventListener(event, handler) { this.click = handler; } };
  const addButton = { disabled: false, textContent: '', title: '', attrs: {}, setAttribute(key, value) { this.attrs[key] = value; }, addEventListener(event, handler) { this.click = handler; } };
  let pending = null, response, tick, heartbeatError = false, addResponse, importResult = null, importRequest = null, timeOffset = 0;
  const calls = [], completed = [], cleaned = [], inspectionCallbacks = [], parentListeners = {}, childListeners = {};
  const request = id => ({ version: 2, requestId: id, managedRoot: 'managed', asset: { id, name: '一个名字很长的武器素材', hash: 'a'.repeat(64), sourcePath: 'managed/assets/test.fla' } });
  const queue = {
    heartbeat(busy) { calls.push(['heartbeat', busy]); if (heartbeatError) throw new Error('写入失败'); },
    pending() { return pending; },
    prepare(value) { calls.push(['prepare', value.requestId]); return { ...value, managedRoot: 'file:///managed' }; },
    complete(value, result) { completed.push([value.requestId, result]); if (pending && pending.requestId === value.requestId) pending = null; },
    documentImportSettings(file) { calls.push(['settings', file]); if (settingsFailure) throw new Error(settingsFailure); return settings; },
    requestDocumentImport(file, options) { calls.push(['import', file, options]); return importRequest = { requestId: 'add-current', createdAt: Date.now() }; },
    documentImportResult() { return importResult; },
    clearDocumentImport(id) { cleaned.push(id); },
  };
  const receiver = { Queue: function () { return queue; }, localURI: value => 'file:///' + value, documentImportOptions: require('../plugin/queue.cjs').documentImportOptions };
  const cep = { getSystemPath: () => '/extension', evalScript(code, callback) {
    if (code.includes('AnShelfCurrentDocumentInfoForLibrary')) { calls.push(['inspectCurrent', code]); if (deferInspection) inspectionCallbacks.push(callback); else callback(JSON.stringify({ version: 1, ok: true, documentId: 42, name: '当前作品.fla', file: 'C:\\works\\当前作品.fla' })); return; }
    if (code.includes('AnShelfCurrentDocumentForLibrary')) { calls.push(['saveCurrent', code]); addResponse = callback; return; }
    if (!code.includes('AnShelfInsertWhole')) { if (!deferContext) callback('42'); return; }
    calls.push(['evalScript', code]); response = callback;
  } };
  const element = () => ({ value: '', checked: true, hidden: true, textContent: '', innerHTML: '', attrs: {}, style: {}, scrollHeight: 160, getBoundingClientRect() { return { left: 16, top: 190, bottom: 220, width: 348 }; }, querySelectorAll() { return []; }, querySelector() { return null; }, contains() { return true; }, setAttribute(key, value) { this.attrs[key] = value; }, addEventListener(event, fn) { this[event === 'click' ? 'click' : event] = fn; }, focus() {} });
  const confirmation = { hidden: true }, confirmSave = element(), confirmCancel = element();
  const controls = Object.fromEntries(['current-file', 'category-search', 'import-category', 'category-options', 'resolution-options', 'import-ordinary', 'import-effect', 'preview-resolution', 'prefer-existing-preview', 'settings-error'].map(id => [id, element()]));
  const window = { innerWidth: themed ? 380 : 48, innerHeight: themed ? 440 : 88, __adobe_cep__: connected ? cep : null, cep_node: { require(name) { if (name === 'process') return { env: { APPDATA: '/appdata' } }; if (name === 'path') return path; if (name === 'crypto') return require('node:crypto'); return receiver; } }, addEventListener() {}, setTimeout(fn) { fn(); return 1; }, clearTimeout() {} };
  if (canResize) cep.resizeContent = (width, height) => {
    calls.push(['resize', width, height]);
    if (canResize === 'throws') throw new Error('AN owns the docked dimensions');
    if (canResize !== 'ignored') { window.innerWidth = width; window.innerHeight = height; }
  };
  cep.addEventListener = (name, fn) => { parentListeners[name] = fn; };
  cep.removeEventListener = name => { delete parentListeners[name]; };
  const dispatch = event => { if (parentListeners[event.type]) parentListeners[event.type](event); if (childListeners[event.type]) childListeners[event.type](event); };
  cep.dispatchEvent = dispatch;
  cep.requestOpenExtension = (id, params) => {
    calls.push(['open', id, params]);
    const childApi = { ...cep, addEventListener(name, fn) { childListeners[name] = fn; }, removeEventListener(name) { delete childListeners[name]; }, closeExtension() { confirmation.hidden = true; delete childListeners['com.anshelf.receiver.import-settings.request']; } };
    const child = { ...window, innerWidth:380, innerHeight:440, __adobe_cep__:childApi };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../plugin/panel.js'), 'utf8'), { window:child, document:{ getElementById:id => id==='settings-window'?{}:id==='add-confirm'?confirmation:id==='confirm-save'?confirmSave:id==='confirm-cancel'?confirmCancel:controls[id]||null,addEventListener() {} }, JSON, Date:PanelDate, decodeURI });
  };
  const PanelDate = class extends Date { constructor(...args) { super(...(args.length ? args : [Date.now() + timeOffset])); } };
  const context = vm.createContext({ window, document: { getElementById: id => id === 'insert' ? button : id === 'add-current' ? addButton : null, addEventListener() {} }, Date: PanelDate, JSON, decodeURI, setInterval: callback => { tick = callback; return 1; }, clearInterval() {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../plugin/panel.js'), 'utf8'), context);
  return { button, addButton, confirmation, confirmSave, confirmCancel, controls, calls, completed, cleaned, inspectionCallbacks, resumeInspection() { deferInspection = false; }, choose(name, value) { const option = { getAttribute: () => value }; controls[name + '-options'].click({ target: { closest: () => option } }); }, send(id) { pending = request(id); tick(); }, tick() { tick(); }, advance(ms) { timeOffset += ms; tick(); }, saved(result) { addResponse(JSON.stringify(result)); }, imported(result) { importResult = result; tick(); }, failHeartbeat(value) { heartbeatError = value; tick(); }, captureResponse() { return response; }, respond(result) { response(JSON.stringify(result)); } };
}

test('an unanswered document inspection becomes a readable failure and permits retry, even while a background context probe is stuck', () => {
  const view = panel({ themed: true, deferInspection: true, deferContext: true });
  view.addButton.click();
  assert.equal(view.addButton.disabled, true);
  view.advance(11000);
  assert.equal(view.addButton.disabled, false);
  assert.equal(view.addButton.textContent, '加入失败');
  assert.match(view.addButton.title, /AN.*响应|重新打开面板/);
  assert.equal(view.calls.filter(call => call[0] === 'saveCurrent' || call[0] === 'import').length, 0);
  view.resumeInspection();
  view.addButton.click();
  assert.equal(view.confirmation.hidden, false);
  view.inspectionCallbacks[0](JSON.stringify({ version: 1, ok: true, documentId: 99, name: '迟到的文档', file: 'C:\\works\\old.fla' }));
  view.confirmSave.click();
  const save = view.calls.find(call => call[0] === 'saveCurrent');
  assert.match(save[1], /AnShelfCurrentDocumentForLibrary\",\"42\"/);
});

test('the stable CEP receiver is the only dockable panel and hosts both actions above audio search', () => {
  const manifest = fs.readFileSync(path.join(__dirname, '../plugin/CSXS/manifest.xml'), 'utf8');
  const receiver = manifest.match(/<Extension Id="com\.anshelf\.receiver\.panel">([\s\S]*?)<\/Extension>/)[1];
  assert.equal((manifest.match(/<Type>Panel<\/Type>/g) || []).length, 1);
  assert.doesNotMatch(manifest, /com\.anshelf\.receiver\.audio-search/);
  assert.match(receiver, /<Type>Panel<\/Type><Menu>安安素材管理器<\/Menu>/);
  const entry = receiver.match(/<MainPath>\.\/([^<]+)<\/MainPath>/)[1];
  const html = fs.readFileSync(path.join(__dirname, '../plugin', entry), 'utf8');
  const top = html.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)[1];
  assert.match(top, /id="add-current"/);
  assert.match(top, /id="insert"/);
  assert.match(html, /<\/header>[\s\S]*id="audio-query"/);
  assert.match(html, /<script src="panel\.js"><\/script>[\s\S]*<script src="audio-search\.js">/);
  assert.doesNotMatch(html, /id="(?:audio-mode|audio-compact-summary|add-confirm)"|收小/);
  assert.match(manifest, /<MainPath>\.\/import-settings\.html<\/MainPath>/);
  assert.match(manifest, /<Type>Modeless<\/Type>/);
  const settingsHtml = fs.readFileSync(path.join(__dirname, '../plugin/import-settings.html'), 'utf8');
  assert.match(settingsHtml, /id="add-confirm"[^>]*hidden/);
  assert.match(settingsHtml, /id="category-options"[^>]*role="listbox"/);
  assert.match(settingsHtml, /id="resolution-options"[^>]*role="listbox"/);
  assert.match(receiver, /<Icon Type="Normal">\.\/icon\.png<\/Icon>/);
  assert.match(receiver, /<Icon Type="DarkNormal">\.\/icon\.png<\/Icon>/);
  const png = fs.readFileSync(path.join(__dirname, '../plugin/icon.png'));
  assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal(png.readUInt32BE(16), 64);
  assert.equal(png.readUInt32BE(20), 64);
});

test('themed confirmation cancels before saving or queuing and confirms only the displayed document id', () => {
  const view = panel({ themed: true });
  view.addButton.click();
  assert.equal(view.confirmation.hidden, false);
  assert.equal(view.calls.filter(call => call[0] === 'saveCurrent').length, 0);
  view.confirmCancel.click();
  assert.equal(view.confirmation.hidden, true);
  assert.equal(view.addButton.textContent, '已取消');
  assert.equal(view.calls.filter(call => call[0] === 'saveCurrent' || call[0] === 'import').length, 0);
  view.addButton.click();
  view.confirmSave.click();
  assert.equal(view.confirmation.hidden, true);
  const save = view.calls.find(call => call[0] === 'saveCurrent');
  assert.match(save[1], /AnShelfCurrentDocumentForLibrary","42"/);
  view.saved({ version: 1, ok: true, file: 'C:\\works\\当前作品.fla' });
  assert.equal(view.calls.filter(call => call[0] === 'import').length, 1);
});

test('floating narrow panel opens settings independently and never resizes on cancel', () => {
  const view = panel({ canResize: true });
  view.addButton.click();
  assert.equal(view.confirmation.hidden, false);
  view.confirmCancel.click();
  assert.deepEqual(view.calls.filter(call => call[0] === 'resize'), []);
  assert.deepEqual(view.calls.filter(call => call[0] === 'open'), [['open', 'com.anshelf.receiver.import-settings', '']]);
  assert.equal(view.calls.filter(call => call[0] === 'saveCurrent').length, 0);
});

test('AN import settings inherit a known effect, filter searchable hierarchical categories by type and transmit the selected options only after saving', () => {
  const settings = { categories: [
    { id: 'effects', name: '特效', parentId: null, scope: 'effect' },
    { id: 'rotate', name: '旋转特效', parentId: 'effects', scope: 'all' },
    { id: 'people', name: '人物', parentId: null, scope: 'ordinary' },
    { id: 'audio', name: '音频', parentId: null, scope: 'audio' },
    { id: 'shared', name: '<公共>', parentId: null, scope: 'all' }
  ], defaults: { mode: 'effect', categoryId: 'rotate', previewResolution: 2048, preferExistingPreview: true } };
  const view = panel({ themed: true, settings }), controls = view.controls;
  view.addButton.click();
  assert.equal(controls['current-file'].textContent, '当前作品.fla');
  assert.equal(controls['import-effect'].attrs['aria-pressed'], 'true');
  assert.equal(controls['preview-resolution'].value, '2048');
  assert.equal(controls['import-category'].value, 'rotate');
  assert.match(controls['category-options'].innerHTML, /特效 \/ 旋转特效/);
  assert.match(controls['category-options'].innerHTML, /&lt;公共&gt;/);
  assert.doesNotMatch(controls['category-options'].innerHTML, /音频|人物/);
  controls['category-search'].value = '旋转'; controls['category-search'].input();
  assert.doesNotMatch(controls['category-options'].innerHTML, /公共/);
  controls['import-ordinary'].click();
  assert.equal(controls['import-category'].value, '');
  assert.doesNotMatch(controls['category-options'].innerHTML, /旋转特效/);
  controls['category-search'].value = ''; controls['category-search'].input();
  assert.match(controls['category-options'].innerHTML, /人物/);
  controls['import-effect'].click();
  view.choose('category', 'rotate');
  controls['preview-resolution'].value = '512'; controls['prefer-existing-preview'].checked = false;
  assert.equal(view.calls.filter(call => call[0] === 'saveCurrent' || call[0] === 'import').length, 0);
  view.confirmSave.click();
  assert.equal(view.calls.filter(call => call[0] === 'saveCurrent').length, 1);
  assert.equal(view.calls.filter(call => call[0] === 'import').length, 0);
  view.saved({ version: 1, ok: true, file: 'C:\\works\\当前作品.fla' });
  assert.deepEqual(JSON.parse(JSON.stringify(view.calls.find(call => call[0] === 'import')[2])), { mode: 'effect', categoryId: 'rotate', previewResolution: 512, preferExistingPreview: false });
});

test('bad category loading and invalid form values cannot save or enqueue the current document', () => {
  const failed = panel({ themed: true, settingsFailure: '无法读取素材库分类' });
  failed.addButton.click();
  assert.equal(failed.confirmation.hidden, true);
  assert.equal(failed.addButton.textContent, '加入失败');
  assert.match(failed.addButton.title, /无法读取素材库分类/);
  assert.equal(failed.calls.filter(call => call[0] === 'saveCurrent' || call[0] === 'import').length, 0);
  const invalid = panel({ themed: true }); invalid.addButton.click();
  invalid.controls['preview-resolution'].value = '4096'; invalid.confirmSave.click();
  assert.equal(invalid.confirmation.hidden, false);
  assert.equal(invalid.controls['settings-error'].hidden, false);
  assert.equal(invalid.calls.filter(call => call[0] === 'saveCurrent' || call[0] === 'import').length, 0);
  invalid.confirmCancel.click();
  assert.equal(invalid.calls.filter(call => call[0] === 'saveCurrent' || call[0] === 'import').length, 0);
});

test('docked panels always use separate settings, including hosts that reject panel resizing', () => {
  for (const canResize of ['ignored', 'throws']) {
    const view = panel({ canResize }); view.addButton.click();
    assert.equal(view.confirmation.hidden, false);
    assert.equal(view.calls.filter(call => call[0] === 'resize' || call[0] === 'saveCurrent').length, 0);
    view.confirmCancel.click();
    assert.equal(view.addButton.textContent, '已取消');
    assert.equal(view.calls.filter(call => call[0] === 'import').length, 0);
  }
});

test('add-current saves once, queues only a saved FLA, and shows the bounded import receipt', () => {
  const view = panel();
  view.addButton.click(); view.addButton.click(); view.confirmSave.click();
  assert.equal(view.calls.filter(call => call[0] === 'saveCurrent').length, 1);
  assert.equal(view.addButton.disabled, true);
  view.saved({ version: 1, ok: true, file: 'C:\\works\\当前作品.fla' });
  assert.equal(view.calls.filter(call => call[0] === 'import').length, 1);
  view.imported({ version: 1, requestId: 'add-current', ok: true, name: '当前作品', assetId: 'new' });
  assert.equal(view.addButton.textContent, '已加入 ✓');
  assert.equal(view.addButton.disabled, false);
  assert.match(view.addButton.title, /当前作品/);
  assert.deepEqual(view.cleaned, ['add-current']);
});

test('add-current cancellation and errors never submit an unsaved document', () => {
  const view = panel();
  view.addButton.click(); view.confirmSave.click();
  view.saved({ version: 1, ok: false, cancelled: true });
  assert.equal(view.addButton.textContent, '已取消');
  assert.match(view.addButton.title, /已取消加入/);
  assert.doesNotMatch(view.addButton.title, /取消保存/);
  assert.equal(view.addButton.disabled, false);
  view.addButton.click(); view.confirmSave.click();
  view.saved({ version: 1, ok: false, error: '请先打开 AN 文档' });
  assert.match(view.addButton.title, /请先打开/);
  assert.equal(view.calls.filter(call => call[0] === 'import').length, 0);
});

test('waiting for the manager times out and clears only this request, while native Save can wait for the user', () => {
  const view = panel();
  view.addButton.click(); view.confirmSave.click();
  view.advance(120000);
  assert.equal(view.addButton.disabled, true, 'the native Save dialog may stay open without timing out');
  view.saved({ version: 1, ok: true, file: 'C:\\works\\当前作品.fla' });
  view.advance(61000);
  assert.equal(view.addButton.disabled, false);
  assert.equal(view.addButton.textContent, '加入失败');
  assert.match(view.addButton.title, /打开最新版管理器/);
  assert.deepEqual(view.cleaned, ['add-current']);
});

test('one CEP button carries waiting, request, busy, completion and next request states', () => {
  const view = panel();
  assert.equal(view.button.disabled, true);
  assert.equal(view.button.textContent, '等待素材');
  view.send('first');
  assert.equal(view.button.disabled, false);
  assert.equal(view.button.textContent, '粘贴到舞台');
  assert.match(view.button.title, /一个名字很长的武器素材/);
  view.button.click();
  assert.equal(view.button.disabled, true);
  assert.equal(view.button.textContent, '正在粘贴…');
  assert.match(view.calls.find(call => call[0] === 'evalScript')[1], /AnShelfInsertWhole/);
  view.button.click();
  assert.equal(view.calls.filter(call => call[0] === 'prepare').length, 1);
  view.respond({ version: 1, ok: true, warning: '保留提示' });
  assert.equal(view.button.disabled, true);
  assert.equal(view.button.textContent, '已粘贴 ✓');
  assert.match(view.button.title, /保留提示/);
  assert.equal(view.completed.length, 1);
  assert.equal(view.cleaned.length, 0);
  view.tick();
  assert.equal(view.button.textContent, '已粘贴 ✓');
  view.send('second');
  assert.equal(view.button.textContent, '粘贴到舞台');
  assert.equal(view.button.disabled, false);
  assert.equal(view.button.attrs['data-state'], 'ready');
});

test('CEP failures remain readable in tooltip and connection failures disable the button', () => {
  const view = panel();
  view.send('failed'); view.button.click();
  view.respond({ version: 1, ok: false, error: '当前图层锁定，请先解锁' });
  assert.equal(view.button.textContent, '粘贴失败');
  assert.match(view.button.title, /当前图层锁定，请先解锁/);
  assert.match(view.button.attrs['aria-label'], /当前图层锁定/);
  view.send('next');
  view.failHeartbeat(true);
  assert.equal(view.button.disabled, true);
  assert.equal(view.button.textContent, '连接失败');
  view.failHeartbeat(false);
  assert.equal(view.button.disabled, false);
  assert.equal(view.button.textContent, '粘贴到舞台');
  const unavailable = panel({ connected: false });
  assert.equal(unavailable.button.disabled, true);
  assert.equal(unavailable.button.textContent, '连接失败');
  assert.match(unavailable.button.title, /CEP 环境不可用/);
});

test('late callbacks cannot complete a newer request and busy state recovers after a connection outage', () => {
  const view = panel();
  view.send('first'); view.button.click();
  const firstResponse = view.captureResponse();
  view.respond({ version: 1, ok: true });
  view.send('second'); view.button.click();
  firstResponse(JSON.stringify({ version: 1, ok: true }));
  assert.equal(view.completed.length, 1);
  assert.equal(view.button.textContent, '正在粘贴…');
  view.failHeartbeat(true);
  assert.equal(view.button.textContent, '连接失败');
  view.failHeartbeat(false);
  assert.equal(view.button.textContent, '正在粘贴…');
  view.respond(null);
  assert.equal(view.completed.length, 2);
  assert.equal(view.button.textContent, '粘贴失败');
  assert.match(view.button.title, /AN 返回了无效结果/);
});
