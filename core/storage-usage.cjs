/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { insidePath } = require('./files.cjs');
const { pathKey } = require('./independent-copy.cjs');
const { IMAGE_EXTENSIONS, PREVIEW_RETENTION_MS, rejectLinks } = require('./preview-cache.cjs');

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const RENDER_NAME = new RegExp(`^([\\w-]{1,100})-${UUID}\\.(?:png|gif)$`, 'i');
const UUID_NAME = new RegExp(`^${UUID}$`, 'i');
const LEGACY_RENDER_NAME = new RegExp(`^${UUID}\\.(?:png|gif)$`, 'i');
const CONVERSION_NAME = /^([0-9a-f]{64})-an-([0-9a-f]{64})\.png$/;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const MAX_CONVERSION_BYTES = 100 * 1024 * 1024;
const runningScans = new WeakMap();

function isWithin(directory, file) {
  const relative = path.relative(directory, file);
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function relativeKey(root, relative) {
  try { return pathKey(insidePath(root, relative)); }
  catch { return null; }
}

function* referencedAssets(state) {
  yield* state.assets;
  for (const group of state.history) {
    for (const change of group) {
      if (change.collection === 'assets' && change.before) yield change.before;
    }
  }
}

function previewReferences(root, state, now) {
  const directPaths = new Set(), sourcePaths = new Set();
  const assetIds = new Set(), pendingIds = new Set(), imageHashes = new Set();
  const rendered = new Set(), retired = new Set();
  for (const asset of referencedAssets(state)) {
    if (asset.kind === 'image' && ['.gif', '.webp'].includes(asset.extension)) imageHashes.add(asset.hash);
    for (const value of [asset.managedPath, asset.pendingCleanup, asset.previewPath, asset.previewPosterPath]) {
      const key = relativeKey(root, value);
      if (key) directPaths.add(key);
    }
    for (const value of [asset.linkedPath, ...(asset.sourcePaths || [])]) {
      if (typeof value === 'string' && path.isAbsolute(value) && isWithin(root, value)) sourcePaths.add(pathKey(value));
    }
  }
  const protectedPaths = new Set([...directPaths, ...sourcePaths]);
  for (const asset of state.assets) {
    assetIds.add(asset.id);
    if (asset.previewStatus === 'pending') pendingIds.add(asset.id);
  }
  for (const item of state.previewHistory || []) {
    for (const relative of [item.preview.previewPath, item.preview.previewPosterPath]) {
      const key = relativeKey(root, relative);
      if (!key) continue;
      if (item.expiresAt > now || item.preview.previewOrigin === 'custom' || item.preview.previewOrigin === 'sidecar') {
        protectedPaths.add(key);
      } else if (item.preview.previewOrigin === 'rendered') rendered.add(key);
    }
  }
  for (const item of state.retiredPreviews || []) {
    const key = relativeKey(root, item.path);
    if (item.deleteAfter > now) protectedPaths.add(key);
    else retired.add(key);
  }
  return { directPaths, protectedPaths, rendered, retired, assetIds, pendingIds, imageHashes };
}

async function* walk(directory, checkpoint) {
  const handle = await fs.opendir(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!handle) return;
  for await (const entry of handle) {
    await checkpoint();
    if (!entry.isFile() && !entry.isDirectory()) continue;
    const file = path.join(directory, entry.name);
    try {
      const stat = await fs.lstat(file, { bigint: true });
      if (stat.isSymbolicLink() || pathKey(await fs.realpath(file)) !== pathKey(file)) continue;
      if (stat.isDirectory()) yield* walk(file, checkpoint);
      else if (stat.isFile()) yield { file, stat };
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
  }
}

async function* entries(directory, checkpoint) {
  try {
    await rejectLinks(directory);
    if (pathKey(await fs.realpath(directory)) === pathKey(directory)) yield* walk(directory, checkpoint);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR' && error.message !== '预览图片路径包含链接') throw error;
  }
}

function scanCheckpoint() {
  let scanned = 0;
  return async () => {
    if (++scanned % 32 === 0) await delay(5);
  };
}

function canRecycle(root, folder, file, stat, references, now) {
  if (stat.nlink !== 1n || Number(stat.mtimeMs) > now - PREVIEW_RETENTION_MS
    || pathKey(path.dirname(file)) !== pathKey(path.join(root, folder))) return false;
  const { protectedPaths, rendered, retired, assetIds, pendingIds } = references;
  const name = path.basename(file);
  const key = pathKey(file);
  if (protectedPaths.has(key)) return false;
  if (folder === 'assets') {
    const match = CONVERSION_NAME.exec(name);
    // These images may still start a native drag or an AN import using this
    // deterministic cache name, even when there is no pending bridge request.
    return !!match && !references.imageHashes.has(match[1]) && stat.size >= 24n && Number(stat.size) <= MAX_CONVERSION_BYTES;
  }
  // Migrated source-image previews use the library's existing retirement workflow.
  if (!IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase())
    || /^custom-|-copy-|-image-|-sidecar-|-poster-/i.test(name)) return false;
  const match = RENDER_NAME.exec(name);
  if (match && pendingIds.has(match[1]) && !retired.has(key)) return false;
  if (rendered.has(key) || (retired.has(key) && LEGACY_RENDER_NAME.test(name))) return true;
  return !!match && (UUID_NAME.test(match[1]) || assetIds.has(match[1]));
}

async function conversionMatches(file, original) {
  // Unlike the preview directory, assets may contain irreplaceable edits.
  // Only the exact PNG bytes named by the conversion writer qualify here.
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(await handle.stat({ bigint: true }), original)) return false;
    const digest = createHash('sha256');
    let bytes = 0;
    const stream = handle.createReadStream({ highWaterMark: 256 * 1024, autoClose: false });
    for await (const chunk of stream) {
      if (!bytes && !chunk.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
      bytes += chunk.length;
      if (bytes > MAX_CONVERSION_BYTES) return false;
      digest.update(chunk);
      if (bytes % (4 * 1024 * 1024) === 0) await delay(5);
    }
    return bytes >= 24 && digest.digest('hex') === CONVERSION_NAME.exec(path.basename(file))[2];
  } finally {
    await handle.close();
  }
}

async function conversionIsFree(root, file) {
  const pending = path.join(root, 'bridge', 'pending.json');
  try {
    await rejectLinks(pending);
    const stat = await fs.lstat(pending);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) return false;
    const request = JSON.parse(await fs.readFile(pending, 'utf8'));
    // AN can still be reading the source after the request's delivery window.
    return typeof request?.asset?.sourcePath === 'string' && pathKey(request.asset.sourcePath) !== pathKey(file);
  } catch (error) {
    return error.code === 'ENOENT';
  }
}

async function recyclableBytes(root, folder, file, stat, references, now) {
  if (!canRecycle(root, folder, file, stat, references, now)) return 0;
  if (folder === 'assets') {
    if (!await conversionIsFree(root, file) || !await conversionMatches(file, stat) || !await unchangedFile(file, stat)) return 0;
  }
  return Number(stat.size);
}

async function measureUsage(library) {
  const root = path.resolve(library.root);
  const now = Date.now();
  const refs = previewReferences(root, library.state, now);
  // Reclaimable and other are subsets of the folder totals, not extra usage.
  const usage = { assets: 0, opened: 0, previews: 0, reclaimable: 0, otherCount: 0, otherBytes: 0 };
  const checkpoint = scanCheckpoint();
  for (const folder of ['assets', 'opened', 'previews']) {
    for await (const { file, stat } of entries(path.join(root, folder), checkpoint)) {
      const bytes = Number(stat.size);
      usage[folder] += bytes;
      if (folder === 'assets' && !refs.directPaths.has(pathKey(file))) {
        usage.otherCount++;
        usage.otherBytes += bytes;
      }
      if (folder !== 'opened') {
        try { usage.reclaimable += await recyclableBytes(root, folder, file, stat, refs, now); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
  }
  return usage;
}

async function storageUsage(library) {
  if (runningScans.has(library)) return runningScans.get(library);
  const scan = measureUsage(library);
  runningScans.set(library, scan);
  try { return await scan; }
  finally { runningScans.delete(library); }
}

function withLibraryQueue(library, operation) {
  // Share the mutation queue without cloning or rewriting the index for each file.
  const pending = library.queue.then(operation);
  library.queue = pending.catch(() => {});
  return pending;
}

async function unchangedFile(file, original) {
  await rejectLinks(file);
  if (pathKey(await fs.realpath(file)) !== pathKey(file)) return null;
  const stat = await fs.lstat(file, { bigint: true });
  return sameFile(stat, original) ? stat : null;
}

function sameFile(stat, original) {
  return stat.isFile() && stat.nlink === 1n && stat.dev === original.dev && stat.ino === original.ino
    && stat.size === original.size && stat.mtimeNs === original.mtimeNs && stat.ctimeNs === original.ctimeNs;
}

async function clearPreviewCache(library, { recycle } = {}) {
  if (typeof recycle !== 'function') throw new Error('系统回收站不可用');
  const root = path.resolve(library.root);
  const now = Date.now();
  const result = { count: 0, bytes: 0, failed: [] };
  const checkpoint = scanCheckpoint();
  let previousState, refs;
  function references() {
    if (previousState !== library.state) {
      previousState = library.state;
      refs = previewReferences(root, previousState, now);
    }
    return refs;
  }
  for (const folder of ['previews', 'assets']) {
    for await (const { file, stat } of entries(path.join(root, folder), checkpoint)) {
      if (!canRecycle(root, folder, file, stat, references(), now)) continue;
      try {
        if (folder === 'assets' && (!await conversionIsFree(root, file) || !await conversionMatches(file, stat))) continue;
        await withLibraryQueue(library, async () => {
          if (folder === 'assets' && !await conversionIsFree(root, file)) return;
          const current = await unchangedFile(file, stat);
          if (!current || !canRecycle(root, folder, file, current, references(), now)) return;
          await recycle(file);
          result.count++;
          result.bytes += Number(current.size);
        });
      } catch (error) {
        if (error.code !== 'ENOENT') result.failed.push({ path: path.relative(root, file), error: error.message });
      }
    }
  }
  return result;
}

module.exports = { storageUsage, clearPreviewCache };
