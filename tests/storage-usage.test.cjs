/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { Library } = require('../core/library.cjs');
const { storageUsage, clearPreviewCache } = require('../core/storage-usage.cjs');
const { PREVIEW_RETENTION_MS } = require('../core/preview-cache.cjs');

const old = new Date(Date.now() - PREVIEW_RETENTION_MS - 60000);
const generatedPreview = () => `previews/${randomUUID()}-${randomUUID()}.png`;

async function age(file) {
  await fs.utimes(file, old, old);
  return file;
}

function recycler(base) {
  const files = [];
  return { files, async recycle(file) {
    assert.ok(path.relative(base, file).startsWith('library' + path.sep));
    await fs.rename(file, path.join(base, `trash-${files.length}`));
    files.push(file);
  } };
}

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-usage-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const library = await Library.open(path.join(base, 'library'));
  const root = library.root;
  async function write(relative, data) {
    const file = path.join(root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, data);
    return file;
  }
  return { base, library, root, write };
}

function asset(id, managedPath, fields = {}) {
  return { id, managedPath, hash: 'a'.repeat(64), sourcePaths: [], tags: [], ...fields };
}

test('counts local bytes and reports only directly unreferenced asset files as other', async t => {
  const { library, write, base } = await fixture(t);
  await write('assets/live.fla', 'live');
  await write('assets/undo.fla', 'undo!');
  await write('assets/pending.fla', 'pending');
  await write('assets/loose/unknown.fla', 'unknown!');
  await write('assets/another.bin', 'any');
  await write('opened/documents/working.fla', 'edited');
  await write('previews/active.png', 'preview');
  await write('previews/unknown.bin', 'cache');
  await write('bridge/unrelated.txt', 'ignore');
  const source = path.join(base, 'outside.fla');
  await fs.writeFile(source, 'original');
  await library.change(state => {
    state.assets.push(asset('live', 'assets/live.fla', { previewPath: 'previews/active.png' }));
    state.assets.push(asset('linked', null, { linkedPath: source, sourcePaths: [source],
      kind: 'fla', extension: '.fla', pendingCleanup: path.join('assets', 'pending.fla') }));
    state.history.push([{ collection: 'assets', id: 'undo', before: asset('undo', 'assets/undo.fla'), after: null }]);
  }, false);
  assert.deepEqual(await storageUsage(library), {
    assets: 27, opened: 6, previews: 12, reclaimable: 0, otherCount: 2, otherBytes: 11,
  });
});

test('recycles only proven stale previews, protecting active paths, undo and custom previews', async t => {
  const { library, write, base } = await fixture(t);
  const active = generatedPreview(), poster = generatedPreview(), undo = generatedPreview();
  const historical = generatedPreview(), retired = generatedPreview(), orphan = generatedPreview();
  const deferred = generatedPreview(), fresh = generatedPreview();
  const expired = 'previews/legacy-rendered.png';
  const custom = `previews/custom-${randomUUID()}.gif`, unknown = 'previews/unknown.png';
  const source = generatedPreview();
  const sidecar = `previews/${'a'.repeat(64)}-sidecar-${randomUUID()}.png`;
  for (const relative of [active, poster, undo, historical, retired, deferred, orphan, custom, sidecar, unknown, expired, source]) {
    await age(await write(relative, 'png'));
  }
  await write(fresh, 'new render');
  await library.change(state => {
    state.assets.push(asset('a', 'assets/x.fla', {
      previewPath: active, previewPosterPath: poster, previewOrigin: 'sidecar',
      sourcePaths: [path.join(library.root, source)],
    }));
    state.history.push([{ collection: 'assets', id: 'b', before: asset('b', 'assets/y.fla', { previewPath: undo }), after: null }]);
    state.previewHistory = [
      { assetId: 'a', preview: { previewPath: historical }, expiresAt: Date.now() + 60000 },
      { assetId: 'a', preview: { previewPath: expired, previewOrigin: 'rendered' }, expiresAt: Date.now() - 1 },
    ];
    state.retiredPreviews = [active, undo, historical, retired, custom, expired, unknown, sidecar]
      .map(relative => ({ path: relative, deleteAfter: Date.now() - 1 }));
    state.retiredPreviews.push({ path: deferred, deleteAfter: Date.now() + 60000 });
  }, false);
  const { files, recycle } = recycler(base);
  assert.equal((await storageUsage(library)).reclaimable, 9);
  assert.deepEqual(await clearPreviewCache(library, { recycle }), { count: 3, bytes: 9, failed: [] });
  assert.deepEqual(new Set(files), new Set([retired, orphan, expired].map(file => path.join(library.root, file))));
  assert.equal((await storageUsage(library)).reclaimable, 0);
});

function convertedPath(bytes, sourceHash = 'b'.repeat(64)) {
  return `assets/${sourceHash}-an-${createHash('sha256').update(bytes).digest('hex')}.png`;
}

test('expired unreferenced AN conversions are reclaimable and still count as other', async t => {
  const { library, write, base } = await fixture(t);
  const png = label => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(label.padEnd(16))]);
  const staleBytes = png('stale'), freshBytes = png('fresh'), inUseBytes = png('in use');
  const pendingBytes = png('pending'), undoBytes = png('undo');
  const stale = await age(await write(convertedPath(staleBytes), staleBytes));
  const tampered = await age(await write(convertedPath(png('expected')), png('tampered')));
  await write(convertedPath(freshBytes), freshBytes);
  const inUse = convertedPath(inUseBytes), pending = convertedPath(pendingBytes), undo = convertedPath(undoBytes);
  await age(await write(inUse, inUseBytes));
  const pendingFile = await age(await write(pending, pendingBytes));
  await age(await write(undo, undoBytes));
  await write('bridge/pending.json', JSON.stringify({ version: 2, expiresAt: Date.now() + 60000,
    asset: { sourcePath: pendingFile } }));
  await library.change(state => {
    state.assets.push(asset('a', inUse));
    state.history.push([{ collection: 'assets', id: 'b', before: asset('b', undo), after: null }]);
  }, false);
  const { files, recycle } = recycler(base);
  assert.deepEqual(await storageUsage(library), {
    assets: 144, opened: 0, previews: 0, reclaimable: 24, otherCount: 4, otherBytes: 96,
  });
  assert.deepEqual(await clearPreviewCache(library, { recycle }), { count: 1, bytes: 24, failed: [] });
  assert.deepEqual(files, [stale]);
  assert.deepEqual(await fs.readFile(tampered), png('tampered'));
});

test('protects a pending render output and a conversion still referenced by AN', async t => {
  const { library, write, base } = await fixture(t);
  const pendingPreview = `previews/pending-render-${randomUUID()}.gif`;
  await age(await write(pendingPreview, 'gif'));
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(16)]);
  const conversion = await age(await write(convertedPath(bytes), bytes));
  await write('bridge/pending.json', JSON.stringify({ version: 2, expiresAt: Date.now() - 10000,
    asset: { sourcePath: conversion } }));
  await library.change(state => {
    state.assets.push(asset('pending-render', 'assets/active.fla', { previewStatus: 'pending' }));
  }, false);
  const { files, recycle } = recycler(base);
  assert.equal((await storageUsage(library)).reclaimable, 0);
  assert.deepEqual(await clearPreviewCache(library, { recycle }), { count: 0, bytes: 0, failed: [] });
  assert.deepEqual(files, []);
});

test('retains old conversions whose editable source can still be sent or dragged', async t => {
  const { library, write, base } = await fixture(t);
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(16)]);
  const activeHash = 'a'.repeat(64), undoHash = 'c'.repeat(64);
  await age(await write(convertedPath(bytes, activeHash), bytes));
  await age(await write(convertedPath(bytes, undoHash), bytes));
  await library.change(state => {
    state.assets.push(asset('a', 'assets/live.gif', { kind: 'image', assetType: 'ordinary', extension: '.gif', hash: activeHash }));
    state.history.push([{ collection: 'assets', id: 'b', after: null,
      before: asset('b', 'assets/undo.webp', { kind: 'image', assetType: 'ordinary', extension: '.webp', hash: undoHash }) }]);
  }, false);
  const { files, recycle } = recycler(base);
  assert.equal((await storageUsage(library)).reclaimable, 0);
  assert.deepEqual(await clearPreviewCache(library, { recycle }), { count: 0, bytes: 0, failed: [] });
  assert.deepEqual(files, []);
});

test('holds the library queue during recycling and protects a later file claimed by a queued edit', async t => {
  const { library, root, write, base } = await fixture(t);
  const relatives = [generatedPreview(), generatedPreview()];
  for (const relative of relatives) await age(await write(relative, 'png'));
  const { resolve: entered, promise: entry } = Promise.withResolvers();
  const { resolve: release, promise: gate } = Promise.withResolvers();
  const { files, recycle } = recycler(base);
  const clearing = clearPreviewCache(library, { async recycle(file) {
    entered(file);
    await gate;
    await recycle(file);
  } });
  const first = await entry;
  const claimed = relatives.find(relative => path.join(root, relative) !== first);
  let published = false;
  const saving = library.change(state => {
    state.assets.push(asset('a', 'assets/a.fla', { previewPath: claimed }));
    published = true;
  }, false);
  const secondClear = clearPreviewCache(library, { recycle });
  await new Promise(resolve => setImmediate(resolve));
  const publishedDuringRecycle = published;
  release();
  const [result, concurrent] = await Promise.all([clearing, secondClear, saving]);
  assert.equal(publishedDuringRecycle, false);
  assert.deepEqual(result, { count: 1, bytes: 3, failed: [] });
  assert.deepEqual(concurrent, { count: 0, bytes: 0, failed: [] });
  assert.deepEqual(files, [first]);
  assert.equal(await fs.readFile(path.join(root, claimed), 'utf8'), 'png');
});

test('ignores linked files and directories and retains a failed recycle for retry', async t => {
  const { base, root, library, write } = await fixture(t);
  const relative = generatedPreview();
  const stale = await age(await write(relative, 'old'));
  const external = path.join(base, 'original');
  await fs.mkdir(external);
  const original = path.join(external, 'original.png');
  await fs.writeFile(original, 'private image');
  await age(original);
  await fs.link(original, path.join(root, generatedPreview()));
  await fs.symlink(external, path.join(root, 'previews', 'redirect'), 'junction');
  await fs.symlink(external, path.join(root, 'opened'), 'junction');
  assert.deepEqual(await clearPreviewCache(library, { async recycle(file) {
    assert.equal(file, stale);
    throw new Error('busy');
  } }), { count: 0, bytes: 0, failed: [{ path: path.normalize(relative), error: 'busy' }] });
  assert.equal((await storageUsage(library)).opened, 0);
  const { files, recycle } = recycler(base);
  assert.deepEqual(await clearPreviewCache(library, { recycle }), { count: 1, bytes: 3, failed: [] });
  assert.deepEqual(files, [stale]);
  assert.equal(await fs.readFile(original, 'utf8'), 'private image');
});
