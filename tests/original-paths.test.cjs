/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHost } = require('../desktop/host.cjs');

test('bundled examples remain editable after portable resources disappear', async t => {
  const { host, restart, source } = await fixture(t);
  const result = await host.api.demo();
  assert.equal(result.added, 6);
  assert.equal((await host.api.demo()).added, 0);
  const reopened = await restart();
  for (const example of result.assets) {
    assert.equal(example.independentCopy, true);
    assert.ok(reopened.library.assetPath(example.id).startsWith(path.join(reopened.root, 'assets') + path.sep));
  }
  assert.equal(reopened.library.state.assets[0].linkedPath, source);
});

test('a missing original keeps its card and can be checked again after returning',async t=>{
  const {host,source,asset}=await fixture(t);
  await fs.rename(source,source+'.away');
  await host.checkSources();
  assert.equal(host.library.getAsset(asset.id).sourceMissing,true);
  await assert.rejects(host.api.openInAnimate(asset.id),/原文件/);
  await fs.rename(source+'.away',source);
  await fs.appendFile(source,'edited in Animate');
  await host.checkSources();
  assert.ok(!host.library.getAsset(asset.id).sourceMissing);
  assert.notEqual(host.library.getAsset(asset.id).hash,asset.hash);
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHlcAAAAASUVORK5CYII=', 'base64');
const sound = { mode: 'audio', filename: '脚步.wav', bytes: Buffer.from('footstep audio') };

async function fixture(t, { filename = '角色 原稿.fla', bytes = 'original FLA', mode = 'ordinary' } = {}) {
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'anshelf-original-paths-'));
  const source = path.join(base, '作品', filename);
  const opened = [];
  const revealed = [];
  const options = {
    root: path.join(base, 'library'),
    pickFiles: async () => [source],
    render: async () => ({ previewPath: null }),
    openInAnimate: async file => { opened.push(file); },
    revealFile: async file => { revealed.push(file); },
  };
  let host;
  t.after(async () => {
    host?.close();
    await host?.queue.idle();
    await fs.rm(base, { recursive: true, force: true });
  });
  await fs.mkdir(path.dirname(source));
  await fs.writeFile(source, bytes);
  host = await createHost(options);
  const result = await host.api.importFiles({ mode });
  assert.deepEqual(result.failed, []);
  assert.equal(result.added, 1);
  await host.queue.idle();

  async function restart() {
    await host.queue.idle();
    host.close();
    host = await createHost(options);
    return host;
  }
  return { base, host, source, asset: result.assets[0], opened, revealed, restart };
}

for (const input of [
  { mode: 'ordinary', filename: '人物.fla', bytes: Buffer.from('character FLA') },
  sound,
  { mode: 'image', filename: '背景.png', bytes: png },
]) {
  test(`importing ${input.filename} leaves the original as the only full copy`, async t => {
    const { base, source, host, asset } = await fixture(t, input);
    const matches = [];
    // Compare payloads so a differently named copy counts, but a generated thumbnail is fine.
    for (const entry of await fs.readdir(base, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      if ((await fs.readFile(file)).equals(input.bytes)) matches.push(path.relative(base, file));
    }
    assert.deepEqual(matches, [path.relative(base, source)]);
    assert.equal(host.library.assetPath(asset.id), source);
  });
}

test('renaming a card keeps Animate and Explorer on the original FLA filename', async t => {
  const { host, source, asset, opened, revealed } = await fixture(t);
  await host.api.updateAsset(asset.id, { name: '主角定稿' });
  await host.api.openInAnimate(asset.id);
  const location = await host.api.revealInFolder(asset.id);

  assert.equal((await host.api.snapshot()).assets[0].name, '主角定稿');
  assert.deepEqual(await fs.readdir(path.dirname(source)), ['角色 原稿.fla']);
  assert.equal(await fs.readFile(source, 'utf8'), 'original FLA');
  assert.equal(location.location, 'original');
  assert.deepEqual(revealed, [source]);
  assert.deepEqual(opened, [source]);
});

test('a save to the file handed to Animate updates the original and survives restart', async t => {
  const { base, host, source, asset, opened, restart } = await fixture(t);
  await host.api.openInAnimate(asset.id);
  const saveTarget = await fs.realpath(opened[0]);
  assert.ok(saveTarget.startsWith(base + path.sep), 'the simulated save must stay in the fixture');
  await fs.writeFile(saveTarget, 'saved in Animate');

  const restarted = await restart();
  await restarted.api.openInAnimate(asset.id);
  await restarted.queue.idle();
  assert.equal(await fs.readFile(source, 'utf8'), 'saved in Animate');
  assert.deepEqual(opened, [source, source]);
  assert.equal(await fs.readFile(opened[1], 'utf8'), 'saved in Animate');
  assert.notEqual((await restarted.api.snapshot()).assets[0].hash, asset.hash);
});

test('category and library removal undo restore the link and keep edits made while removed', async t => {
  const { host, source, asset, opened } = await fixture(t);
  const { api } = host;
  const first = await api.createCategory('第一集');
  const second = await api.createCategory('第二集');
  await api.assignCategory([asset.id], first.id);
  await api.addToCategory([asset.id], second.id);
  await api.removeFromCategory([asset.id], first.id);
  assert.deepEqual((await api.snapshot()).assets[0].categoryIds, [second.id]);
  await api.undo();
  assert.deepEqual((await api.snapshot()).assets[0].categoryIds, [first.id, second.id]);

  await api.removeAssets([asset.id]);
  assert.deepEqual((await api.snapshot()).assets, []);
  assert.equal(await fs.readFile(source, 'utf8'), 'original FLA');
  await fs.writeFile(source, 'edited while outside the library');
  await api.undo();
  const [restored] = (await api.snapshot()).assets;
  assert.equal(restored.id, asset.id);
  assert.deepEqual(restored.categoryIds, [first.id, second.id]);
  await api.openInAnimate(restored.id);
  assert.equal(await fs.readFile(opened[0], 'utf8'), 'edited while outside the library');
  assert.equal(opened[0], source);
});

test('reimporting an edited original by path preserves its identity and user metadata', async t => {
  const { host, source, asset, restart } = await fixture(t);
  const category = await host.api.createCategory('主要角色');
  await host.api.assignCategory([asset.id], category.id);
  await host.api.updateAsset(asset.id, {
    name: '红衣主角', tags: ['角色', '红衣'], favorite: true, liked: true,
  });
  await fs.writeFile(source, 'new costume');

  const restarted = await restart();
  const result = await restarted.api.importPaths([source]);
  assert.deepEqual(result.failed, []);
  assert.equal(result.added, 0);
  await restarted.queue.idle();
  const { assets } = await restarted.api.snapshot();
  assert.equal(assets.length, 1);
  const [current] = assets;
  assert.equal(current.id, asset.id);
  assert.equal(current.name, '红衣主角');
  assert.deepEqual(current.tags, ['角色', '红衣']);
  assert.equal(current.favorite, true);
  assert.equal(current.liked, true);
  assert.deepEqual(current.categoryIds, [category.id]);
  assert.notEqual(current.hash, asset.hash);
  assert.equal(await fs.readFile(source, 'utf8'), 'new costume');
});

test('same-name, byte-identical originals in different folders stay distinct through undo', async t => {
  const { base, host, source, asset, opened, revealed } = await fixture(t);
  const other = path.join(base, '另一部作品', path.basename(source));
  await fs.mkdir(path.dirname(other));
  await fs.copyFile(source, other);
  const result = await host.api.importPaths([other]);
  assert.deepEqual(result.failed, []);
  assert.equal(result.added, 1);
  const [second] = result.assets;
  assert.notEqual(second.id, asset.id);
  await host.queue.idle();

  await host.api.removeAssets([asset.id]);
  await host.api.undo();
  assert.equal((await host.api.snapshot()).assets.length, 2);
  for (const id of [asset.id, second.id]) {
    await host.api.revealInFolder(id);
    await host.api.openInAnimate(id);
  }
  assert.deepEqual(revealed, [source, other]);
  assert.deepEqual(opened, [source, other]);
});

test('native audio drag and Explorer reveal use the same original WAV', async t => {
  const { host, source, asset, revealed } = await fixture(t, sound);
  await host.api.revealInFolder(asset.id);
  const drag = await host.api.prepareDrag(asset.id);
  assert.deepEqual(revealed, [source]);
  assert.equal(drag.kind, 'audio');
  assert.equal(drag.file, source);
});
