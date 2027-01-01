const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Queue } = require('../plugin/queue.cjs');
const jsfl = fs.readFileSync(path.join(__dirname, '../plugin/insert-whole.jsfl'), 'utf8');

test('CEP audio listing is local and insertion revalidates the selected managed WAV or MP3', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anshelf-cep-audio-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'assets'));
  const queue = new Queue(root);
  const index = path.join(root, 'library.json');
  const managed = 'assets/' + 'a'.repeat(64) + '.wav';
  fs.writeFileSync(path.join(root, managed), 'sound');
  const assets = [
    { id: 'voice', kind: 'audio', name: '对白', originalName: '对白 01.wav', tags: ['角色'], managedPath: managed, categoryId: 'dialogue', categoryIds: ['dialogue', 'shared'] },
    { id: 'music', kind: 'audio', name: '配乐', managedPath: 'assets/music.ogg' },
    { id: 'picture', kind: 'image', name: '对白', managedPath: 'assets/image.png' },
    { id: 'outside', kind: 'audio', managedPath: '../outside.wav' },
  ];
  const categories = [
    { id: 'audio', name: '音频', scope: 'audio' },
    { id: 'dialogue', name: '对白', parentId: 'audio' },
    { id: 'shared', name: '通用', scope: 'all' },
    { id: 'effect', name: '特效', scope: 'effect' },
    { id: 'effect-child', name: '粒子', parentId: 'effect' },
  ];
  fs.writeFileSync(index, JSON.stringify({ assets, categories }));
  const { assets: visible, categories: shared } = queue.audioCatalog();
  assert.deepEqual(shared.map(category => [category.id, category.parentId]), [['audio', null], ['dialogue', 'audio'], ['shared', null]]);
  assert.deepEqual(visible.map(x => x.id), ['voice', 'music']);
  assert.deepEqual(visible[0], { id: 'voice', name: '对白', originalName: '对白 01.wav', tags: ['角色'], extension: '.wav', insertable: true, categoryIds: ['dialogue', 'shared'] });
  assert.equal(visible[1].insertable, false);
  assert.match((await queue.audioInsertRequest('voice')).sourceURI, /\/assets\/a{64}\.wav$/);
  const ogg = path.join(root, 'assets', 'music.ogg');
  fs.writeFileSync(ogg, 'encoded sound');
  assert.equal(require('node:url').fileURLToPath(await queue.audioMediaUrl('music')), ogg);
  fs.unlinkSync(ogg);
  await assert.rejects(queue.audioMediaUrl('music'), /缺失/);
  assert.deepEqual([...await queue.audioMetadataUrls(['voice', 'music', 'outside', 'picture', 'voice'])], [['voice', await queue.audioMediaUrl('voice')]]);
  await assert.rejects(queue.audioMetadataUrls(Array(41).fill('voice')), /数量/);
  await assert.rejects(queue.audioMediaUrl('outside'), /音频/);
  await assert.rejects(queue.audioInsertRequest('music'), /WAV|MP3/);
  fs.writeFileSync(index, JSON.stringify({ assets, categories: categories.map(c => c.id === 'dialogue' ? { ...c, name: '新对白分类' } : c) }));
  assert.equal(queue.audioCatalog().categories[1].name, '新对白分类');
  await assert.rejects(queue.audioInsertRequest('../outside.wav'), /音频/);
  fs.writeFileSync(index, JSON.stringify({ assets: assets.slice(1) }));
  await assert.rejects(queue.audioInsertRequest('voice'), /音频/);
  await assert.rejects(queue.audioMediaUrl('voice'), /音频/);
});

function animate(frameIndex, { missing = false, rejectSync = false, locked = false, layerType = 'normal', tweenType = 'none', linkedURI } = {}) {
  const root = 'file:///C|/Test/AnShelf';
  const sourceURI = linkedURI || root + '/assets/' + 'a'.repeat(64) + '.wav';
  const original = { name: '画面', layerType, locked, frames: Array.from({ length: 8 }, () => ({ startFrame: 0, elements: ['drawing'], tweenType, soundName: '', soundLibraryItem: null })) };
  original.frames[7].startFrame = 7;
  const layers = [{ name: '别的图层', frames: [] }, original], folders = new Set();
  const library = {
    items: [], itemExists: name => folders.has(name), newFolder: name => folders.add(name),
    moveToFolder(folder, name) { this.items.find(item => item.name === name).name = folder + '/' + name; return true; },
    deleteItem(name) { this.items = this.items.filter(item => item.name !== name); },
  };
  let keyframes = 0;
  const timeline = {
    currentLayer: 1, currentFrame: frameIndex, layers,
    addNewLayer(name) { layers.unshift({ name, frames: Array.from({ length: 8 }, () => ({ startFrame: 0 })) }); this.currentLayer = 0; return 0; },
    insertBlankKeyframe(index) { layers[this.currentLayer].frames[index] = { startFrame: index, elements: [] }; },
    deleteLayer(index) { layers.splice(index, 1); },
    insertKeyframe(index) {
      keyframes++;
      const frames = layers[this.currentLayer].frames;
      const cell = { ...frames[index], startFrame: index };
      frames[index] = cell;
      if (rejectSync) Object.defineProperty(cell, 'soundSync', { get() { return 'event'; }, set() {} });
    },
    clearKeyframes(start, end) {
      assert.equal(end, start + 1);
      const frames = layers[this.currentLayer].frames;
      frames[start] = { ...frames[start - 1] };
    },
  };
  let imported = 0;
  const staged = new Map();
  const doc = { id: 4, frameRate: 30, library, getTimeline: () => timeline, importFile(uri, intoLibrary, showDialog) {
    assert.equal(staged.get(uri) || uri, sourceURI); assert.equal(intoLibrary, true); assert.equal(showDialog, false);
    const name = uri.slice(uri.lastIndexOf('/') + 1);
    assert.ok(!library.items.some(item => item.name.toLowerCase() === name.toLowerCase()), 'native importer must not receive a known collision');
    imported++; library.items.push({ itemType: 'sound', name, source: staged.get(uri) || uri });
  }};
  const ctx = vm.createContext({ fl: { getDocumentDOM: () => missing ? null : doc }, FLfile: {
    exists: uri => staged.has(uri) || !/audio-check-.*\.(wav|mp3)$/.test(uri),
    copy(src, dst) { assert.equal(src, sourceURI); assert.ok(!staged.has(dst)); staged.set(dst, src); return true; },
    remove: uri => staged.delete(uri),
  } });
  vm.runInContext(jsfl, ctx);
  return { timeline, original, library, staged, sourceURI, insert: (uri = sourceURI, extra, trustedURI) => JSON.parse(ctx.AnShelfInsertAudio(JSON.stringify({ sourceURI: uri, name: '对白', ...extra }), root, trustedURI)), imports: () => imported, keyframes: () => keyframes };
}

test('JSFL only imports linked audio with separate URI trust and reuses the verified content', () => {
  const linkedURI = 'file:///D|/recordings/%E5%AF%B9%E7%99%BD%20%23.wav';
  const audio = { id: 'voice', hash: 'b'.repeat(64), linked: true, targetDocumentId: 4 };
  const view = animate(0, { linkedURI });
  assert.equal(view.insert(linkedURI, { ...audio, trustedSourceURI: linkedURI }).ok, false);
  assert.equal(view.insert(linkedURI, audio, linkedURI + '.wav').ok, false);
  assert.match(view.insert(linkedURI, { ...audio, targetDocumentId: 17 }, linkedURI).error, /文档.*切换/);
  assert.equal(view.imports(), 0);
  const inserted = view.insert(linkedURI, audio, linkedURI);
  assert.equal(inserted.ok, true, inserted.error);
  assert.equal(view.original.frames[0].soundSync, 'stream');
  assert.equal(view.original.frames[0].soundLibraryItem.source, linkedURI);
  view.timeline.currentFrame = 7;
  assert.equal(view.insert(linkedURI, audio, linkedURI).ok, true);
  assert.equal(view.imports(), 1);
  assert.equal(view.staged.size, 0);
});

test('audio stays on the selected layer at the playhead and preserves the drawing', () => {
  for (const index of [0, 5, 7]) {
    const view = animate(index);
    const originalLayers = [...view.timeline.layers];
    const result = view.insert();
    assert.equal(result.ok, true, result.error);
    assert.equal(result.frame, index + 1);
    assert.deepEqual(view.timeline.layers.map(layer => layer.name), originalLayers.map(layer => layer.name));
    assert.equal(view.timeline.layers[view.timeline.currentLayer], view.original);
    assert.equal(view.timeline.currentFrame, index);
    assert.equal(view.original.frames[index].startFrame, index);
    assert.deepEqual(view.original.frames[index].elements, ['drawing']);
    assert.equal(view.original.frames[index].soundLibraryItem.itemType, 'sound');
    assert.equal(view.original.frames[index].soundSync, 'stream');
    assert.equal(view.keyframes(), index === 5 ? 1 : 0);
  }
});

test('a same-named AN library item is left intact and only the selected sound is inserted', () => {
  for (const itemType of ['sound', 'movie clip']) {
    const view = animate(0);
    const originalName = 'A'.repeat(64) + '.WAV';
    const unrelated = { name: originalName, itemType, source: 'original-in-project' };
    view.library.items.push(unrelated);
    view.timeline.layers[0].frames[0] = { soundLibraryItem: unrelated };
    const request = { audioCheck: 'audio-check-AbCd12' };
    const inserted = view.insert(undefined, request);
    assert.equal(inserted.ok, true, inserted.error);
    const item = view.original.frames[0].soundLibraryItem;
    assert.notEqual(item, unrelated);
    assert.equal(item.source, view.sourceURI);
    assert.equal(view.original.frames[0].soundSync, 'stream');
    assert.equal(view.timeline.layers.length, 2);
    assert.equal(view.timeline.layers[0].frames[0].soundLibraryItem, unrelated);
    assert.deepEqual(unrelated, { name: originalName, itemType, source: 'original-in-project' });
    assert.equal(view.staged.size, 0);
    view.timeline.currentFrame = 7;
    assert.equal(view.insert(undefined, request).ok, true);
    assert.equal(view.original.frames[7].soundLibraryItem, item);
    assert.equal(view.imports(), 1);
  }
});

test('a rejected data-stream assignment rolls back the new sound after a name collision', () => {
  const view = animate(5, { rejectSync: true });
  const original = { name: 'a'.repeat(64) + '.wav', itemType: 'sound' };
  view.library.items.push(original);
  const result = view.insert(undefined, { audioCheck: 'audio-check-AbCd12' });
  assert.match(result.error, /未能将声音设为数据流/);
  assert.deepEqual(view.library.items, [original]);
  assert.equal(view.staged.size, 0);
  assert.equal(view.original.frames[5].startFrame, 0);
});

test('occupied keyframes and spans cannot be replaced; a different empty keyframe reuses the sound', () => {
  const view = animate(0);
  assert.equal(view.insert().ok, true);
  const item = view.original.frames[0].soundLibraryItem;
  assert.match(view.insert().error, /已有音频/);
  view.timeline.currentFrame = 4;
  assert.match(view.insert().error, /已有音频/);
  assert.equal(view.original.frames[4].startFrame, 0);
  assert.equal(view.keyframes(), 0);
  view.timeline.currentFrame = 7;
  assert.equal(view.insert().ok, true);
  assert.equal(view.original.frames[0].soundLibraryItem, item);
  assert.equal(view.original.frames[7].soundLibraryItem, item);
  assert.equal(view.imports(), 1);
});

test('a finished stream can share its held span without cutting the previous sound', () => {
  const view = animate(5);
  const prior = { name: 'prior.wav', itemType: 'sound', exportToFile: () => true };
  const start = view.original.frames[0];
  Object.assign(start, { soundLibraryItem: prior, soundName: prior.name, soundSync: 'stream', soundLoop: 1, soundLoopMode: 'repeat' });
  const dir = 'audio-check-AbCd12';
  const probe = view.insert(undefined, { audioCheck: dir });
  assert.equal(probe.probeFormat, 'wav');
  assert.equal(view.imports(), 0);
  assert.match(view.insert(undefined, { previousAudio: { position: probe.probePosition, seconds: 0.2 } }).error, /已有音频/);
  view.timeline.currentFrame = 6;
  assert.match(view.insert(undefined, { previousAudio: { position: probe.probePosition, seconds: 0.1 } }).error, /位置已变化/);
  view.timeline.currentFrame = 5;
  assert.equal(view.insert(undefined, { previousAudio: { position: probe.probePosition, seconds: 0.1 } }).ok, true);
  assert.equal(start.soundLibraryItem, prior);
  assert.equal(view.original.frames[5].soundSync, 'stream');
  assert.equal(view.original.frames[5].startFrame, 5);
  assert.equal(view.original.frames[7].startFrame, 7);
});

test('blank keyframes and other layers do not conflict with audio insertion', () => {
  const view = animate(7);
  const prior = { name: 'prior.wav', itemType: 'sound' };
  Object.assign(view.original.frames[0], { soundLibraryItem: prior, soundName: prior.name });
  view.timeline.layers[0].frames[7] = { soundLibraryItem: prior, soundName: prior.name };
  view.original.frames[7].soundLibraryItem = { itemType: '', name: '' };
  assert.equal(view.insert().ok, true);
  assert.equal(view.original.frames[0].soundLibraryItem, prior);
  assert.equal(view.timeline.layers[0].frames[7].soundLibraryItem, prior);
});

test('invalid destinations are rejected before importing anything or modifying the timeline', () => {
  for (const [view, error] of [
    [animate(5, { locked: true }), /锁定/], [animate(5, { layerType: 'folder' }), /图层/],
    [animate(5, { tweenType: 'shape' }), /补间/], [animate(8), /有效/], [animate(5, { missing: true }), /打开文档/],
  ]) {
    assert.match(view.insert().error, error);
    assert.equal(view.imports(), 0);
    assert.equal(view.timeline.layers.length, 2);
    assert.equal(view.keyframes(), 0);
  }
  const outside = animate(3);
  assert.equal(outside.insert('file:///C|/Other/audio.wav').ok, false);
  assert.equal(outside.imports(), 0);
});

test('failed binding removes only its own new keyframe and library item', () => {
  const broken = animate(6, { rejectSync: true });
  assert.match(broken.insert().error, /未能将声音设为数据流/);
  assert.equal(broken.timeline.layers.length, 2);
  assert.equal(broken.original.frames[6].startFrame, 0);
  assert.equal(broken.original.frames[7].startFrame, 7);
  assert.deepEqual(broken.original.frames[6].elements, ['drawing']);
  assert.equal(broken.library.items.length, 0);
});

test('failed sync on a pre-existing keyframe leaves both the drawing and a reused library item in place', () => {
  const view = animate(0);
  assert.equal(view.insert().ok, true);
  const previousSound = view.original.frames[0].soundLibraryItem;
  const cell = view.original.frames[7];
  Object.defineProperty(cell, 'soundSync', { set() { throw new Error('同步设置失败'); } });
  Object.defineProperty(cell, 'soundName', { set(name) { if (name === '') this.soundLibraryItem = null; } });
  view.timeline.currentFrame = 7;
  assert.match(view.insert().error, /同步设置失败/);
  assert.equal(view.original.frames[7], cell);
  assert.deepEqual(cell.elements, ['drawing']);
  assert.equal(cell.soundLibraryItem, null);
  assert.equal(view.original.frames[0].soundLibraryItem, previousSound);
  assert.deepEqual(view.library.items, [previousSound]);
});

// The manager writes the metadata through the production Library API. CEP reads it from the same directory.
test('Animate sees manager imports, categories and later renames without a second index', async t => {
  const { Library } = require('../core/library.cjs');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'anshelf-shared-audio-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'AnShelf');
  const library = await Library.open(root);
  const queue = new Queue(root);
  const source = path.join(base, '对白 1.wav');
  const samples = Buffer.alloc(46);
  samples.write('RIFF', 0); samples.writeUInt32LE(38, 4); samples.write('WAVEfmt ', 8);
  samples.writeUInt32LE(16, 16); samples.writeUInt16LE(1, 20); samples.writeUInt16LE(1, 22);
  samples.writeUInt32LE(8000, 24); samples.writeUInt32LE(16000, 28); samples.writeUInt16LE(2, 32);
  samples.writeUInt16LE(16, 34); samples.write('data', 36); samples.writeUInt32LE(2, 40);
  fs.writeFileSync(source, samples);
  const sound = queue.audioCatalog().categories.find(category => category.systemKey === 'audio');
  assert.ok(sound);
  const dialogue = await library.createCategory('对白', sound.id);
  const lead = await library.createCategory('主角', dialogue.id);
  const imported = (await library.importPaths([source], { mode: 'audio', categoryId: lead.id })).assets[0];
  assert.ok(imported);
  const catalog = queue.audioCatalog();
  assert.deepEqual(catalog.assets.map(audio => [audio.id, audio.categoryIds]), [[imported.id, [lead.id]]]);
  assert.equal(catalog.categories.find(category => category.id === lead.id).parentId, dialogue.id);
  assert.equal(require('node:url').fileURLToPath(await queue.audioMediaUrl(imported.id)), source);
  await library.renameCategory(dialogue.id, '录制对白');
  assert.equal(queue.audioCatalog().categories.find(category => category.id === dialogue.id).name, '录制对白');
  assert.deepEqual(fs.readFileSync(source), samples);
});
