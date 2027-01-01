/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Library } = require('../core/library.cjs');
const { relinkOne, relinkFolder } = require('../core/relink.cjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const totals = (counts = {}) => ({ linked: 0, ambiguous: 0, missing: 0, failed: 0, ...counts });

async function fixture(t) {
  const temp = process.env.ANSHELF_RELINK_TEST_TEMP || os.tmpdir();
  const base = await fs.realpath(await fs.mkdtemp(path.join(temp, 'relink-tests-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const library = await Library.open(path.join(base, 'library'));
  const put = async (relative, bytes) => {
    const filename = path.join(base, relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, bytes);
    return fs.realpath(filename);
  };
  const add = async (id, bytes, options = {}) => {
    const { linkedPath = path.join(base, 'old', `${id}.fla`), ...fields } = options;
    const asset = {
      id, linkedPath, managedPath: null, sourcePaths: [linkedPath], hash: hash(bytes),
      extension: '.fla', kind: 'fla', assetType: 'ordinary',
      name: id, tags: ['角色'], favorite: true, categoryIds: [], categoryId: null,
      previewStatus: 'ready', previewPath: 'previews/custom.png', previewFormat: 'png',
      previewAnimated: false, previewResolution: null,
      ...fields,
    };
    await library.change(state => {
      state.version = 2;
      state.assets.push(asset);
    }, false);
    return library.getAsset(id);
  };
  return { base, library, put, add };
}

test('single relink binds the same bytes and persists the new original path without changing metadata', async t => {
  const { library, put, add } = await fixture(t);
  const before = await add('hero', 'edited FLA');
  const filename = await put('relocated/角色原稿.FLA', 'edited FLA');
  const expected = { ...before, linkedPath: filename, sourcePaths: [filename] };

  assert.deepEqual(await relinkOne(library, 'hero', filename), totals({ linked: 1 }));
  assert.deepEqual(library.getAsset('hero'), expected);
  const reopened = await Library.open(library.root);
  assert.deepEqual(reopened.getAsset('hero'), expected);
  const persisted = JSON.parse(await fs.readFile(path.join(library.root, 'library.json'), 'utf8'));
  assert.equal(persisted.version, 2);
  assert.equal(persisted.assets[0].linkedPath, filename);
  assert.equal(persisted.history.length, 0);
  assert.deepEqual(await fs.readdir(path.join(library.root, 'assets')), []);
  assert.equal(await fs.readFile(filename, 'utf8'), 'edited FLA');
});

test('folder relink finds nested originals by extension and contents and skips ambiguous or unmatched assets', async t => {
  const { base, library, put, add } = await fixture(t);
  const hero = await add('hero', 'edited FLA');
  const sound = await add('sound', 'audio bytes', { kind: 'audio', assetType: 'audio', extension: '.wav',
    linkedPath: path.join(base, 'old', 'lost.wav') });
  const ambiguous = await add('ambiguous', 'two copies');
  const missing = await add('missing', 'no candidate');
  const current = await put('active/live.fla', 'still in use');
  const live = await add('live', 'still in use', { linkedPath: current });
  const legacy = await add('legacy', 'managed bytes', { managedPath: 'assets/managed.fla', linkedPath: null, sourcePaths: [path.join(base, 'old', 'legacy.fla')] });
  const filename = await put('moved/nested/重命名.FLA', 'edited FLA');
  const audio = await put('moved/nested/配音.wav', 'audio bytes');
  await put('moved/hero.fla', 'different bytes');
  await put('moved/first.fla', 'two copies');
  await put('moved/nested/second.fla', 'two copies');
  await put('moved/wrong.wav', 'no candidate');
  await put('moved/live.fla', 'still in use');
  await put('moved/legacy.fla', 'managed bytes');
  const progress = [];

  const result = await relinkFolder(library, path.join(base, 'moved'), {
    onProgress: event => progress.push(event),
  });
  assert.deepEqual(result, totals({ linked: 2, ambiguous: 1, missing: 1 }));
  assert.deepEqual(library.getAsset(hero.id), { ...hero, linkedPath: filename, sourcePaths: [filename] });
  assert.deepEqual(library.getAsset(sound.id), { ...sound, linkedPath: audio, sourcePaths: [audio] });
  for (const asset of [ambiguous, missing, live, legacy]) assert.deepEqual(library.getAsset(asset.id), asset);
  assert.equal(progress.at(0).phase, 'scan');
  assert.deepEqual(progress.at(-1), { phase: 'done', scanned: progress.at(-1).scanned, total: 4, ...result });
});

test('single relink rejects wrong bytes, a wrong extension, an internal file and a relative path', async t => {
  const { base, library, put, add } = await fixture(t);
  const asset = await add('hero', 'verified bytes');
  const unequal = await put('moved/unequal.fla', 'different data');
  const wrongType = await put('moved/character.wav', 'verified bytes');
  const internal = await put('library/assets/character.fla', 'verified bytes');
  for (const filename of [unequal, wrongType, internal, 'character.fla']) {
    assert.deepEqual(await relinkOne(library, asset.id, filename), totals({ failed: 1 }));
  }
  const missing = path.join(base, 'absent.fla');
  assert.deepEqual(await relinkOne(library, asset.id, missing), totals({ missing: 1 }));
  assert.deepEqual(library.getAsset(asset.id), asset);
});

test('both entry points reject symlinks, directory junctions and hard links', async t => {
  const { base, library, put, add } = await fixture(t);
  const asset = await add('hero', 'verified bytes');
  const target = await put('original/character.fla', 'verified bytes');
  const unlinkedTarget = await put('original/standalone.fla', 'verified bytes');
  const scan = path.join(base, 'moved');
  await fs.mkdir(scan);
  const hardLink = path.join(scan, 'hard.fla');
  await fs.link(target, hardLink);
  const junction = path.join(scan, 'junction');
  await fs.symlink(path.dirname(target), junction, 'junction');
  const unsafe = [target, hardLink, path.join(junction, 'standalone.fla')];
  // A file symlink on Windows requires Developer Mode or an elevated token.
  const symbolicLink = path.join(scan, 'symbolic.fla');
  try {
    await fs.symlink(unlinkedTarget, symbolicLink, 'file');
    unsafe.push(symbolicLink);
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.diagnostic('File symlinks require Windows privilege; directory junction and hard-link checks ran.');
  }
  for (const filename of unsafe) {
    assert.deepEqual(await relinkOne(library, asset.id, filename), totals({ failed: 1 }));
  }
  assert.deepEqual(await relinkFolder(library, junction), totals({ failed: 1 }));
  assert.deepEqual(await relinkFolder(library, scan), totals({ missing: 1 }));
  assert.deepEqual(library.getAsset(asset.id), asset);
});

test('folder relink skips a shared content match when two missing assets could claim it', async t => {
  const { base, library, put, add } = await fixture(t);
  const first = await add('first', 'same bytes');
  const second = await add('second', 'same bytes');
  await put('moved/candidate.fla', 'same bytes');

  assert.deepEqual(await relinkFolder(library, path.join(base, 'moved')), totals({ ambiguous: 2 }));
  assert.deepEqual(library.getAsset(first.id), first);
  assert.deepEqual(library.getAsset(second.id), second);
});

test('a missing asset added during a folder scan cannot make a shared match bind arbitrarily', async t => {
  const { base, library, put, add } = await fixture(t);
  const first = await add('first', 'same bytes');
  await put('moved/candidate.fla', 'same bytes');
  let second;
  const result = await relinkFolder(library, path.join(base, 'moved'), {
    async onProgress({ phase }) {
      if (phase === 'commit') second = await add('second', 'same bytes');
    },
  });
  assert.deepEqual(result, totals({ failed: 1 }));
  assert.deepEqual(library.getAsset(first.id), first);
  assert.deepEqual(library.getAsset(second.id), second);
});

test('neither recovery command converts a version 1 managed asset', async t => {
  const { base, library, put } = await fixture(t);
  const original = await put('moved/hero.fla', 'legacy FLA');
  const managedPath = path.join('assets', 'hero.fla');
  await put(path.join('library', managedPath), 'legacy FLA');
  await library.change(state => {
    state.version = 1;
    state.assets.push({
      id: 'legacy', managedPath, hash: hash('legacy FLA'), name: 'original name',
      sourcePaths: [path.join(base, 'old', 'hero.fla')], tags: [], extension: '.fla',
      kind: 'fla', assetType: 'ordinary', categoryId: null, categoryIds: [],
    });
  }, false);
  const before = library.getAsset('legacy');

  assert.deepEqual(await relinkOne(library, 'legacy', original), totals({ failed: 1 }));
  assert.deepEqual(await relinkFolder(library, path.dirname(original)), totals());
  assert.deepEqual(library.getAsset('legacy'), before);
  assert.equal((await Library.open(library.root)).getAsset('legacy').managedPath, managedPath);
});

test('relink does not overwrite a live binding or let another asset claim its path', async t => {
  const { library, put, add } = await fixture(t);
  const current = await put('moved/current.fla', 'same bytes');
  const other = await put('elsewhere/candidate.fla', 'same bytes');
  const live = await add('live', 'same bytes', { linkedPath: current });
  const missing = await add('missing', 'same bytes');

  assert.deepEqual(await relinkOne(library, live.id, other), totals({ failed: 1 }));
  assert.deepEqual(await relinkOne(library, missing.id, current), totals({ failed: 1 }));
  if (process.platform === 'win32') {
    assert.deepEqual(await relinkOne(library, missing.id, current.toUpperCase()), totals({ failed: 1 }));
  }
  assert.deepEqual(await relinkFolder(library, path.dirname(current)), totals({ missing: 1 }));
  assert.deepEqual(library.getAsset(live.id), live);
  assert.deepEqual(library.getAsset(missing.id), missing);
});

test('folder relink reports a missing selected directory and leaves the index untouched', async t => {
  const { base, library, add } = await fixture(t);
  const asset = await add('hero', 'same bytes');
  const revision = library.revision;

  assert.deepEqual(await relinkFolder(library, path.join(base, 'nonexistent')), totals({ missing: 1 }));
  assert.equal(library.revision, revision);
  assert.deepEqual(library.getAsset(asset.id), asset);
});

test('two concurrent single relinks cannot claim the same path or replace the winning binding', async t => {
  const { library, put, add } = await fixture(t);
  const first = await add('first', 'same bytes');
  const second = await add('second', 'same bytes');
  const candidate = await put('moved/candidate.fla', 'same bytes');
  const alternative = await put('another/candidate.fla', 'same bytes');
  const results = await Promise.all([
    relinkOne(library, first.id, candidate),
    relinkOne(library, second.id, candidate),
  ]);

  assert.equal(results.filter(result => result.linked === 1).length, 1);
  assert.equal(results.filter(result => result.failed === 1).length, 1);
  const claimed = library.snapshot().assets.filter(asset => asset.linkedPath === candidate);
  assert.equal(claimed.length, 1);
  assert.deepEqual(await relinkOne(library, claimed[0].id, alternative), totals({ failed: 1 }));
});

test('folder relink respects concurrent edits and rejects a file changed between reading and committing', async t => {
  const { base, library, put, add } = await fixture(t);
  const changed = await add('changed', 'old FLA');
  const other = await add('other', 'audio bytes', { kind: 'audio', assetType: 'audio', extension: '.wav',
    linkedPath: path.join(base, 'old', 'other.wav') });
  const proposed = await put('moved/edited.fla', 'old FLA');
  const valid = await put('moved/other.wav', 'audio bytes');
  const result = await relinkFolder(library, path.join(base, 'moved'), {
    async onProgress({ phase }) {
      if (phase !== 'commit') return;
      await fs.writeFile(proposed, 'new FLA');
      await library.change(state => {
        state.assets.find(asset => asset.id === other.id).name = 'latest metadata';
      });
    },
  });

  assert.deepEqual(result, totals({ linked: 1, failed: 1 }));
  assert.deepEqual(library.getAsset(changed.id), changed);
  assert.deepEqual(library.getAsset(other.id), { ...other, name: 'latest metadata', linkedPath: valid, sourcePaths: [valid] });
});

test('folder relink rejects candidates if a previously missing original reappears', async t => {
  const { base, library, put, add } = await fixture(t);
  const asset = await add('hero', 'old FLA');
  await put('moved/edited.fla', 'old FLA');
  const result = await relinkFolder(library, path.join(base, 'moved'), {
    async onProgress({ phase }) {
      if (phase === 'commit') await put('old/hero.fla', 'restored with newer edits');
    },
  });
  assert.deepEqual(result, totals({ failed: 1 }));
  assert.deepEqual(library.getAsset(asset.id), asset);
  assert.equal(await fs.readFile(asset.linkedPath, 'utf8'), 'restored with newer edits');
});

test('folder relink does not claim a match when another copy appears after scanning', async t => {
  const { base, library, put, add } = await fixture(t);
  const asset = await add('hero', 'same bytes');
  await put('moved/first.fla', 'same bytes');
  const result = await relinkFolder(library, path.join(base, 'moved'), {
    async onProgress({ phase }) {
      if (phase === 'commit') await put('moved/second.fla', 'same bytes');
    },
  });
  assert.deepEqual(result, totals({ failed: 1 }));
  assert.deepEqual(library.getAsset(asset.id), asset);
});

test('folder relink leaves a binding unchanged when an existing peer becomes a match after scanning', async t => {
  const { base, library, put, add } = await fixture(t);
  const asset = await add('hero', 'same bytes');
  await put('moved/first.fla', 'same bytes');
  const peer = await put('moved/peer.fla', 'else bytes');
  const result = await relinkFolder(library, path.join(base, 'moved'), {
    async onProgress({ phase }) {
      if (phase === 'commit') await fs.writeFile(peer, 'same bytes');
    },
  });
  assert.deepEqual(result, totals({ failed: 1 }));
  assert.deepEqual(library.getAsset(asset.id), asset);
});

test('a hard-linked peer becoming eligible during a scan cannot turn a unique match into a silent choice', async t => {
  const { base, library, put, add } = await fixture(t);
  const asset = await add('hero', 'same bytes');
  await put('moved/first.fla', 'same bytes');
  const external = await put('outside/peer.fla', 'same bytes');
  await fs.link(external, path.join(base, 'moved', 'peer.fla'));
  const result = await relinkFolder(library, path.join(base, 'moved'), {
    async onProgress({ phase }) {
      if (phase === 'commit') await fs.unlink(external);
    },
  });
  assert.deepEqual(result, totals({ failed: 1 }));
  assert.deepEqual(library.getAsset(asset.id), asset);
});

test('an index write failure leaves the source and the old binding intact and allows a retry', async t => {
  const { library, put, add } = await fixture(t);
  const asset = await add('hero', 'same bytes');
  const candidate = await put('moved/retry.fla', 'same bytes');
  const index = path.join(library.root, 'library.json');
  const rename = fs.rename;
  const fault = t.mock.method(fs, 'rename', (from, to) => {
    if (to === index) return Promise.reject(Object.assign(new Error('simulated sharing violation'), { code: 'EPERM' }));
    return rename(from, to);
  });

  assert.deepEqual(await relinkOne(library, asset.id, candidate), totals({ failed: 1 }));
  assert.deepEqual(library.getAsset(asset.id), asset);
  assert.deepEqual((await Library.open(library.root)).getAsset(asset.id), asset);
  assert.equal(await fs.readFile(candidate, 'utf8'), 'same bytes');
  fault.mock.restore();
  assert.deepEqual(await relinkOne(library, asset.id, candidate), totals({ linked: 1 }));
});
