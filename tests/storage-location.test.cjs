/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveLibraryRoot, relocateLibrary } = require('../desktop/storage-location.cjs');

const tempDrive = path.parse(path.resolve(os.tmpdir())).root.toLowerCase()[0];
const systemDrive = (process.env.SystemDrive || 'C:')[0].toLowerCase();
const windowsFixture = { skip: process.platform !== 'win32' || !/^[a-z]$/.test(tempDrive) || ['c', systemDrive].includes(tempDrive)
  ? 'Requires a Windows TEMP directory on a non-system disk' : false };
const index = { version: 2, assets: [], categories: [], history: [] };

async function fixture(t) {
  const work = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(work, 'storage-location-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), path.resolve(work));
    assert.match(path.basename(directory), /^storage-location-test-[a-zA-Z0-9]+$/);
    await fs.rm(directory, { force: true, recursive: true });
  });
  const base = path.join(directory, 'AppData', 'AnShelf');
  const documents = path.join(directory, 'My Documents');
  const drive = path.join(directory, 'fixed-drive');
  await fs.mkdir(base, { recursive: true });
  await fs.mkdir(documents);
  await fs.mkdir(drive);
  return { directory, base, documents, drive };
}

async function json(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

test('a preexisting library stays at its original location without a pointer', async t => {
  const { base, documents, drive } = await fixture(t);
  const filename = path.join(base, 'library.json');
  await fs.writeFile(filename, JSON.stringify(index));
  assert.equal(await resolveLibraryRoot(base, { documents, drives: [drive] }), base);
  assert.deepEqual(await fs.readdir(base), ['library.json']);
  assert.deepEqual(await json(filename), index);
});

test('fresh storage prefers redirected Documents and survives restart via its paired marker', windowsFixture, async t => {
  const { base, documents, drive } = await fixture(t);
  await fs.mkdir(path.join(documents, 'AnShelf'));
  const root = await resolveLibraryRoot(base, { documents, drives: [drive] });
  assert.equal(path.dirname(root), documents);
  assert.notEqual(path.basename(root), 'AnShelf');
  assert.deepEqual(await fs.readdir(path.join(documents, 'AnShelf')), []);
  const pointer = await json(path.join(base, 'library-location.json'));
  assert.deepEqual(pointer, { version: 1, root, token: pointer.token });
  assert.match(pointer.token, /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i);
  assert.deepEqual(await json(path.join(root, '.anshelf-library.json')), { version: 1, token: pointer.token });
  assert.equal((await json(path.join(root, 'library.json'))).version, 2);
  assert.equal(await resolveLibraryRoot(base, { drives: [] }), root);
});

test('fresh storage tries the fixed-drive candidate and otherwise falls back to base', windowsFixture, async t => {
  const { base, documents, drive } = await fixture(t);
  assert.equal(await resolveLibraryRoot(base, { drives: [] }), base);
  assert.deepEqual(await fs.readdir(base), []);
  const root = await resolveLibraryRoot(base, { documents: path.join(documents, 'missing'), drives: [drive] });
  assert.equal(path.dirname(root), drive);
});

test('existing pointers fail closed when the index, marker or destination disappears', windowsFixture, async t => {
  const { base, documents, drive } = await fixture(t);
  const root = await resolveLibraryRoot(base, { documents, drives: [drive] });
  const pointerFile = path.join(base, 'library-location.json');
  const pointer = await fs.readFile(pointerFile, 'utf8');
  const marker = path.join(root, '.anshelf-library.json');
  const filename = path.join(root, 'library.json');
  const bytes = await fs.readFile(filename);
  await fs.unlink(filename);
  await assert.rejects(resolveLibraryRoot(base, { drives: [] }), /library\.json/);
  await fs.writeFile(filename, bytes);
  await fs.writeFile(marker, '{"version":1,"token":"a6f98225-881e-4464-949b-ef02d4c7ec99"}');
  await assert.rejects(resolveLibraryRoot(base, { drives: [] }), /标记/);
  await fs.unlink(marker);
  await assert.rejects(resolveLibraryRoot(base, { drives: [] }), /标记/);
  await fs.rename(root, `${root}-unplugged`);
  await assert.rejects(resolveLibraryRoot(base, { drives: [] }), /位置/);
  assert.equal(await fs.readFile(pointerFile, 'utf8'), pointer);
  assert.deepEqual(await fs.readdir(base), ['library-location.json']);
});

async function put(root, relative, contents) {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, contents);
  return file;
}

test('offline relocation copies allowlisted data, preserves edited bytes and clears the old volume', windowsFixture, async t => {
  const { base, directory, drive, documents } = await fixture(t);
  const original = await put(directory, 'originals/角色.fla', 'original');
  const state = { ...index, assets: [{ id: 'old', managedPath: 'assets/old/角色.fla', sourcePaths: [original] },
    { id: 'new', managedPath: null, linkedPath: original, sourcePaths: [original] }] };
  const entries = {
    'library.json': JSON.stringify(state),
    'skin.json': '{"file":null}',
    'watched-folders.json': '{"version":1,"folders":[]}',
    'storage-progress.json': '{"version":1}',
    'recovery/previous.json': '{"version":1}',
    'assets/old/角色.fla': Buffer.alloc(3 * 1024 * 1024 + 17, 0x5a),
    'previews/封面.png': 'preview',
    'opened/old/角色.fla': 'old opened edit'
  };
  for (const [relative, bytes] of Object.entries(entries)) await put(base, relative, bytes);
  for (const relative of ['bridge/inbox.json', 'Local Storage/state', 'recovery.zip']) await put(base, relative, 'leave here');
  const progress = [];
  const result = await relocateLibrary(base, drive, { onProgress: event => progress.push(event) });
  const { root } = result;
  assert.equal(path.dirname(root), drive);
  assert.equal(result.previousRoot, base);
  assert.equal(result.cleanupPending, false);
  assert.deepEqual(result.retainedFiles, []);
  assert.equal(result.reclaimedFiles, Object.keys(entries).length);
  assert.ok(result.reclaimedBytes > 3 * 1024 * 1024);
  assert.equal(await resolveLibraryRoot(base), root);
  for (const [relative, bytes] of Object.entries(entries)) {
    assert.deepEqual(await fs.readFile(path.join(root, relative)), Buffer.from(bytes));
    await assert.rejects(fs.stat(path.join(base, relative)), { code: 'ENOENT' });
  }
  assert.deepEqual(await json(result.backupPath), state);
  assert.equal(await fs.readFile(original, 'utf8'), 'original');
  for (const relative of ['bridge/inbox.json', 'Local Storage/state', 'recovery.zip']) {
    assert.equal(await fs.readFile(path.join(base, relative), 'utf8'), 'leave here');
    await assert.rejects(fs.stat(path.join(root, relative)), { code: 'ENOENT' });
  }
  assert.ok(progress.some(event => event.phase === 'copying' && event.totalBytes > 3 * 1024 * 1024));
  assert.ok(progress.some(event => event.phase === 'cleaning'));

  const second = await relocateLibrary(base, documents);
  assert.equal(second.previousRoot, root);
  assert.equal(path.dirname(second.root), documents);
  assert.equal(await resolveLibraryRoot(base), second.root);
  assert.deepEqual(await json(path.join(second.root, path.relative(root, result.backupPath))), state);
  assert.deepEqual(await json(second.backupPath), state);
  await assert.rejects(fs.stat(path.join(root, 'library.json')), { code: 'ENOENT' });
});

test('an interrupted copy retries in its own destination before any source cleanup', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  const filename = await put(base, 'library.json', JSON.stringify(index));
  const payload = await put(base, 'opened/current.fla', 'saved edit');
  await assert.rejects(relocateLibrary(base, drive, { onProgress(event) {
    if (event.phase === 'copying' && event.done === 1) throw new Error('stop copying');
  } }), /stop copying/);
  assert.equal(await resolveLibraryRoot(base, { drives: [] }), base);
  assert.deepEqual(await json(filename), index);
  assert.equal(await fs.readFile(payload, 'utf8'), 'saved edit');
  const [staged] = await fs.readdir(drive);
  const result = await relocateLibrary(base, drive);
  assert.equal(result.root, path.join(drive, staged));
  assert.deepEqual(await fs.readdir(drive), [staged]);
  assert.equal(await fs.readFile(path.join(result.root, 'opened/current.fla'), 'utf8'), 'saved edit');
});

test('an interrupted cleanup resumes from the published location and preserves changed and new files', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  await put(base, 'library.json', JSON.stringify(index));
  const stable = await put(base, 'assets/a.fla', 'same bytes');
  const edited = await put(base, 'assets/b.fla', 'earlier edit');
  await assert.rejects(relocateLibrary(base, drive, { onProgress(event) {
    if (event.phase === 'cleaning' && event.done === 1) throw new Error('stop cleaning');
  } }), /stop cleaning/);
  const root = await resolveLibraryRoot(base, { drives: [] });
  assert.equal(path.dirname(root), drive);
  await assert.rejects(fs.stat(stable), { code: 'ENOENT' });
  await fs.writeFile(edited, 'newer edit');
  const unknown = await put(base, 'assets/later.fla', 'unlisted');
  const result = await relocateLibrary(base, drive);
  assert.equal(result.root, root);
  assert.ok(result.retainedFiles.some(file => file.relative === path.join('assets', 'b.fla')));
  assert.equal(await fs.readFile(edited, 'utf8'), 'newer edit');
  assert.equal(await fs.readFile(unknown, 'utf8'), 'unlisted');
  assert.deepEqual(await json(path.join(base, 'library.json')), index);
  assert.equal(await fs.readFile(path.join(root, 'assets/b.fla'), 'utf8'), 'earlier edit');
  assert.equal(result.cleanupPending, false);
  assert.deepEqual(await fs.readdir(drive), [path.basename(root)]);
});

test('cleanup preserves the entire remaining old library when its index is updated after publication', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  const filename = await put(base, 'library.json', JSON.stringify(index));
  const first = await put(base, 'assets/a.fla', 'legacy bytes');
  const changed = { ...index, assets: [{ id: 'changed' }] };
  const result = await relocateLibrary(base, drive, { async onProgress(event) {
    if (event.phase === 'cleaning' && event.done === 0) await fs.writeFile(filename, JSON.stringify(changed));
  } });
  assert.equal(result.reclaimedFiles, 0);
  assert.deepEqual(await json(filename), changed);
  assert.equal(await fs.readFile(first, 'utf8'), 'legacy bytes');
  assert.deepEqual(await json(path.join(result.root, 'library.json')), index);
});

test('cleanup retains the index when an unlisted old file appears after publication', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  const filename = await put(base, 'library.json', JSON.stringify(index));
  await put(base, 'assets/a.fla', 'legacy bytes');
  const result = await relocateLibrary(base, drive, { onProgress(event) {
    if (event.phase === 'cleaning' && event.done === 0) return put(base, 'assets/new.fla', 'late edit');
  } });
  assert.deepEqual(await json(filename), index);
  assert.equal(await fs.readFile(path.join(base, 'assets', 'new.fla'), 'utf8'), 'late edit');
  assert.ok(result.retainedFiles.some(file => file.relative === 'assets'));
});

test('cleanup preserves the source if the published marker changes', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  const filename = await put(base, 'library.json', JSON.stringify(index));
  const payload = await put(base, 'assets/a.fla', 'legacy bytes');
  await assert.rejects(relocateLibrary(base, drive, { async onProgress(event) {
    if (event.phase !== 'cleaning' || event.done !== 0) return;
    const { root } = await json(path.join(base, 'library-location.json'));
    await fs.unlink(path.join(root, '.anshelf-library.json'));
  } }), /标记/);
  assert.deepEqual(await json(filename), index);
  assert.equal(await fs.readFile(payload, 'utf8'), 'legacy bytes');
  await assert.rejects(resolveLibraryRoot(base, { drives: [] }), /标记/);
});

test('a file replaced at the instant of removal is retained with its edit intact', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  const filename = await put(base, 'library.json', JSON.stringify(index));
  const payload = await put(base, 'assets/a.fla', 'legacy bytes');
  const realRename = fs.rename;
  const realUnlink = fs.unlink;
  let exchanged = false;
  async function replaceOnce(source) {
    if (source !== payload || exchanged) return;
    exchanged = true;
    await realUnlink(source);
    await fs.writeFile(source, 'new edit in a replacement file');
  }
  t.mock.method(fs, 'unlink', async source => {
    await replaceOnce(source);
    return realUnlink(source);
  });
  t.mock.method(fs, 'rename', async (source, destination) => {
    await replaceOnce(source);
    return realRename(source, destination);
  });
  const result = await relocateLibrary(base, drive);
  assert.equal(exchanged, true);
  assert.deepEqual(await json(filename), index);
  assert.equal(await fs.readFile(path.join(result.root, 'assets/a.fla'), 'utf8'), 'legacy bytes');
  const retained = result.retainedFiles.find(file => file.relative !== 'assets' && file.relative !== 'library.json');
  assert.equal(await fs.readFile(path.join(base, retained.relative), 'utf8'), 'new edit in a replacement file');
});

test('a locked file in the old holding area is reclaimed on retry', windowsFixture, async t => {
  const { base, drive, documents } = await fixture(t);
  await put(base, 'library.json', JSON.stringify(index));
  const payload = await put(base, 'assets/a.fla', 'legacy bytes');
  const realUnlink = fs.unlink;
  const inject = t.mock.method(fs, 'unlink', async filename => {
    if (filename.startsWith(path.join(base, '.anshelf-relocation-')) && filename.endsWith('.fla')) {
      throw Object.assign(new Error('file still in use'), { code: 'EBUSY' });
    }
    return realUnlink(filename);
  });
  const first = await relocateLibrary(base, drive);
  assert.equal(first.cleanupPending, true);
  assert.equal(await resolveLibraryRoot(base), first.root);
  const held = first.retainedFiles.find(file => file.originalRelative === path.relative(base, payload));
  const retained = path.join(base, held.relative);
  assert.equal(await fs.readFile(retained, 'utf8'), 'legacy bytes');
  await assert.rejects(relocateLibrary(base, documents), { code: 'CLEANUP_PENDING' });
  inject.mock.restore();
  const second = await relocateLibrary(base, drive);
  assert.equal(second.root, first.root);
  assert.equal(second.cleanupPending, false);
  assert.deepEqual(second.retainedFiles, []);
  await assert.rejects(fs.stat(retained), { code: 'ENOENT' });
});

test('a changed staging tree stays available while retry publishes a separate clean destination', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  const legacy = { ...index, version: 1 };
  await put(base, 'library.json', JSON.stringify(legacy));
  await put(base, 'opened/current.fla', 'saved edit');
  await assert.rejects(relocateLibrary(base, drive, { onProgress(event) {
    if (event.phase === 'verifying') throw new Error('stop before publication');
  } }), /stop before publication/);
  const [staged] = await fs.readdir(drive);
  const stray = await put(path.join(drive, staged), 'opened/external-edit.fla', 'late edit');
  const result = await relocateLibrary(base, drive);
  assert.notEqual(result.root, path.join(drive, staged));
  assert.deepEqual(result.retainedStaging, [path.join(drive, staged)]);
  assert.equal(await fs.readFile(stray, 'utf8'), 'late edit');
  await assert.rejects(fs.lstat(path.join(result.root, 'opened/external-edit.fla')), { code: 'ENOENT' });
  assert.deepEqual(await json(path.join(result.root, 'library.json')), legacy);
});

test('a source change before publication aborts without deleting either version', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  await put(base, 'library.json', JSON.stringify(index));
  const file = await put(base, 'assets/modified.fla', 'edited');
  await assert.rejects(relocateLibrary(base, drive, { async onProgress(event) {
    if (event.phase === 'verifying') await fs.writeFile(file, 'changed while copying');
  } }), /改变/);
  assert.equal(await fs.readFile(file, 'utf8'), 'changed while copying');
  assert.equal(await resolveLibraryRoot(base, { drives: [] }), base);
  const staged = await fs.readdir(drive);
  assert.equal(await fs.readFile(path.join(drive, staged[0], 'assets/modified.fla'), 'utf8'), 'edited');
});

test('relocation refuses junctions, hard links and overlapping directories', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  await put(base, 'library.json', JSON.stringify(index));
  const original = await put(directory, 'originals/外部.fla', 'external');
  const junction = path.join(directory, 'junction');
  await fs.symlink(drive, junction, 'junction');
  t.after(() => fs.unlink(junction).catch(() => {}));
  await assert.rejects(relocateLibrary(base, junction), /链接/);
  await assert.rejects(relocateLibrary(base, base), /重叠/);
  await fs.symlink(path.dirname(original), path.join(base, 'assets'), 'junction');
  await assert.rejects(relocateLibrary(base, drive), /链接/);
  await fs.unlink(path.join(base, 'assets'));
  const hardlink = path.join(base, 'assets', 'hardlink.fla');
  await fs.mkdir(path.dirname(hardlink));
  await fs.link(original, hardlink);
  await assert.rejects(relocateLibrary(base, drive), /安全搬迁文件/);
  assert.equal(await fs.readFile(original, 'utf8'), 'external');
  assert.deepEqual(await fs.readdir(drive), []);
});

test('forged pointers and junction substitution do not cause fallback or writes', windowsFixture, async t => {
  const { base, directory, documents, drive } = await fixture(t);
  const root = await resolveLibraryRoot(base, { documents, drives: [drive] });
  const pointerFile = path.join(base, 'library-location.json');
  const pointer = await json(pointerFile);
  const unc = ['', '', 'server', 'share', 'library'].join(path.sep);
  for (const pathValue of ['relative', unc, root + path.sep + '..', root + ':hidden', base]) {
    await fs.writeFile(pointerFile, JSON.stringify({ ...pointer, root: pathValue }));
    await assert.rejects(resolveLibraryRoot(base, { drives: [] }));
  }
  await fs.writeFile(pointerFile, JSON.stringify(pointer));
  const substitute = path.join(directory, 'substitute');
  await fs.rename(root, substitute);
  await fs.symlink(substitute, root, 'junction');
  await assert.rejects(resolveLibraryRoot(base, { drives: [] }), /链接/);
  assert.deepEqual(await json(pointerFile), pointer);
});

test('insufficient free space prevents staging or pointer publication', windowsFixture, async t => {
  const { base, drive } = await fixture(t);
  await put(base, 'library.json', JSON.stringify(index));
  t.mock.method(fs, 'statfs', async () => ({ bavail: 1n, bsize: 4096n }));
  await assert.rejects(relocateLibrary(base, drive), { code: 'ENOSPC' });
  assert.deepEqual(await fs.readdir(drive), []);
  assert.deepEqual(await fs.readdir(base), ['library.json']);
});

async function backupLink(base, backup, relative, contents = 'edited asset') {
  const alias = await put(backup, relative, contents);
  const source = path.join(base, relative);
  await fs.mkdir(path.dirname(source), { recursive: true });
  await fs.link(alias, source);
  return { source, alias };
}

test('verified backup hardlinks are opt-in and relocate as independent copies', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  const indexContent = JSON.stringify(index);
  await put(base, 'library.json', indexContent);
  const entries = [];
  for (const relative of ['assets/old/角色.fla', 'previews/封面.png']) {
    entries.push({ relative, ...await backupLink(base, backup, relative, `edited ${relative}`) });
  }
  await assert.rejects(relocateLibrary(base, drive), /安全搬迁文件/);
  assert.deepEqual(await fs.readdir(drive), []);
  const identities = await Promise.all(entries.map(({ alias }) => fs.stat(alias, { bigint: true })));
  const result = await relocateLibrary(base, drive, { verifiedBackupRoot: backup });
  assert.equal(await resolveLibraryRoot(base), result.root);
  assert.deepEqual(result.retainedFiles, []);
  assert.equal(result.cleanupPending, false);
  assert.equal(result.reclaimedFiles, 3);
  assert.equal(result.reclaimedBytes, Buffer.byteLength(indexContent));
  for (const [i, { relative, source, alias }] of entries.entries()) {
    const target = path.join(result.root, relative);
    await assert.rejects(fs.lstat(source), { code: 'ENOENT' });
    assert.equal(await fs.readFile(alias, 'utf8'), `edited ${relative}`);
    assert.equal(await fs.readFile(target, 'utf8'), `edited ${relative}`);
    const saved = await fs.stat(alias, { bigint: true });
    const copy = await fs.stat(target, { bigint: true });
    assert.equal(saved.nlink, 1n);
    assert.equal(saved.dev, identities[i].dev);
    assert.equal(saved.ino, identities[i].ino);
    assert.equal(copy.nlink, 1n);
    assert.notDeepEqual([copy.dev, copy.ino], [saved.dev, saved.ino]);
  }
});

test('a renamed FLA can have an older verified hash-name backup link', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  await put(base, 'library.json', JSON.stringify(index));
  const relative = 'assets/0b3a78f6-cc76-4041-8715-ac149a0c5553/角色.fla';
  const { source, alias } = await backupLink(base, backup, relative, 'original bytes');
  const hash = require('node:crypto').createHash('sha256').update('original bytes').digest('hex');
  const wrong = path.join(backup, 'assets', '0'.repeat(64) + '.fla');
  const correct = path.join(backup, 'assets', hash + '.fla');
  await fs.rename(alias, wrong);
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot:backup }));
  assert.equal(await fs.readFile(source, 'utf8'), 'original bytes');
  await fs.rename(wrong, correct);
  const result = await relocateLibrary(base, drive, { verifiedBackupRoot:backup });
  assert.equal(result.retainedFiles.length, 0);
  assert.equal(await fs.readFile(correct, 'utf8'), 'original bytes');
  assert.equal((await fs.stat(correct)).nlink, 1);
  assert.equal((await fs.stat(path.join(result.root, relative))).nlink, 1);
});

test('the opt-in rejects other aliases, extra links, unrelated copies and hardlinks outside assets or previews', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  await put(base, 'library.json', JSON.stringify(index));
  const { source, alias } = await backupLink(base, backup, 'assets/a.fla');
  const other = path.join(directory, 'other.fla');
  await fs.link(source, other);
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: backup }), /安全搬迁文件/);
  await fs.unlink(alias);
  await put(backup, 'assets/a.fla', 'edited asset');
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: backup }), /硬链接/);
  await fs.unlink(source);
  await backupLink(base, backup, 'opened/a.fla');
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: backup }), /安全搬迁文件/);
  assert.equal(await fs.readFile(other, 'utf8'), 'edited asset');
  assert.equal(await fs.readFile(alias, 'utf8'), 'edited asset');
  assert.deepEqual(await fs.readdir(drive), []);
});

test('verified backup paths must be disjoint and their matching entries cannot traverse junctions', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  await put(base, 'library.json', JSON.stringify(index));
  await backupLink(base, backup, 'assets/a.fla');
  for (const root of [base, drive, directory]) {
    await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: root }), /重叠/);
  }
  const junction = path.join(directory, 'junction');
  await fs.symlink(backup, junction, 'junction');
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: junction }), /链接/);
  const movedAssets = path.join(directory, 'backup-assets');
  await fs.rename(path.join(backup, 'assets'), movedAssets);
  await fs.symlink(movedAssets, path.join(backup, 'assets'), 'junction');
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: backup }), /链接/);
  assert.deepEqual(await fs.readdir(drive), []);
});

test('a destination hardlink introduced during verification blocks pointer publication', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  await put(base, 'library.json', JSON.stringify(index));
  const { source, alias } = await backupLink(base, backup, 'assets/a.fla');
  const duplicate = path.join(directory, 'destination-alias.fla');
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: backup, async onProgress(event) {
    if (event.phase !== 'verifying') return;
    const [staged] = await fs.readdir(drive);
    await fs.link(path.join(drive, staged, 'assets', 'a.fla'), duplicate);
  } }), /目标文件在发布前发生改变/);
  assert.equal(await resolveLibraryRoot(base), base);
  for (const filename of [source, alias, duplicate]) assert.equal(await fs.readFile(filename, 'utf8'), 'edited asset');
});

test('resuming a staged hardlink copy requires the same backup authorization', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  await put(base, 'library.json', JSON.stringify(index));
  const { source, alias } = await backupLink(base, backup, 'assets/a.fla');
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: backup, onProgress(event) {
    if (event.phase === 'verifying') throw new Error('stop before publication');
  } }), /stop before publication/);
  await assert.rejects(relocateLibrary(base, drive), /verifiedBackupRoot/);
  assert.equal(await resolveLibraryRoot(base), base);
  assert.equal(await fs.readFile(source, 'utf8'), 'edited asset');
  const [staged] = await fs.readdir(drive);
  const result = await relocateLibrary(base, drive, { verifiedBackupRoot: backup });
  assert.equal(result.root, path.join(drive, staged));
  assert.equal(result.cleanupPending, false);
  assert.equal(await fs.readFile(alias, 'utf8'), 'edited asset');
});

test('a verified alias replaced after publication leaves the old source and its alternate alias intact', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  await put(base, 'library.json', JSON.stringify(index));
  const { source, alias } = await backupLink(base, backup, 'assets/a.fla');
  const other = path.join(directory, 'other.fla');
  const result = await relocateLibrary(base, drive, { verifiedBackupRoot: backup, async onProgress(event) {
    if (event.phase !== 'cleaning' || event.done !== 0) return;
    await fs.unlink(alias);
    await fs.link(source, other);
    await fs.writeFile(alias, 'replacement backup');
  } });
  assert.equal(await resolveLibraryRoot(base), result.root);
  assert.ok(result.retainedFiles.some(file => file.relative === path.join('assets', 'a.fla')));
  assert.equal(await fs.readFile(source, 'utf8'), 'edited asset');
  assert.equal(await fs.readFile(other, 'utf8'), 'edited asset');
  assert.equal(await fs.readFile(alias, 'utf8'), 'replacement backup');
});

test('cleanup checks the backup again after moving an old hardlink into the holding area', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  await put(base, 'library.json', JSON.stringify(index));
  const { source, alias } = await backupLink(base, backup, 'previews/a.png');
  const realRename = fs.rename;
  const other = path.join(directory, 'other.png');
  t.mock.method(fs, 'rename', async (from, to) => {
    await realRename(from, to);
    if (from !== source) return;
    await fs.rename(alias, other);
    await fs.writeFile(alias, 'replacement preview');
  });
  const result = await relocateLibrary(base, drive, { verifiedBackupRoot: backup });
  const held = result.retainedFiles.find(file => file.originalRelative === path.relative(base, source));
  assert.ok(held);
  assert.equal(await fs.readFile(path.join(base, held.relative), 'utf8'), 'edited asset');
  assert.equal(await fs.readFile(other, 'utf8'), 'edited asset');
  assert.equal(await fs.readFile(alias, 'utf8'), 'replacement preview');
});

test('resuming hardlink cleanup requires the same explicit verified backup even for a held file', windowsFixture, async t => {
  const { base, directory, drive } = await fixture(t);
  const backup = path.join(directory, 'private-backup');
  const wrong = path.join(directory, 'wrong-backup');
  await fs.mkdir(wrong);
  await put(base, 'library.json', JSON.stringify(index));
  const { source, alias } = await backupLink(base, backup, 'assets/a.fla');
  const realUnlink = fs.unlink;
  const inject = t.mock.method(fs, 'unlink', async filename => {
    if (filename.startsWith(path.join(base, '.anshelf-relocation-')) && filename.endsWith('.fla')) {
      throw Object.assign(new Error('file still in use'), { code: 'EBUSY' });
    }
    return realUnlink(filename);
  });
  const first = await relocateLibrary(base, drive, { verifiedBackupRoot: backup });
  assert.equal(first.cleanupPending, true);
  const held = first.retainedFiles.find(file => file.originalRelative === path.relative(base, source));
  const retained = path.join(base, held.relative);
  inject.mock.restore();
  await assert.rejects(relocateLibrary(base, drive), /verifiedBackupRoot/);
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: wrong }), /verifiedBackupRoot/);
  const parked = path.join(directory, 'parked-backup');
  await fs.rename(backup, parked);
  await fs.mkdir(backup);
  await fs.rename(path.join(parked, 'assets'), path.join(backup, 'assets'));
  await assert.rejects(relocateLibrary(base, drive, { verifiedBackupRoot: backup }), /verifiedBackupRoot/);
  await fs.rename(path.join(backup, 'assets'), path.join(parked, 'assets'));
  await fs.rmdir(backup);
  await fs.rename(parked, backup);
  assert.equal(await fs.readFile(retained, 'utf8'), 'edited asset');
  const second = await relocateLibrary(base, drive, { verifiedBackupRoot: backup });
  assert.equal(second.root, first.root);
  assert.equal(second.cleanupPending, false);
  assert.deepEqual(second.retainedFiles, []);
  await assert.rejects(fs.stat(retained), { code: 'ENOENT' });
  assert.equal(await fs.readFile(alias, 'utf8'), 'edited asset');
});
