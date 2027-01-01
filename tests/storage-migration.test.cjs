/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Library } = require('../core/library.cjs');
const { sha256 } = require('../core/files.cjs');
const { createMigration } = require('../core/storage-migration.cjs');

test('old opened FLA copies are retired only against a verified current external original',async t=>{
  const {root,migration,source,library}=await fixture(t);
  const folder=path.join(root,'opened','5006ac8f-f871-4792-8a0f-96a2fefbc133');
  await fs.mkdir(folder,{recursive:true});
  const same=path.join(folder,'old.fla'), changed=path.join(folder,'draft.fla');
  await fs.copyFile(source,same);
  await fs.writeFile(changed,'changed');
  await migration.scan();
  await migration.apply('identical');
  const recycled=[];
  const job=createMigration(library,{recycle:async file=>recycled.push(file)});
  const scan=await job.scan();
  assert.equal(scan.opened.length,1);
  await job.apply('opened');
  assert.deepEqual(recycled,[same]);
  assert.equal(await fs.readFile(changed,'utf8'),'changed');
});

test('user-confirmed writeback preserves original alongside current AN version', async t=>{
  const {source,managed,migration,library,base}=await fixture(t);
  await fs.writeFile(managed,'changes');
  await migration.scan();
  await migration.apply('writeBack');
  assert.equal(library.assetPath('a0'),source);
  assert.equal(await fs.readFile(source,'utf8'),'changes');
  const backup=(await fs.readdir(base)).find(file=>file.includes('迁移前原件'));
  assert.equal(await fs.readFile(path.join(base,backup),'utf8'),'original0');
});

async function fixture(t, count = 1) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-migration-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'library');
  await fs.mkdir(path.join(root, 'assets'), { recursive: true });
  const records = [];
  for (let i=0; i<count; i++) {
    const source = path.join(base, '原件 ' + i + '.fla');
    await fs.writeFile(source, 'original' + i);
    const hash = await sha256(source);
    const managedPath = 'assets/' + hash + '.fla';
    await fs.copyFile(source, path.join(root, managedPath));
    records.push({ id:'a'+i, hash, managedPath, sourcePaths:[source], name:'名称'+i, favorite:true,
      categoryId:null, tags:['旧标签'], kind:'fla', extension:'.fla', previewStatus:'ready' });
  }
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify({ version:1, assets:records, categories:[], history:[] }));
  const library = await Library.open(root);
  const removed = [];
  const recycle = async file => {
    assert.ok(file.startsWith(path.join(root, 'assets') + path.sep));
    const disk = JSON.parse(await fs.readFile(path.join(root, 'library.json'), 'utf8'));
    assert.ok(!disk.assets.some(a => a.managedPath && path.join(root, a.managedPath) === file));
    removed.push(file);
    await fs.rename(file, path.join(base,'trash-' + removed.length));
  };
  const migration = createMigration(library, { recycle });
  return { base, library, root, records, migration, removed, recycle,
    source:records[0].sourcePaths[0], managed:path.join(root, records[0].managedPath) };
}

test('migrate only verified same-byte pairs after committing linked paths, preserve metadata', async t => {
  const { migration, records, removed, root, library, source } = await fixture(t, 6);
  await fs.writeFile(path.join(root, records[1].managedPath), 'edited!!!');
  await fs.unlink(records[2].sourcePaths[0]);
  await fs.unlink(path.join(root, records[3].managedPath));
  await library.change(state => {
    state.assets[4].sourcePaths.push(records[1].sourcePaths[0]);
    Object.assign(state.assets[5], { independentCopy:true, sourcePaths:[] });
  }, false);
  const report = await migration.scan();
  assert.deepEqual(report.items.map(i=>i.status), ['identical','different','missingSource','recoverable','multiple','independent']);
  assert.equal(removed.length, 0);
  await migration.apply('identical');
  const reopened = await Library.open(root);
  assert.equal(reopened.assetPath('a0'), source);
  assert.equal(reopened.getAsset('a0').favorite, true);
  assert.deepEqual(reopened.getAsset('a0').tags,['旧标签']);
  assert.equal(await fs.readFile(reopened.assetPath('a1'),'utf8'),'edited!!!');
  assert.equal(reopened.assetPath('a3'),records[3].sourcePaths[0]);
  assert.equal(removed.length, 1);
  assert.equal(await fs.readFile(source,'utf8'),'original0');
});

test('post-scan edits and same-size mismatches never get recycled', async t => {
  const { migration, removed, source, managed, library } = await fixture(t);
  await migration.scan();
  await fs.writeFile(managed, 'EDITED!!!');
  await migration.apply('identical');
  assert.equal(removed.length,0);
  assert.equal(library.assetPath('a0'),managed);
  assert.equal(await fs.readFile(source,'utf8'),'original0');
});

test('keep both moves the edited version alongside the external file without overwriting names', async t => {
  const {migration,source,managed,library,removed} = await fixture(t);
  await fs.writeFile(managed,'user saved changes');
  const collision = source.replace('.fla',' - 编辑版.fla');
  await fs.writeFile(collision, 'existing');
  await migration.scan();
  await migration.apply('keepBoth');
  assert.equal(removed.length,1);
  const active = library.assetPath('a0');
  assert.equal(path.dirname(active),path.dirname(source));
  assert.equal(await fs.readFile(active,'utf8'),'user saved changes');
  assert.equal(await fs.readFile(source,'utf8'),'original0');
  assert.equal(await fs.readFile(collision,'utf8'),'existing');
});

test('recycle failure is resumable from disk, even after the linked source changes', async t => {
  const {library,root,source,managed,removed,recycle} = await fixture(t);
  const first = createMigration(library, { recycle:async()=>{throw new Error('busy');} });
  await first.scan();
  await first.apply('identical');
  const second = createMigration(await Library.open(root),{recycle});
  await fs.writeFile(source,'newer');
  await second.scan();
  await second.apply('identical');
  assert.equal(removed.length,0);
  assert.equal(await fs.readFile(managed,'utf8'),'original0');
  await fs.writeFile(source,'original0');
  await second.scan();
  await second.apply('identical');
  assert.equal(removed.length,1);
});

test('legacy managed paths referenced by removal history cannot be discarded', async t => {
  const {library,migration,removed,records} = await fixture(t);
  await library.change(state => {
    state.history.push([{collection:'assets',id:'old',before:{...records[0],id:'old',hash:"0".repeat(64)},after:null}]);
  },false);
  await migration.scan();
  await migration.apply('identical');
  assert.equal(removed.length,0);
});

test('a removal for the exact same original migrates atomically and undo merges the tags', async t => {
  const { library, migration, removed, records, root, source } = await fixture(t);
  await library.change(state => {
    const before = { ...records[0], id:'old', tags:['撤回后'] };
    state.history.push([{ collection:'assets', id:'old', before, after:null }]);
  }, false);
  await migration.scan();
  await migration.apply('identical');
  assert.equal(removed.length, 1);
  const reopened = await Library.open(root);
  assert.equal(reopened.state.history.at(-1)[0].before.linkedPath, source);
  await reopened.undo();
  assert.equal(reopened.state.assets.length, 1);
  assert.deepEqual(reopened.getAsset('a0').tags, ['旧标签','撤回后']);
  assert.deepEqual(reopened.getAsset('a0').sourcePaths, [source]);
  assert.equal(reopened.assetPath('a0'), source);
});

test('writeback cannot change an original already used by a second card', async t => {
  const { library, migration, removed, source, managed } = await fixture(t, 2);
  await fs.writeFile(managed, 'changes');
  await library.change(state => { state.assets[1].sourcePaths = [source]; }, false);
  await migration.scan();
  await migration.apply('writeBack', ['a0']);
  assert.equal(await fs.readFile(source, 'utf8'), 'original0');
  assert.equal(removed.length, 0);
});

test('a verified working file can restore a missing card while preserving the changed original', async t => {
  const { root, library, source, managed, migration } = await fixture(t);
  const opened = path.join(root,'opened','5006ac8f-f871-4792-8a0f-96a2fefbc133.fla');
  await fs.mkdir(path.dirname(opened));
  await fs.rename(managed, opened);
  await fs.writeFile(source, 'newer outside');
  const report = await migration.scan();
  assert.equal(report.items[0].status, 'restore');
  const result = await migration.apply('restore');
  assert.equal(result.restored, 1);
  assert.equal(await fs.readFile(library.assetPath('a0'),'utf8'), 'original0');
  assert.equal(await fs.readFile(source,'utf8'), 'newer outside');
  assert.equal((await migration.scan()).items[0].status, 'different');
});

test('never restore an old working file edited after scanning', async t => {
  const { root, source, managed, migration } = await fixture(t);
  const opened = path.join(root,'opened','5006ac8f-f871-4792-8a0f-96a2fefbc133.fla');
  await fs.mkdir(path.dirname(opened));
  await fs.rename(managed, opened);
  await fs.writeFile(source, 'newer outside');
  await migration.scan();
  await fs.writeFile(opened, 'new work');
  assert.equal((await migration.apply('restore')).restored, 0);
  await assert.rejects(fs.stat(managed), {code:'ENOENT'});
  assert.equal(await fs.readFile(opened,'utf8'), 'new work');
});
