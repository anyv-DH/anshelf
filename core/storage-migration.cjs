/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { atomicJson, insidePath, sha256 } = require('./files.cjs');
const { resolveAssetPath, resolveManagedPath, assertLinkedPath } = require('./bridge.cjs');
const { sourceStamp } = require('./library.cjs');
const { pathKey } = require('./independent-copy.cjs');
const { rejectLinks } = require('./preview-cache.cjs');
const { locateManagedFile } = require('./managed-file-recovery.cjs');

const BATCH = 20;
const versionKey = asset => JSON.stringify([asset.managedPath, asset.linkedPath, asset.sourcePaths,
  asset.hash, asset.pendingCleanup, asset.independentCopy, asset.extension]);

async function stamp(file) {
  await rejectLinks(file);
  const stat = await fs.lstat(file, { bigint:true });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw new Error('仅处理独立的普通文件');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function digest(file) {
  const before = await stamp(file);
  const hash = await sha256(file);
  if (before !== await stamp(file)) throw new Error('文件在核对过程中发生了变化');
  return { file, hash, stamp:before, bytes:Number(before.split(':')[2]) };
}

function linked(asset, file) {
  return { ...asset, linkedPath:file, sourcePaths:[file], managedPath:null };
}

function archiveReferences(state, root) {
  const references = new Map();
  for (const group of state.history) {
    for (const change of group) {
      if (change.collection !== 'assets' || !change.before?.managedPath || change.after != null) continue;
      const key = pathKey(insidePath(root, change.before.managedPath));
      if (!references.has(key)) references.set(key, []);
      references.get(key).push(change.before);
    }
  }
  const active = new Set();
  for (const asset of state.assets) {
    const relative = asset.managedPath || asset.pendingCleanup;
    if (!relative) continue;
    const key = pathKey(insidePath(root, relative));
    if (active.has(key)) references.set(key, [null]);
    active.add(key);
  }
  return references;
}

// Undo can follow the new path only if every removed card describes this same file.
function matchingHistory(records, asset, file, hash) {
  return records.every(record => record && !record.independentCopy && !record.linkedPath
    && !record.pendingCleanup && record.hash === hash && record.kind === asset.kind
    && record.extension === asset.extension && record.sourcePaths?.length === 1
    && pathKey(record.sourcePaths[0]) === pathKey(file));
}

function ownedFile(root, asset, relative) {
  const parts = relative.split(/[\\/]/);
  const oldHashName = parts.length === 2 && /^[a-f0-9]{64}\.[a-z0-9]+$/i.test(parts[1]);
  const named = parts.length === 3 && parts[1] === asset.id && /^[\w-]+$/.test(asset.id);
  if (parts[0] !== 'assets' || (!oldHashName && !named) || relative.includes(':')
    || path.extname(relative).toLowerCase() !== asset.extension) throw new Error('未识别的旧库文件');
  return insidePath(root, relative);
}

async function inspect(root, asset, references) {
  const relative = asset.pendingCleanup || asset.managedPath;
  if (asset.independentCopy) return { status:'independent' };
  if (!relative) return { status:'linked' };
  const managed = ownedFile(root, asset, relative);
  const history = references.get(pathKey(managed)) || [];
  const sources = asset.linkedPath ? [asset.linkedPath] : asset.sourcePaths;
  if (sources.length !== 1) return { status:sources.length ? 'multiple' : 'missingSource' };
  const source = sources[0];
  const candidate = linked(asset, source);
  assertLinkedPath(root, candidate);
  try { await fs.lstat(source); }
  catch (error) {
    if (error.code === 'ENOENT') return { status:'missingSource' };
    throw error;
  }
  const original = resolveAssetPath(root, candidate);
  try { await fs.lstat(managed); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (history.length) return { status:'protected' };
    if (asset.pendingCleanup) return { status:'completed', original };
    // Prior releases may have saved a newer FLA under the card's own ID.
    if (asset.kind === 'fla') {
      try {
        await locateManagedFile(root, asset);
        return { status:'protected' };
      } catch (failure) {
        if (failure.message !== '素材路径对应的文件不存在') throw failure;
      }
    }
    const current = await digest(original);
    return { status:current.hash === asset.hash ? 'recoverable' : 'missingManaged', current };
  }
  const disk = resolveManagedPath(root, relative, 'assets');
  const stored = await digest(disk);
  const current = await digest(original);
  const status = stored.hash === current.hash ? 'identical' : 'different';
  if (history.length && (status !== 'identical' || !matchingHistory(history, asset, original, current.hash))) {
    return { status:'protected' };
  }
  return { status, current, stored, relative, bytes:stored.bytes };
}

async function exportEdit(pair) {
  const { dir, name, ext } = path.parse(pair.current.file);
  for (let i = 1; i <= 1000; i++) {
    const suffix = i === 1 ? '' : ' (' + i + ')';
    const destination = path.join(dir, name.slice(0,160) + ' - 编辑版' + suffix + ext);
    try { await fs.copyFile(pair.stored.file, destination, constants.COPYFILE_EXCL); }
    catch (error) { if (error.code === 'EEXIST') continue; throw error; }
    const result = await digest(destination);
    if (result.hash !== pair.stored.hash) throw new Error('导出的编辑版校验失败，旧文件已保留');
    return result;
  }
  throw new Error('同名编辑版过多，请整理后重试');
}

// Called only after the native confirmation explicitly lists the affected paths.
// The original remains next to the new version. Never destroy an old version
// when replacing a file, even if the process exits in the middle of the swap.
async function putEditAtOriginal(pair) {
  const { dir, name, ext } = path.parse(pair.current.file);
  const backup = path.join(dir, name.slice(0,150) + ' - 迁移前原件 ' + randomUUID() + ext);
  const staged = path.join(dir, '.anshelf-' + randomUUID() + '.tmp');
  await fs.copyFile(pair.current.file, backup, constants.COPYFILE_EXCL);
  if ((await digest(backup)).hash !== pair.current.hash) throw new Error('迁移前原件校验失败');
  await fs.copyFile(pair.stored.file, staged, constants.COPYFILE_EXCL);
  if ((await digest(staged)).hash !== pair.stored.hash
    || await stamp(pair.stored.file) !== pair.stored.stamp || await stamp(pair.current.file) !== pair.current.stamp) {
    throw new Error('核对后文件发生变化，已保留各个版本');
  }
  await fs.rename(staged, pair.current.file);
  const result = await digest(pair.current.file);
  if (result.hash !== pair.stored.hash) throw new Error('写回后校验失败，已保留迁移前原件');
  return result;
}

function createMigration(library, { recycle, onProgress = () => {}, busy = () => false } = {}) {
  const root = library.root;
  let paused = false, stopped = false, active = false;
  let items = [];
  let opened = [];
  const recoveries = new Map();
  const progressFile = path.join(root, 'storage-progress.json');

  async function checkpoint(phase, done, total, changed = 0) {
    if (stopped) throw new Error('整理已停止');
    while (paused && !stopped) await delay(150);
    if (stopped) throw new Error('整理已停止');
    onProgress({ phase, done, total, changed });
    if (done % BATCH === 0) await delay(busy() ? 180 : 5);
  }

  async function exclusive(run) {
    if (active) throw new Error('已有整理任务正在运行');
    active = true;
    paused = false;
    try { return await run(); }
    finally { active = false; }
  }

  async function scanOpened(scanned) {
    recoveries.clear();
    const missing = new Map();
    for (const item of scanned) {
      if (item.status === 'missingManaged') missing.set(library.getAsset(item.id)?.hash, item);
    }
    const folder = path.join(root, 'opened');
    await rejectLinks(folder);
    const children = await fs.readdir(folder, { withFileTypes:true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const candidates = [];
    for (const child of children) {
      if (child.isFile() && /^[a-f0-9-]{36}\.fla$/i.test(child.name)) candidates.push(child.name);
      if (!child.isDirectory() || !/^[a-f0-9-]{36}$/i.test(child.name)) continue;
      const directory = path.join(folder, child.name);
      await rejectLinks(directory);
      for (const entry of await fs.readdir(directory, { withFileTypes:true })) {
        if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.fla') candidates.push(path.join(child.name, entry.name));
      }
    }
    const known = new Map();
    for (const asset of library.state.assets) {
      if (asset.linkedPath && asset.kind === 'fla') known.set(asset.hash, asset);
    }
    const matches = [];
    if (!known.size && !missing.size) return matches;
    for (const [index, file] of candidates.entries()) {
      await checkpoint('opened', index, candidates.length);
      try {
        const stored = await digest(resolveManagedPath(root, path.join('opened', file), 'opened'));
        const lost = missing.get(stored.hash);
        if (lost) {
          lost.status = 'restore';
          recoveries.set(lost.id, stored);
          continue;
        }
        const asset = known.get(stored.hash);
        if (!asset) continue;
        const current = await digest(resolveAssetPath(root, asset));
        if (current.hash === stored.hash) matches.push({ id:asset.id, stored, current });
      } catch { /* Unidentified edits and inaccessible files stay in place. */ }
    }
    return matches;
  }

  async function restoreMissing() {
    const result = { restored:0, failed:[] };
    for (const item of items.filter(entry => entry.status === 'restore')) {
      try {
        const stored = recoveries.get(item.id);
        const asset = library.getAsset(item.id);
        if (!stored || !asset || versionKey(asset) !== item.version || asset.hash !== stored.hash
          || asset.kind !== 'fla' || resolveManagedPath(root, stored.file, 'opened') !== stored.file
          || await stamp(stored.file) !== stored.stamp || (await digest(stored.file)).hash !== asset.hash) {
          throw new Error('工作副本或素材记录已更改，请重新扫描');
        }
        const destination = ownedFile(root, asset, asset.managedPath);
        await rejectLinks(destination);
        await fs.mkdir(path.dirname(destination), { recursive:true });
        await rejectLinks(destination);
        await fs.copyFile(stored.file, destination, constants.COPYFILE_EXCL);
        if ((await digest(destination)).hash !== asset.hash) throw new Error('恢复校验失败，工作副本已保留');
        result.restored++;
      } catch (error) { result.failed.push({ id:item.id, message:error.message }); }
    }
    return result;
  }

  async function cleanOpened() {
    const result = { linked:0, recycled:0, bytes:0, failed:[] };
    for (const [index, { id, stored, current }] of opened.entries()) {
      await checkpoint('recycle',index,opened.length);
      try {
        const asset = library.getAsset(id);
        if (!asset?.linkedPath || resolveAssetPath(root, asset) !== current.file
          || resolveManagedPath(root, stored.file, 'opened') !== stored.file
          || (await digest(current.file)).hash !== stored.hash
          || (await digest(stored.file)).hash !== stored.hash) throw new Error('工作副本已发生变化');
        await recycle(stored.file);
        result.recycled++;
        result.bytes += stored.bytes;
      } catch (error) { result.failed.push({ id, message:error.message }); }
    }
    return result;
  }

  async function scan() {
    return exclusive(async () => {
      const assets = library.state.assets.filter(a => a.managedPath || a.pendingCleanup);
      const refs = archiveReferences(library.state, root);
      const scanned = [];
      for (const asset of assets) {
        await checkpoint('scan', scanned.length, assets.length);
        let info;
        try { info = await inspect(root, asset, refs); }
        catch (error) { info = { status:'protected', error:error.message }; }
        scanned.push({ id:asset.id, name:asset.name, status:info.status, bytes:info.bytes || 0,
          source:asset.linkedPath || asset.sourcePaths[0], version:versionKey(asset),
          oldHash:info.stored?.hash, sourceHash:info.current?.hash, error:info.error });
      }
      items = scanned;
      opened = await scanOpened(scanned);
      return { items:scanned, opened:opened.map(({id, stored}) => ({ id, bytes:stored.bytes })) };
    });
  }

  async function backupIndex() {
    const directory = path.join(root, 'recovery');
    await rejectLinks(directory);
    await fs.mkdir(directory, { recursive:true });
    await atomicJson(path.join(directory, 'before-migration-' + randomUUID() + '.json'), library.state);
  }

  async function apply(mode, ids) {
    if (mode === 'restore') return exclusive(restoreMissing);
    if (mode === 'opened') return exclusive(cleanOpened);
    if (!['identical','keepBoth','writeBack'].includes(mode)) throw new Error('请选择迁移方式');
    if (typeof recycle !== 'function') throw new Error('系统回收站不可用');
    const selected = ids ? new Set(ids) : null;
    const wanted = mode === 'identical' ? ['identical','recoverable','completed'] : ['different'];
    const todo = items.filter(item => wanted.includes(item.status) && (!selected || selected.has(item.id)));
    return exclusive(async () => {
      if (todo.length) await backupIndex();
      const result = { linked:0, recycled:0, bytes:0, failed:[], pending:0 };
      const reject = (id, error) => result.failed.push({ id, message:error.message });
      for (let offset = 0; offset < todo.length; offset += BATCH) {
        const batch = todo.slice(offset, offset + BATCH);
        const ready = [];
        const refs = archiveReferences(library.state, root);
        for (const item of batch) {
          await checkpoint('apply', offset + ready.length, todo.length, result.linked);
          try {
            const asset = library.getAsset(item.id);
            if (!asset || item.version !== versionKey(asset)) throw new Error('素材记录已更新，请重新扫描');
            const pair = await inspect(root, asset, refs);
            if (pair.status !== item.status || pair.current?.hash !== item.sourceHash || pair.stored?.hash !== item.oldHash) {
              throw new Error('文件已变化，请重新扫描');
            }
            ready.push({ item, pair });
          } catch (error) { reject(item.id, error); }
        }
        if (!ready.length) continue;
        const committed = await library.change(async state => {
          const entries = [];
          const references = archiveReferences(state, root);
          const byId = new Map(state.assets.map(asset => [asset.id, asset]));
          const inUse = new Set(state.assets.filter(a => a.linkedPath).map(a => pathKey(a.linkedPath)));
          for (const { item, pair } of ready) {
            const asset = byId.get(item.id);
            try {
              if (!asset || versionKey(asset) !== item.version) throw new Error('素材记录已改变');
              if (pair.status === 'completed') { delete asset.pendingCleanup; continue; }
              if (await stamp(pair.current.file) !== pair.current.stamp
                || (pair.stored && await stamp(pair.stored.file) !== pair.stored.stamp)) throw new Error('文件已经变化');
              const history = pair.stored ? references.get(pathKey(pair.stored.file)) || [] : [];
              if (history.length && (pair.status !== 'identical'
                || !matchingHistory(history, asset, pair.current.file, pair.current.hash))) {
                throw new Error('撤销记录仍需要该文件');
              }
              if (pair.status === 'different') {
                if (asset.pendingCleanup) throw new Error('关联后的文件有新修改，保留旧版本待核对');
                if (mode === 'writeBack') {
                  const key = pathKey(pair.current.file);
                  if (state.assets.some(other => other.id !== asset.id && other.sourcePaths.some(file => pathKey(file) === key))) {
                    throw new Error('另一张卡片也在使用这个原文件，请保留两份');
                  }
                  pair.current = await putEditAtOriginal(pair);
                } else pair.current = await exportEdit(pair);
              }
              if (!asset.linkedPath && inUse.has(pathKey(pair.current.file))) throw new Error('此路径已有独立的素材记录');
              inUse.add(pathKey(pair.current.file));
              const currentStamp = sourceStamp(await fs.lstat(pair.current.file));
              Object.assign(asset, linked(asset, pair.current.file), { hash:pair.current.hash, sourceStamp:currentStamp });
              for (const record of history) Object.assign(record, linked(record, pair.current.file), { sourceStamp:currentStamp });
              if (pair.stored) asset.pendingCleanup = pair.relative;
              if (asset.kind === 'image' && /-image-[\w-]+\.\w+$/i.test(asset.previewPath || '')) {
                Object.assign(asset, { previewPath:null, previewOrigin:'source', previewRevision:randomUUID() });
              }
              entries.push({ id:asset.id, pair });
            } catch (error) { reject(item.id, error); }
          }
          return entries;
        }, false, { previewRestore:true });
        result.linked += committed.length;
        const cleared = new Set();
        const protectedAfterCommit = archiveReferences(library.state, root);
        for (const { id, pair } of committed) {
          if (!pair.stored) continue;
          try {
            await checkpoint('recycle', offset + cleared.size, todo.length, result.linked);
            const asset = library.getAsset(id);
            if (!asset || asset.pendingCleanup !== pair.relative || asset.linkedPath !== pair.current.file
              || resolveAssetPath(root, asset) !== pair.current.file
              || resolveManagedPath(root, pair.relative, 'assets') !== pair.stored.file
              || await stamp(pair.current.file) !== pair.current.stamp || await stamp(pair.stored.file) !== pair.stored.stamp
              || pair.current.hash !== pair.stored.hash || protectedAfterCommit.get(pathKey(pair.stored.file))?.length) {
              throw new Error('文件状态已变化，旧文件已保留');
            }
            await recycle(pair.stored.file);
            cleared.add(id);
            result.recycled++;
            result.bytes += pair.stored.bytes;
          } catch (error) { reject(id, error); result.pending++; }
        }
        if (cleared.size) await library.change(state => {
          for (const asset of state.assets) if (cleared.has(asset.id)) delete asset.pendingCleanup;
        }, false);
        await atomicJson(progressFile, { version:1, mode, done:offset + batch.length, total:todo.length });
      }
      if (todo.length) await fs.rm(progressFile, { force:true });
      return result;
    });
  }

  return { scan, apply, pause(value) { paused = value; }, close() { stopped = true; } };
}

module.exports = { createMigration };
