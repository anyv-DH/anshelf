/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { fileURLToPath } = require('node:url');
const { Queue, localURI } = require('../plugin/queue.cjs');

function profile(t) {
  // Each test process uses an isolated TEMP and a unique profile below it.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'anshelf-linked-cep-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const appDataRoot = path.join(directory, 'AppData', 'AnShelf');
  const libraryRoot = path.join(directory, '素材库');
  fs.mkdirSync(appDataRoot, { recursive: true });
  fs.mkdirSync(libraryRoot);
  const pointer = path.join(appDataRoot, 'library-location.json');
  const marker = path.join(libraryRoot, '.anshelf-library.json');
  const token = randomUUID();
  function relocate(root = libraryRoot) {
    fs.writeFileSync(pointer, JSON.stringify({ version: 1, root, token }));
    fs.writeFileSync(marker, JSON.stringify({ version: 1, token }));
  }
  return { directory, appDataRoot, libraryRoot, pointer, marker, relocate };
}

test('CEP startup uses the verified relocated root for its heartbeat and document import', t => {
  const { directory, appDataRoot, libraryRoot, relocate } = profile(t);
  const file = path.join(directory, '当前作品.fla');
  fs.writeFileSync(file, 'current document');
  relocate(libraryRoot.replace(/\\/g, '/'));
  const receiver = new Queue(appDataRoot, { resolveLocation: true });
  receiver.heartbeat(false, 42);
  const request = receiver.requestDocumentImport(file.replace(/\\/g, '/'));
  const status = JSON.parse(fs.readFileSync(path.join(libraryRoot, 'bridge/status.json'), 'utf8'));
  assert.equal(status.pluginVersion, '0.4.0');
  assert.equal(status.capabilities.linkedSource, 1);
  assert.equal(status.documentId, 42);
  assert.equal(fs.existsSync(path.join(appDataRoot, 'bridge')), false);
  const inbox = path.join(libraryRoot, 'bridge/document-import/inbox', request.requestId + '.json');
  assert.equal(JSON.parse(fs.readFileSync(inbox, 'utf8')).file, file);
});

test('CEP startup fails closed for an invalid relocation and linked path components', t => {
  const { directory, appDataRoot, libraryRoot, pointer, marker, relocate } = profile(t);
  const start = () => new Queue(appDataRoot, { resolveLocation: true });
  assert.equal(start().root, appDataRoot);
  fs.writeFileSync(pointer, '{broken');
  assert.throws(start, /素材库/);
  relocate();
  fs.writeFileSync(marker, JSON.stringify({ version: 1, token: randomUUID() }));
  assert.throws(start, /素材库/);
  relocate();
  fs.unlinkSync(marker);
  assert.throws(start, /素材库/);
  relocate('relative-library');
  assert.throws(start, /素材库/);
  const alias = path.join(directory, 'redirect');
  fs.symlinkSync(directory, alias, 'junction');
  relocate(path.join(alias, path.basename(libraryRoot)));
  assert.throws(start, /链接/);
  assert.equal(fs.existsSync(path.join(libraryRoot, 'bridge')), false);
  // A dangling pointer cannot be interpreted as an absent pointer.
  fs.unlinkSync(pointer);
  fs.symlinkSync(path.join(directory, 'missing-directory'), pointer, 'junction');
  assert.throws(start, /链接/);
});

function linkedAsset(directory, id, kind, name, contents) {
  const linkedPath = path.join(directory, name);
  fs.writeFileSync(linkedPath, contents);
  return { id, kind, extension: path.extname(linkedPath), linkedPath, sourcePaths: [linkedPath], managedPath: null, hash: createHash('sha256').update(contents).digest('hex'), name };
}

function index(root, assets, version = 2) {
  fs.writeFileSync(path.join(root, 'library.json'), JSON.stringify({ version, assets, categories: [] }));
}

function bridgeRequest(root, asset, delivery) {
  const createdAt = Date.now();
  return {
    version: 2, requestId: 'request-one', managedRoot: root, createdAt,
    asset: { id: asset.id, kind: asset.kind, name: asset.name, sourcePath: asset.linkedPath, hash: asset.hash, linked: true },
    ...(delivery && { delivery, expiresAt: createdAt + 5000, targetDocumentId: 42 }),
  };
}

test('CEP authorizes linked FLA and direct images by matching the v2 index and verifying bytes again for paste', t => {
  const { directory, libraryRoot } = profile(t);
  const queue = new Queue(libraryRoot);
  const fla = linkedAsset(directory, 'linked-fla', 'fla', '角色 % #.fla', 'edited FLA');
  const image = linkedAsset(directory, 'linked-image', 'image', '背景.png', 'direct PNG');
  index(libraryRoot, [fla, image]);
  for (const [asset, delivery] of [[fla, 'stage-drop'], [image, 'image-import']]) {
    const request = bridgeRequest(libraryRoot, asset, delivery);
    queue.atomic('pending.json', request);
    assert.deepEqual(queue.pending(), request);
    const prepared = queue.prepare(queue.pending());
    assert.equal(prepared.asset.linked, true);
    assert.equal(prepared.asset.sourceURI, localURI(asset.linkedPath));
    assert.equal(prepared.trustedSourceURI, localURI(asset.linkedPath));
    assert.equal(prepared.targetDocumentId, 42);
    assert.deepEqual(fs.readdirSync(path.join(libraryRoot, 'bridge')), ['pending.json']);
    assert.throws(() => queue.prepare({ ...request, asset: { ...request.asset, linked: undefined } }), /受管理/);
  }
  const request = bridgeRequest(libraryRoot, fla);
  fs.writeFileSync(fla.linkedPath, 'new edits after the request');
  assert.throws(() => queue.prepare(request), /哈希/);
  const edited = { ...fla, hash: createHash('sha256').update('new edits after the request').digest('hex') };
  index(libraryRoot, [edited, image]);
  assert.equal(queue.prepare(bridgeRequest(libraryRoot, edited)).trustedSourceURI, localURI(fla.linkedPath));
  assert.throws(() => queue.prepare(request), /索引|哈希/);
});

test('CEP rejects forged FLA/image associations and unsafe external paths', t => {
  const { directory, libraryRoot } = profile(t);
  const queue = new Queue(libraryRoot);
  const fla = linkedAsset(directory, 'linked-fla', 'fla', '角色.fla', 'shared bytes');
  const sameBytes = linkedAsset(directory, 'other-fla', 'fla', '其他.fla', 'shared bytes');
  const gif = linkedAsset(directory, 'linked-gif', 'image', '动画.gif', 'GIF source');
  index(libraryRoot, [fla, sameBytes, gif]);
  const request = bridgeRequest(libraryRoot, fla);
  for (const asset of [
    { ...request.asset, sourcePath: sameBytes.linkedPath },
    { ...request.asset, hash: 'a'.repeat(64) },
    { ...request.asset, id: 'missing-id' },
    { ...request.asset, kind: 'audio' },
    { ...request.asset, sourcePath: directory + '\\素材库\\..\\角色.fla' },
    { ...request.asset, sourcePath: fla.linkedPath + ':stream' },
  ]) assert.throws(() => queue.prepare({ ...request, asset }), /索引|路径|格式|类型/);
  assert.throws(() => queue.prepare(bridgeRequest(libraryRoot, gif, 'image-import')), /格式|类型/);
  for (const assets of [[fla, fla], [{ ...fla, extension: '.png' }], [{ ...fla, managedPath: 'assets/managed.fla' }], [{ ...fla, sourcePaths: [sameBytes.linkedPath] }]]) {
    index(libraryRoot, assets);
    assert.throws(() => queue.prepare(request), /索引|类型/);
  }
  index(libraryRoot, [fla], 1);
  assert.throws(() => queue.prepare(request), /索引/);
  const prefix = path.join(directory, 'linked-directory');
  fs.symlinkSync(directory, prefix, 'junction');
  const unsafe = { ...fla, linkedPath: path.join(prefix, path.basename(fla.linkedPath)), sourcePaths: [path.join(prefix, path.basename(fla.linkedPath))] };
  index(libraryRoot, [unsafe]);
  assert.throws(() => queue.prepare(bridgeRequest(libraryRoot, unsafe)), /链接/);
});

test('JSFL imports a verified external image only into the bound document and never saves', t => {
  const { directory, libraryRoot } = profile(t);
  const image = linkedAsset(directory, 'linked-image', 'image', '背景 #.png', 'PNG');
  index(libraryRoot, [image]);
  const { trustedSourceURI, ...prepared } = new Queue(libraryRoot).prepare(bridgeRequest(libraryRoot, image, 'image-import'));
  const items = [], imported = [];
  const timeline = { currentLayer: 0, currentFrame: 0, layers: [{ frames: [{ startFrame: 0 }] }] };
  const library = {
    items,
    itemExists: name => items.some(item => item.name === name),
    newFolder(name) { items.push({ name }); },
    moveToFolder(folder, name) { items.find(item => item.name === name).name = folder + '/' + name; },
  };
  const doc = {
    id: 17, width: 800, height: 600, library, timelines: [timeline], getTimeline: () => timeline,
    selectNone() { this.selection = []; },
    importFile(uri) { imported.push(uri); items.push({ itemType: 'bitmap', name: '背景 #.png' }); },
    addItem() { this.selection = [{ x: 0, y: 0, left: 0, top: 0, width: 80, height: 60 }]; },
  };
  const jsfl = vm.createContext({ fl: { getDocumentDOM: () => doc }, FLfile: { exists: () => true } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../plugin/insert-whole.jsfl'), 'utf8'), jsfl);
  const run = trusted => JSON.parse(jsfl.AnShelfImportImage(JSON.stringify(prepared), prepared.managedRoot, trusted));
  assert.equal(run(trustedSourceURI).ok, false);
  doc.id = 42;
  assert.equal(run(undefined).ok, false);
  assert.equal(run(trustedSourceURI + '.png').ok, false);
  assert.deepEqual(imported, []);
  const result = run(trustedSourceURI);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(imported, [localURI(image.linkedPath)]);
});

test('CEP uses registered linked audio for duration, playback and insertion and rejects changed bytes', async t => {
  const { directory, libraryRoot } = profile(t);
  const queue = new Queue(libraryRoot);
  const wav = linkedAsset(directory, 'wav', 'audio', '录音 #.WAV', 'PCM sound');
  const ogg = linkedAsset(directory, 'ogg', 'audio', '环境.ogg', 'OGG sound');
  const wavWithExtension = { ...wav, extension: '.wav' };
  index(libraryRoot, [wavWithExtension, ogg]);
  assert.deepEqual(queue.audioCatalog().assets.map(item => [item.id, item.extension, item.insertable]), [['wav', '.wav', true], ['ogg', '.ogg', false]]);
  const urls = await queue.audioMetadataUrls(['wav', 'ogg', 'unknown']);
  assert.equal(fileURLToPath(urls.get('wav')), wav.linkedPath);
  assert.equal(fileURLToPath(urls.get('ogg')), ogg.linkedPath);
  assert.equal(fileURLToPath(await queue.audioMediaUrl('wav')), wav.linkedPath);
  const request = await queue.audioInsertRequest('wav');
  assert.equal(request.sourceURI, localURI(wav.linkedPath));
  assert.equal(request.trustedSourceURI, request.sourceURI);
  assert.equal(request.linked, true);
  assert.equal(request.id, 'wav');
  assert.equal(request.hash, wav.hash);
  await assert.rejects(async () => queue.audioInsertRequest('ogg'), /WAV|MP3/);
  fs.writeFileSync(wav.linkedPath, 'tampered!');
  assert.deepEqual([...await queue.audioMetadataUrls(['wav', 'ogg'])].map(([id]) => id), ['ogg']);
  await assert.rejects(async () => queue.audioMediaUrl('wav'), /哈希/);
  await assert.rejects(async () => queue.audioInsertRequest('wav'), /哈希/);
  const controller = new AbortController();
  controller.abort();
  assert.equal((await queue.audioMetadataUrls(['ogg'], controller.signal)).size, 0);
  index(libraryRoot, [ogg, ogg]);
  assert.equal((await queue.audioMetadataUrls(['ogg'])).size, 0);
  await assert.rejects(async () => queue.audioMediaUrl('ogg'), /音频|索引/);
});

test('CEP submits current linked FLA edits under the canonical source path and keeps its import defaults', t => {
  const { directory, libraryRoot } = profile(t);
  const queue = new Queue(libraryRoot);
  const fla = linkedAsset(directory, 'known-fla', 'fla', '当前特效.fla', 'before edit');
  index(libraryRoot, [{ ...fla, assetType: 'effect', previewResolution: 1024 }]);
  fs.writeFileSync(fla.linkedPath, 'explicitly saved by the user');
  const documentPath = fla.linkedPath.replace(/\\/g, '/');
  const settings = queue.documentImportSettings(documentPath);
  assert.equal(settings.matchedAsset, true);
  assert.equal(settings.defaults.mode, 'effect');
  assert.equal(settings.defaults.previewResolution, 1024);
  assert.equal(queue.requestDocumentImport(documentPath).file, fla.linkedPath);
  assert.equal(fs.readFileSync(fla.linkedPath, 'utf8'), 'explicitly saved by the user');
});

test('the loaded CEP panel sends a verified URI only as a separate JSFL argument', t => {
  const { directory, appDataRoot, libraryRoot, relocate } = profile(t);
  const fla = linkedAsset(directory, 'linked-fla', 'fla', '外部素材.fla', 'latest saved bytes');
  index(libraryRoot, [fla]);
  relocate();
  new Queue(libraryRoot).atomic('pending.json', { ...bridgeRequest(libraryRoot, fla), managedRoot: libraryRoot });
  const button = { addEventListener(name, handler) { this[name] = handler; }, setAttribute() {} };
  const runs = [];
  const window = {
    __adobe_cep__: {
      getSystemPath: () => path.join(__dirname, '../plugin'),
      evalScript(code, callback) {
        if (!code.includes('AnShelfInsertWhole')) { callback('42'); return; }
        callback(vm.runInNewContext(code, { fl: { runScript(...args) {
          runs.push(args);
          return JSON.stringify({ version: 1, ok: true });
        } } }));
      },
    },
    cep_node: { require: name => name === 'process' ? { env: { APPDATA: path.dirname(appDataRoot) } } : require(name) },
    addEventListener() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../plugin/panel.js'), 'utf8'), {
    window, document: { getElementById: id => id === 'insert' ? button : null }, setInterval: () => 1,
  });
  button.click();
  assert.equal(runs.length, 1);
  const [script, method, json, root, trusted] = runs[0];
  assert.equal(script, localURI(path.join(__dirname, '../plugin/insert-whole.jsfl')));
  assert.equal(method, 'AnShelfInsertWhole');
  assert.equal(root, localURI(libraryRoot));
  assert.equal(trusted, localURI(fla.linkedPath));
  const request = JSON.parse(json);
  assert.equal(request.asset.sourceURI, trusted);
  assert.equal(Object.hasOwn(request, 'trustedSourceURI'), false);
});

test('the desktop bridge and CEP agree on linked FLA, direct image and managed conversion delivery', t => {
  const { directory, libraryRoot } = profile(t);
  const { Bridge } = require('../core/bridge.cjs');
  const moved = linkedAsset(directory, 'fla', 'fla', '重新定位.fla', 'FLA original');
  const picture = linkedAsset(directory, 'png', 'image', '原图.jpg', 'JPEG original');
  const conversion = { ...picture, linkedPath: null, managedPath: 'assets/converted.png', extension: '.png' };
  fs.mkdirSync(path.join(libraryRoot, 'assets'));
  fs.writeFileSync(path.join(libraryRoot, conversion.managedPath), 'converted PNG');
  conversion.hash = createHash('sha256').update('converted PNG').digest('hex');
  index(libraryRoot, [moved, picture]);
  const bridge = new Bridge(libraryRoot), queue = new Queue(libraryRoot);
  queue.heartbeat(false, 42);
  for (const asset of [moved, picture, conversion]) {
    const sent = bridge.send(asset);
    assert.deepEqual(queue.pending(), sent);
    const prepared = queue.prepare(sent);
    assert.equal(prepared.trustedSourceURI, asset.linkedPath ? localURI(asset.linkedPath) : undefined);
    assert.equal(prepared.asset.sourceURI, localURI(asset.linkedPath || path.join(libraryRoot, asset.managedPath)));
    queue.complete(sent, { ok: true });
  }
});

test('the loaded audio panel validates an external source and binds JSFL to the captured document', async t => {
  const { directory, appDataRoot, libraryRoot, relocate } = profile(t);
  const audio = linkedAsset(directory, 'linked-sound', 'audio', '外部录音.wav', 'recorded bytes');
  index(libraryRoot, [audio]);
  relocate();
  function element() {
    return {
      children: [], dataset: {}, value: '', hidden: true, paused: true,
      setAttribute() {}, focus() {}, querySelectorAll: () => [],
      addEventListener(name, handler) { this[name] = handler; },
      appendChild(child) { this.children.push(child); },
    };
  }
  const nodes = new Map();
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const { promise: invocation, resolve } = Promise.withResolvers();
  let released = false;
  const window = {
    anshelfReceiver: { beginAudioInsert: () => () => { released = true; } },
    __adobe_cep__: {
      getSystemPath: () => path.join(__dirname, '../plugin'),
      evalScript(code, callback) {
        if (code.includes('String(d.id)')) { callback('42'); return; }
        if (!code.includes('AnShelfInsertAudio')) { callback('24'); return; }
        callback(vm.runInNewContext(code, { fl: { runScript(...args) {
          resolve(args);
          return JSON.stringify({ version: 1, ok: true, frame: 7 });
        } } }));
      },
    },
    cep_node: { require: name => name === 'process' ? { env: { APPDATA: path.dirname(appDataRoot) } } : require(name) },
    addEventListener() {},
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../plugin/audio-search.js'), 'utf8'), {
    window,
    document: { hidden: true, getElementById: el, createElement: element, querySelector: element, addEventListener() {} },
    setInterval: () => 1, setTimeout: () => 1, clearTimeout() {}, AbortController,
  });
  const [[, actionGroup]] = el('audio-results').children.map(row => row.children);
  actionGroup.children[1].click();
  const [script, method, json, root, trusted] = await invocation;
  assert.equal(script, localURI(path.join(__dirname, '../plugin/insert-whole.jsfl')));
  assert.equal(method, 'AnShelfInsertAudio');
  assert.equal(root, localURI(libraryRoot));
  assert.equal(trusted, localURI(audio.linkedPath));
  const request = JSON.parse(json);
  assert.equal(request.sourceURI, trusted);
  assert.equal(request.targetDocumentId, 42);
  assert.equal(request.hash, audio.hash);
  assert.equal(Object.hasOwn(request, 'trustedSourceURI'), false);
  assert.equal(released, true);
});
