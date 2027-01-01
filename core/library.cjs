/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { insidePath, atomicJson, sha256, findSidecar, copySidecar, scanFla } = require('./files.cjs');
const { PREVIEW_RESOLUTIONS, normalizePreviewResolution } = require('./preview-resolution.cjs');
const { normalizeCategoryScopes, validateCategoryScopes, resolveCategoryScope, assertCategoryMoveScope, assignmentCategoryScope } = require('./category-scope.cjs');
const { locateManagedFile } = require('./managed-file-recovery.cjs');
const { resolveManagedPath, resolveAssetPath, assertLinkedPath } = require('./bridge.cjs');
const { copyName, assetFile, pathKey, samePath } = require('./independent-copy.cjs');
const { documentImportOptions } = require('./document-import-options.cjs');
const { copyCustomPreview, checkImage } = require('./custom-preview.cjs');
const { rejectLinks, retireReplacedPreviews, retireUnusedPreview, validateRetiredPreviews, nextPreviewCleanupAt, cleanRetiredPreviews } = require('./preview-cache.cjs');
const { validateTaxonomy, ensureTaxonomy, assertCategoryEditable } = require('./library-taxonomy.cjs');
const sceneGroups = require('./scene-groups.cjs');
const folderImageGroups = require('./folder-image-groups.cjs');

const LIKE_DURATION_MS = 24 * 60 * 60 * 1000;
const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.flac'];
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const EDITABLE_FIELDS = new Set(['name', 'tags', 'favorite', 'categoryId', 'liked']);
const PREVIEW_FIELDS = new Set(['previewPath', 'previewPosterPath', 'previewStatus', 'previewError', 'width', 'height', 'frames', 'frameRate', 'scene', 'frame', 'previewOrigin', 'previewFormat', 'previewAnimated', 'previewFrameCount', 'previewDurationMs', 'previewWarning']);
const clone = (value) => structuredClone(value);

function assetCategoryIds(asset) {
  return [...new Set([asset.categoryId, ...(asset.categoryIds || [])].filter(Boolean))];
}

function setAssetCategories(asset, ids) {
  asset.categoryIds = [...new Set(ids)];
  asset.categoryId = asset.categoryIds[0] || null;
}

function checkAssetCategory(state, asset, id) {
  checkCategory(state, id);
  const scope = assignmentCategoryScope(state.categories, id);
  if (scope !== 'all' && scope !== (asset.assetType || 'ordinary')) throw new Error('素材类型与分类类型不匹配');
}

function isLiked(asset, now = Date.now()) {
  const likedAt = typeof asset?.likedAt === 'string' ? Date.parse(asset.likedAt) : NaN;
  return Number.isFinite(likedAt) && likedAt <= now && now - likedAt < LIKE_DURATION_MS;
}

function sourceStamp(stat) {
  return [stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

function updateLinkedContent(asset, hash) {
  delete asset.sourceMissing;
  if (asset.hash === hash) return;
  asset.hash = hash;
  asset.previewRevision = randomUUID();
  if (asset.kind !== 'fla' || ['custom','sidecar'].includes(asset.previewOrigin)) return;
  Object.assign(asset, {
    previewPath: null, previewPosterPath: null, previewStatus: 'pending', previewError: null,
    previewOrigin: null, previewFormat: null, previewAnimated: false, previewWarning: null,
    previewFrameCount: null, previewDurationMs: null, width: null, height: null, frames: null,
    frameRate: null, scene: null, frame: null
  });
}

function assetSnapshot(asset, now = Date.now()) {
  return { ...asset, likedAt: asset.likedAt ?? null, liked: isLiked(asset, now) };
}

function setLiked(asset, liked, now = Date.now()) {
  if (!liked) asset.likedAt = null;
  else if (!isLiked(asset, now)) asset.likedAt = new Date(now).toISOString();
}

function cleanName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) throw new Error('名称须为 1–200 个字符');
  return value.trim();
}

function findAsset(state, id) {
  const asset = state.assets.find((item) => item.id === id);
  if (!asset) throw new Error('素材不存在');
  return asset;
}

function checkCategory(state, id) {
  if (id !== null && !state.categories.some((category) => category.id === id)) throw new Error('分类不存在');
}

function categoryDescendantIds(categories, id) {
  if (!categories.some(category => category.id === id)) return [];
  const children = new Map();
  for (const category of categories) {
    const parentId = category.parentId ?? null;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(category.id);
  }
  const result = [id];
  const visited = new Set(result);
  for (let i = 0; i < result.length; i++) for (const child of children.get(result[i]) ?? []) {
    if (!visited.has(child)) {
      visited.add(child);
      result.push(child);
    }
  }
  return result;
}

function normalizeState(state) {
  sceneGroups.reconcileSceneGroups(state);
  normalizeCategoryScopes(state.categories);
  for (const category of state.categories) { category.parentId ??= null; category.pinned ??= false; }
  const knownCategories = new Set(state.categories.map(category => category.id));
  for (const asset of state.assets) {
    setAssetCategories(asset, assetCategoryIds(asset).filter(id => knownCategories.has(id)));
    asset.likedAt ??= null; asset.kind ??= 'fla'; asset.assetType ??= 'ordinary';
    asset.extension ??= '.fla'; asset.previewAnimated ??= false;
    asset.previewResolution = normalizePreviewResolution(asset.previewResolution);
    asset.previewFormat ??= asset.previewPath ? path.extname(asset.previewPath).slice(1).toLowerCase() : null;
  }
}

function checkCategoryName(state, name, parentId, exceptId) {
  if (state.categories.some(category => category.id !== exceptId && category.parentId === parentId && category.name === name)) {
    throw new Error('同一父级的分类名称已存在');
  }
}

function historyChanges(before, after) {
  const changes = [];
  for (const collection of ['assets', 'categories', 'sceneGroups']) {
    const oldItems = new Map((before[collection] || []).map((item) => [item.id, item]));
    const newItems = new Map((after[collection] || []).map((item) => [item.id, item]));
    for (const id of new Set([...oldItems.keys(), ...newItems.keys()])) {
      const oldItem = oldItems.get(id);
      const newItem = newItems.get(id);
      if (JSON.stringify(oldItem) === JSON.stringify(newItem)) continue;
      if (!oldItem || !newItem) {
        changes.push({ collection, id, before: oldItem ?? null, after: newItem ?? null,
          index: oldItem ? before[collection].findIndex((item) => item.id === id) : newItems.size });
      } else {
        const previous = {};
        for (const key of new Set([...Object.keys(oldItem), ...Object.keys(newItem)])) {
          if (JSON.stringify(oldItem[key]) !== JSON.stringify(newItem[key])) previous[key] = oldItem[key];
        }
        changes.push({ collection, id, previous });
      }
    }
  }
  return changes;
}

function restoreAssetMetadata(asset, previous) {
  // Legacy history saved whole records. Undo is allowed to restore user edits,
  // never paths, saved-byte hashes or previews changed outside that edit.
  for (const key of ['name', 'tags', 'favorite', 'categoryId', 'categoryIds', 'likedAt']) {
    if (Object.hasOwn(previous, key)) asset[key] = previous[key];
  }
  if (Object.hasOwn(previous, 'categoryId') && !Object.hasOwn(previous, 'categoryIds')) {
    setAssetCategories(asset, previous.categoryId ? [previous.categoryId] : []);
  }
}

function mergeRestoredAsset(existing, restored) {
  setAssetCategories(existing, [...assetCategoryIds(existing), ...assetCategoryIds(restored)]);
  existing.tags = [...new Set([...(existing.tags || []), ...(restored.tags || [])])];
  if (!existing.linkedPath) existing.sourcePaths = [...new Set([...(existing.sourcePaths || []), ...(restored.sourcePaths || [])])];
  existing.favorite = Boolean(existing.favorite || restored.favorite);
  const times = [existing.likedAt, restored.likedAt].filter(value => typeof value === 'string'
    && Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now());
  existing.likedAt = times.sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null;
}

function remapMergedAssetHistory(history, oldId, currentId) {
  for (const changes of history) for (const change of changes) {
    if (change.collection === 'sceneGroups') {
      for (const group of [change.before, change.after, change.previous]) if (group) {
        if (Array.isArray(group.assetIds)) group.assetIds = [...new Set(group.assetIds.map(id => id === oldId ? currentId : id))];
        if (group.coverAssetId === oldId) group.coverAssetId = currentId;
      }
      continue;
    }
    // An old creation must not later delete an independently reimported asset.
    if (change.collection !== 'assets' || change.id !== oldId || change.before === null) continue;
    change.id = currentId;
    if (change.before) change.before.id = currentId;
    if (change.after) change.after.id = currentId;
  }
}

function validateState(state, root) {
  if (![1, 2].includes(state.version) || !Array.isArray(state.assets) || !Array.isArray(state.categories) || !Array.isArray(state.history)) {
    throw new Error('素材库元数据格式无效，请先备份并检查 library.json');
  }
  validateRetiredPreviews(state, root);
  sceneGroups.validateSceneGroups(state);
  for (const asset of state.assets) {
    if (!asset || typeof asset.id !== 'string' || !/^[a-f0-9]{64}$/.test(asset.hash)
      || !Array.isArray(asset.sourcePaths) || !Array.isArray(asset.tags)) throw new Error('素材记录格式无效');
    if (asset.linkedPath != null) assertLinkedPath(root, asset);
    else insidePath(root, asset.managedPath);
    if (asset.previewPath) insidePath(root, asset.previewPath);
    if (asset.previewPosterPath) insidePath(root, asset.previewPosterPath);
    if (asset.kind != null && !['fla', 'audio', 'image'].includes(asset.kind)) throw new Error('无效的素材类型');
    if (asset.assetType != null && !['ordinary', 'effect', 'audio'].includes(asset.assetType)) throw new Error('无效的素材导入类型');
    if (asset.independentCopy != null && typeof asset.independentCopy !== 'boolean') throw new Error('无效的独立副本标志');
    if (asset.kind === 'audio' && (!AUDIO_EXTENSIONS.includes(asset.extension) || asset.assetType !== 'audio')) throw new Error('无效的音频素材记录');
    if (asset.kind === 'image' && (!IMAGE_EXTENSIONS.includes(asset.extension) || asset.assetType !== 'ordinary')) throw new Error('无效的图片素材记录');
    if (asset.categoryIds != null && (!Array.isArray(asset.categoryIds) || asset.categoryIds.some(id => typeof id !== 'string' || !id))) throw new Error('素材分类列表无效');
    normalizePreviewResolution(asset.previewResolution);
  }
  const ids = new Set();
  for (const category of state.categories) {
    if (!category || typeof category.id !== 'string' || !category.id || ids.has(category.id)
      || typeof category.name !== 'string' || !category.name.trim() || category.name.length > 200
      || (category.parentId != null && typeof category.parentId !== 'string')
      || (category.pinned != null && typeof category.pinned !== 'boolean')) throw new Error('分类记录格式无效');
    ids.add(category.id);
  }
  for (const category of state.categories) {
    const ancestors = new Set([category.id]);
    let parentId = category.parentId ?? null;
    while (parentId !== null) {
      if (!ids.has(parentId)) throw new Error('分类父级不存在');
      if (ancestors.has(parentId)) throw new Error('分类父级存在循环');
      ancestors.add(parentId);
      parentId = state.categories.find(item => item.id === parentId).parentId ?? null;
    }
  }
  validateCategoryScopes(state.categories);
  validateTaxonomy(state);
}

class Library {
  static async open(root) {
    if (typeof root !== 'string' || !root.trim()) throw new Error('素材库路径不能为空');
    const absolute = path.resolve(root);
    await fs.mkdir(absolute, { recursive: true });
    await fs.mkdir(path.join(absolute, 'assets'), { recursive: true });
    await fs.mkdir(path.join(absolute, 'previews'), { recursive: true });
    let state, fresh = false;
    try {
      state = JSON.parse(await fs.readFile(path.join(absolute, 'library.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      state = { version: 2, assets: [], categories: [], history: [] };
      fresh = true;
    }
    validateState(state, absolute);
    normalizeState(state);
    if (ensureTaxonomy(state, { fresh })) {
      validateState(state, absolute);
      await atomicJson(path.join(absolute, 'library.json'), state);
    }
    return new Library(absolute, state);
  }

  constructor(root, state) {
    this.root = root;
    this.state = state;
    this.revision = 0;
    this.queue = Promise.resolve();
  }

  snapshot() {
    const now = Date.now();
    return clone({ assets: this.state.assets.map(asset => ({ ...assetSnapshot(asset, now), previewUndoUntil: this.previewUndoUntil(asset.id, now) })), categories: this.state.categories, sceneGroups: this.state.sceneGroups || [] });
  }

  getAsset(id) {
    const asset = this.state.assets.find((item) => item.id === id);
    return asset ? clone({ ...assetSnapshot(asset), previewUndoUntil: this.previewUndoUntil(id) }) : null;
  }

  previewUndoUntil(id, now = Date.now()) {
    return this.state.previewHistory?.findLast(item => item.assetId === id && item.expiresAt > now)?.expiresAt ?? null;
  }

  assetPath(id) {
    const asset = findAsset(this.state, id);
    return asset.linkedPath ? resolveAssetPath(this.root, asset) : insidePath(this.root, asset.managedPath);
  }

  async checkSources(shouldStop = () => false) {
    const updates = new Map();
    for (const asset of this.state.assets) {
      if (shouldStop()) return [];
      if (!asset.linkedPath) continue;
      try {
        const stat = await fs.lstat(asset.linkedPath);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('原文件已失效');
        const stamp = sourceStamp(stat);
        if (asset.sourceStamp === stamp && !asset.sourceMissing) continue;
        const file = resolveAssetPath(this.root, asset);
        const hash = await sha256(file);
        if (sourceStamp(await fs.lstat(file)) === stamp) updates.set(asset.id, { asset, stamp, hash });
      } catch {
        if (!asset.sourceMissing) updates.set(asset.id, { asset, missing:true });
      }
    }
    if (!updates.size || shouldStop()) return [];
    return this.change(state => {
      const pending = [];
      for (const asset of state.assets) {
        const update = updates.get(asset.id);
        if (!update || asset.linkedPath !== update.asset.linkedPath || asset.hash !== update.asset.hash) continue;
        if (update.missing) {
          asset.sourceMissing = true;
          continue;
        }
        updateLinkedContent(asset, update.hash);
        asset.sourceStamp = update.stamp;
        if (asset.previewStatus === 'pending') pending.push(asset);
      }
      return pending;
    }, false);
  }

  async reconcileManagedFile(id, filename = null) {
    const original = findAsset(this.state, id);
    if (original.linkedPath) {
      const file = resolveAssetPath(this.root, original);
      const stamp = sourceStamp(await fs.lstat(file));
      const diskHash = await sha256(file);
      if (stamp !== sourceStamp(await fs.lstat(file))) throw new Error('文件正在保存，请稍后重试');
      const current = findAsset(this.state, id);
      if (current.linkedPath !== file) throw new Error('原文件关联已变更，请重试');
      const contentChanged = current.hash !== diskHash;
      if (contentChanged || current.sourceMissing) {
        await this.change(state => {
          const asset = findAsset(state, id);
          if (asset.linkedPath !== file || asset.hash !== current.hash) throw new Error('素材已更改，请重试');
          updateLinkedContent(asset, diskHash);
          asset.sourceStamp = stamp;
        }, false);
      }
      return { asset: this.getAsset(id), contentChanged, pathChanged: false, recovered: false, diskHash };
    }
    let moved = null;
    let duplicatePath = null;
    let result;
    try {
      result = await this.change(async state => {
        const asset = findAsset(state, id);
        if (asset.kind === 'audio') throw new Error('音频素材不能在 AN 中编辑');
        const location = await locateManagedFile(this.root, asset);
        const current = location.file;
        if (location.recovered) asset.managedPath = location.relative;
        const stat = await fs.lstat(current);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('素材文件不是安全的普通文件');
        const actualHash = await sha256(current);
        let targetRelative = asset.managedPath;
        if (filename !== null) {
          if (typeof filename !== 'string' || filename !== path.basename(filename) || path.extname(filename).toLowerCase() !== '.fla') throw new Error('AN 文件名无效');
          if (typeof asset.id !== 'string' || !/^[\w-]{1,128}$/.test(asset.id)) throw new Error('素材 ID 无法用于安全文件路径');
          targetRelative = path.join('assets', asset.id, filename);
        }

        let pathChanged = location.recovered;
        if (targetRelative !== asset.managedPath) {
          const target = insidePath(this.root, targetRelative);
          const assetsDirectory = path.join(this.root, 'assets');
          const assetsStat = await fs.lstat(assetsDirectory);
          if (!assetsStat.isDirectory() || assetsStat.isSymbolicLink()) throw new Error('素材库文件夹包含链接或路径无效');
          const assetDirectory = path.dirname(target);
          try { await fs.mkdir(assetDirectory); }
          catch (error) { if (error.code !== 'EEXIST') throw error; }
          const directoryStat = await fs.lstat(assetDirectory);
          if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || path.dirname(await fs.realpath(assetDirectory)) !== await fs.realpath(assetsDirectory)) throw new Error('素材工作文件夹包含链接或路径无效');

          try {
            const targetStat = await fs.lstat(target);
            if (!targetStat.isFile() || targetStat.isSymbolicLink()) throw new Error('同名素材文件已存在且内容不一致');
            // Separators, Windows casing and 8.3 aliases may name this same
            // physical file. Canonicalize both with the same implementation;
            // updating its metadata must never schedule its payload for removal.
            const [currentReal, targetReal] = await Promise.all([fs.realpath(current), fs.realpath(target)]);
            if (currentReal !== targetReal) {
              if (await sha256(target) !== actualHash) throw new Error('同名素材文件已存在且内容不一致');
              duplicatePath = current;
            }
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            await fs.rename(current, target);
            moved = { from: current, to: target };
          }
          asset.managedPath = targetRelative;
          pathChanged = true;
        }

        const contentChanged = actualHash !== asset.hash;
        if (contentChanged) {
          Object.assign(asset, {
            hash: actualHash, previewPath: null, previewPosterPath: null,
            previewStatus: 'pending', previewError: null, previewOrigin: null,
            previewFormat: null, previewAnimated: false, previewWarning: null,
            previewFrameCount: null, previewDurationMs: null,
            width: null, height: null, frames: null, frameRate: null,
            scene: null, frame: null, previewRevision: randomUUID()
          });
        }
        return { asset: assetSnapshot(asset), contentChanged, pathChanged, recovered: location.recovered, diskHash: actualHash };
      }, false);
    } catch (error) {
      if (moved) await fs.rename(moved.to, moved.from).catch(() => {});
      throw error;
    }
    if (duplicatePath) await fs.rm(duplicatePath, { force: true }).catch(() => {});
    return result;
  }

  previewPath(id) {
    const asset = findAsset(this.state, id);
    if (asset.kind === 'image' && !asset.previewPath) return resolveAssetPath(this.root, asset);
    return asset.previewPath ? resolveManagedPath(this.root, asset.previewPath, 'previews') : null;
  }

  change(operation, undoable = true, { previewRestore = false } = {}) {
    const pending = this.queue.then(async () => {
      const next = clone(this.state);
      const result = await operation(next);
      sceneGroups.reconcileSceneGroups(next);
      retireReplacedPreviews(this.state, next, this.root, Date.now(), !previewRestore);
      const changes = historyChanges(this.state, next);
      if (changes.length || JSON.stringify(next.history) !== JSON.stringify(this.state.history)
        || JSON.stringify(next.retiredPreviews) !== JSON.stringify(this.state.retiredPreviews)
        || JSON.stringify(next.previewHistory) !== JSON.stringify(this.state.previewHistory)) {
        if (undoable && changes.length) next.history = [...next.history.slice(-49), changes];
        if (next.assets.some(asset => asset.linkedPath)) next.version = 2;
        validateState(next, this.root);
        await atomicJson(path.join(this.root, 'library.json'), next);
        this.state = next;
        this.revision++;
      }
      return clone(result);
    });
    this.queue = pending.catch(() => {});
    return pending;
  }

  async replacePreview(id, file, { validateImage = async () => true, createPoster = async () => false } = {}) {
    const createdFiles = [];
    try {
      await this.change(async state => {
        const asset = findAsset(state, id);
        if (asset.kind === 'audio') throw new Error('音频素材不使用图片预览');
        Object.assign(asset, await copyCustomPreview(this.root, file, { validateImage, createPoster }, createdFiles));
        return assetSnapshot(asset);
      }, false);
      return this.getAsset(id);
    } catch (error) {
      for (const file of createdFiles) await fs.unlink(file).catch(() => {});
      throw error;
    }
  }

  async restorePreview(id) {
    await this.change(state => {
      const asset = findAsset(state, id);
      const index = (state.previewHistory || []).findLastIndex(item => item.assetId === id && item.expiresAt > Date.now());
      if (index < 0) throw new Error('没有可撤回的预览，或已超过 48 小时');
      const previous = state.previewHistory[index].preview;
      for (const relative of [previous.previewPath, previous.previewPosterPath].filter(Boolean)) resolveManagedPath(this.root, relative, 'previews');
      Object.assign(asset, previous, { previewRevision: randomUUID() });
      state.previewHistory.splice(index, 1);
    }, false, { previewRestore: true });
    return this.getAsset(id);
  }

  nextPreviewCleanupAt(now = Date.now()) {
    return nextPreviewCleanupAt(this.state, this.root, now);
  }

  retireUnusedPreview(output) {
    return this.change(state => retireUnusedPreview(state, this.root, output), false);
  }

  async cleanupExpiredPreviews(now = Date.now()) {
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('预览清理时间无效');
    // Persist expiry before deleting bytes. If this commit fails, every image
    // still referenced by the on-disk undo history remains available.
    await this.change(state => {
      if (state.previewHistory) state.previewHistory = state.previewHistory.filter(item => item.expiresAt > now);
    }, false);
    return this.change(state => cleanRetiredPreviews(state, this.root, now), false);
  }

  // Bundled examples only exist inside the executable. Give their editable
  // documents a stable location across portable restarts and program updates.
  async loadExamples(directory) {
    const created = [];
    try {
      return await this.change(async state => {
        const result = { added:0, duplicates:0, failed:[], assets:[] };
        const folder = path.join(this.root, 'assets');
        await rejectLinks(folder);
        for (const filename of await fs.readdir(directory)) {
          if (path.extname(filename).toLowerCase() !== '.fla') continue;
          if (state.assets.some(asset => asset.exampleName === filename)) {
            result.duplicates++;
            continue;
          }
          const id = randomUUID();
          const managedPath = path.join('assets', id, filename);
          const target = insidePath(this.root, managedPath);
          await fs.mkdir(path.dirname(target));
          created.push(target);
          const data = await fs.readFile(path.join(directory, filename));
          await fs.writeFile(target, data, { flag:'wx' });
          const asset = { id, name:path.parse(filename).name, originalName:filename, exampleName:filename,
            kind:'fla', extension:'.fla', assetType:'ordinary', sourcePaths:[], managedPath,
            hash:await sha256(target), independentCopy:true, previewStatus:'pending', previewPath:null,
            tags:[], categoryIds:[], categoryId:null, favorite:false, createdAt:new Date().toISOString() };
          state.assets.push(asset);
          result.assets.push(assetSnapshot(asset));
          result.added++;
        }
        return result;
      }, false);
    } catch (error) {
      for (const file of created) {
        await fs.rm(file, {force:true}).catch(() => {});
        await fs.rmdir(path.dirname(file)).catch(() => {});
      }
      throw error;
    }
  }

  async duplicateAsset(id, options = undefined) {
    const createdFiles = [];
    let directory;
    let createdDirectory = false;
    try {
      return await this.change(async state => {
        const original = findAsset(state, id);
        if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) throw new Error('复制选项无效');
        const hasCategory = options !== undefined && Object.hasOwn(options, 'categoryId');
        const categoryId = hasCategory ? options.categoryId : undefined;
        if (hasCategory && categoryId !== null) checkAssetCategory(state, original, categoryId);
        const copyCategoryIds = hasCategory ? (categoryId === null ? [] : [categoryId]) : assetCategoryIds(original);
        const source = resolveAssetPath(this.root, original);
        const extension = path.extname(source).toLowerCase();
        const validExtension = original.kind === 'audio' ? AUDIO_EXTENSIONS.includes(extension)
          : original.kind === 'image' ? IMAGE_EXTENSIONS.includes(extension) : extension === '.fla';
        if (!validExtension) throw new Error('素材文件格式无效');
        const name = copyName(original, state.assets);
        const copyId = randomUUID();
        const relative = path.join('assets', copyId, name + extension);
        const destination = insidePath(this.root, relative);
        directory = path.dirname(destination);
        // A fresh private directory plus exclusive copy protects every existing
        // payload. Never hard-link: editing a copy must not edit its original.
        await fs.mkdir(directory);
        createdDirectory = true;
        await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
        createdFiles.push(destination);
        const hash = await sha256(destination);
        if (hash !== original.hash || await sha256(source) !== hash) throw new Error('素材保存内容在复制时发生变化，请保存后重试');
        const copy = { ...clone(original), id: copyId, name, originalName: name + extension,
          independentCopy: true, sourcePaths: [], managedPath: relative, hash,
          categoryId: copyCategoryIds[0] || null, categoryIds: copyCategoryIds,
          favorite: false, likedAt: null, createdAt: new Date().toISOString(), previewRevision: randomUUID() };
        delete copy.linkedPath;
        delete copy.exampleName;
        delete copy.sourceStamp;
        delete copy.pendingCleanup;
        delete copy.sourceMissing;
        if (copy.kind !== 'audio') {
          let reusable = original.previewStatus === 'ready' && !!original.previewPath;
          // Rendered previews may be overwritten on the original's next save.
          // Small preview files get their own names; the FLA is copied once.
          if (reusable) {
            try {
              for (const key of ['previewPath', 'previewPosterPath']) {
                if (!original[key]) continue;
                const preview = resolveManagedPath(this.root, original[key], 'previews');
                const targetRelative = `previews/${copyId}-copy-${copy.previewRevision}-${key}${path.extname(preview)}`;
                const target = insidePath(this.root, targetRelative);
                await fs.copyFile(preview, target, constants.COPYFILE_EXCL);
                createdFiles.push(target);
                copy[key] = targetRelative;
              }
            } catch {
              reusable = false;
              for (const file of createdFiles.splice(1)) await fs.rm(file, { force: true }).catch(() => {});
            }
          }
          if (!reusable && copy.kind === 'image') {
            await checkImage(destination);
            Object.assign(copy, { previewPath: null, previewPosterPath: null, previewStatus: 'ready',
              previewError: null, previewOrigin: 'source', previewFormat: extension.slice(1),
              previewAnimated: extension === '.gif', previewWarning: null });
            reusable = true;
          }
          if (!reusable) Object.assign(copy, { previewPath: null, previewPosterPath: null,
            previewStatus: 'pending', previewError: null, previewOrigin: null, previewFormat: null,
            previewAnimated: false, previewWarning: null });
        }
        state.assets.push(copy);
        return assetSnapshot(copy);
      }, false);
    } catch (error) {
      for (const file of createdFiles) await fs.rm(file, { force: true }).catch(() => {});
      if (createdDirectory) await fs.rmdir(directory).catch(() => {});
      throw error;
    }
  }

  configureDocumentImport(id, value) {
    const options = documentImportOptions(value);
    return this.change(state => {
      const asset = findAsset(state, id);
      if (!options) return { asset: assetSnapshot(asset), previewChanged: false };
      if (asset.kind === 'audio') throw new Error('AN 当前文档只能是 FLA');
      const mode = options.mode || asset.assetType;
      if (options.categoryId) {
        checkAssetCategory(state, { assetType: mode }, options.categoryId);
      }
      for (const id of assetCategoryIds(asset)) {
        const category = state.categories.find(item => item.id === id);
        const scope = mode !== asset.assetType && category ? assignmentCategoryScope(state.categories, id) : category?.scope;
        if (category && scope !== 'all' && scope !== mode) throw new Error('已有分类与所选素材类型不匹配，请先调整分类后重试');
      }
      const resolution = options.previewResolution === undefined ? asset.previewResolution : options.previewResolution;
      const previewChanged = mode !== asset.assetType || options.preferExistingPreview === false
        || (resolution !== asset.previewResolution && asset.previewOrigin !== 'sidecar');
      asset.assetType = mode;
      asset.previewResolution = resolution;
      if (options.categoryId) setAssetCategories(asset, [...assetCategoryIds(asset), options.categoryId]);
      if (previewChanged) Object.assign(asset, { previewPath: null, previewPosterPath: null, previewStatus: 'pending',
        previewError: null, previewOrigin: null, previewFormat: null, previewAnimated: false, previewWarning: null,
        previewFrameCount: null, previewDurationMs: null, frameRate: null, scene: null, frame: null,
        width: null, height: null, frames: null, previewRevision: randomUUID() });
      return { asset: assetSnapshot(asset), previewChanged };
    }, false);
  }

  async importPaths(paths, { preferExistingPreview = true, mode = 'ordinary', previewResolution = null, categoryId = undefined, groupByFolder = false, onlyNew = false } = {}) {
    if (typeof groupByFolder !== 'boolean' || (groupByFolder && mode !== 'image')) throw new Error('按文件夹分组仅支持图片导入，选项须为布尔值');
    const createdPreviews = [];
    try {
      return await this.change(async (state) => {
      if (!['ordinary', 'effect', 'audio', 'image'].includes(mode)) throw new Error('导入类型无效');
      const assetMode = mode === 'image' ? 'ordinary' : mode;
      if (categoryId !== undefined) {
        checkCategory(state, categoryId);
        if (categoryId !== null) {
          const target = state.categories.find((category) => category.id === categoryId);
          const scope = assignmentCategoryScope(state.categories, categoryId);
          if (scope !== 'all' && scope !== assetMode) throw new Error(`“${target.name}”是${scope === 'effect' ? '特效' : scope === 'audio' ? '音频' : '普通'}素材分类，不能放入${mode === 'effect' ? '特效' : mode === 'audio' ? '音频' : '普通'}素材`);
        }
      }
      const resolution = mode === 'image' ? null : normalizePreviewResolution(previewResolution);
      const kind = mode === 'audio' ? 'audio' : mode === 'image' ? 'image' : 'fla';
      if (!Array.isArray(paths) || paths.some((filename) => typeof filename !== 'string' || !filename.trim())) {
        throw new Error('导入路径须为文件或文件夹路径列表');
      }
      const result = { added: 0, duplicates: 0, failed: [], assets: [] };
      const visited = new Set();
      const changed = new Map();
      const imageFolders = new Map();
      const fail = (filename, error) => result.failed.push({ path: filename, error: error.message || String(error) });
      const byFile = new Map(state.assets.filter(a => a.kind === kind).map(a => [pathKey(assetFile(this.root, a)), a]));
      const visit = async filename => {
        const source = await fs.realpath(filename);
        const key = pathKey(source);
        if (visited.has(key)) return;
        visited.add(key);
        const known = byFile.get(key);
        const extension = path.extname(source).toLowerCase();
        if (known?.managedPath) resolveManagedPath(this.root, known.managedPath, 'assets');
        else {
          const candidate = { linkedPath: source, sourcePaths: [source], extension, kind };
          resolveAssetPath(this.root, candidate);
        }
        if (kind === 'image') await checkImage(source);
        const stamp = sourceStamp(await fs.lstat(source));
        const hash = await sha256(source);
        if (stamp !== sourceStamp(await fs.lstat(source))) throw new Error('文件正在保存，请稍后导入');
        if (known && onlyNew) {
          if (known.linkedPath && (known.hash !== hash || known.sourceMissing)) {
            updateLinkedContent(known, hash);
            known.sourceStamp = stamp;
            changed.set(known.id, known);
          }
          result.duplicates++;
          return;
        }
        const imageFolder = groupByFolder ? await folderImageGroups.sourceFolder(source, imageFolders) : null;
        const sidecar = kind === 'fla' && preferExistingPreview
          ? await findSidecar(source, mode === 'effect' ? ['.gif', '.png', '.jpg', '.jpeg', '.webp'] : undefined) : null;
        if (sidecar && (await fs.stat(sidecar)).size > 50 * 1024 * 1024) throw new Error('预览图不能超过 50 MB');
        const isNew = !known;
        const originalName = path.basename(source);
        const asset = known ? clone(known) : {
          id: randomUUID(), hash, name: path.parse(source).name, originalName, kind,
          assetType: assetMode, extension, previewResolution: kind === 'fla' ? resolution : null,
          linkedPath: source, sourcePaths: [source], managedPath: null, previewPath: null,
          previewStatus: kind === 'audio' ? 'none' : kind === 'image' ? 'ready' : 'pending',
          previewError: null, categoryId: categoryId ?? null, categoryIds: [], tags: [], favorite: false,
          likedAt: null, createdAt: new Date().toISOString(), width: null, height: null, frames: null,
          previewOrigin: kind === 'image' ? 'source' : null, previewFormat: kind === 'image' ? extension.slice(1) : null,
          previewAnimated: kind === 'image' && extension === '.gif'
        };
        if (asset.linkedPath) {
          updateLinkedContent(asset, hash);
          asset.sourceStamp = stamp;
        }
        const typeChanged = kind === 'fla' && asset.assetType !== mode;
        if (typeChanged && categoryId === undefined) for (const id of assetCategoryIds(asset)) checkAssetCategory(state, { assetType: mode }, id);
        if (typeChanged) asset.assetType = mode;
        const resolutionChanged = kind === 'fla' && (asset.previewResolution ?? null) !== resolution;
        if (kind === 'fla') asset.previewResolution = resolution;
        // A later import may provide a same-stem preview for an existing
        // rendered asset. Prefer that explicit user preview whenever the
        // option is enabled, including duplicate-byte imports.
        if (sidecar) {
          const revision = randomUUID();
          const relative = `previews/${hash}-sidecar-${revision}${path.extname(sidecar).toLowerCase()}`;
          await copySidecar(sidecar, insidePath(this.root, relative));
          createdPreviews.push(insidePath(this.root, relative));
          Object.assign(asset, { previewPath: relative, previewPosterPath: null, previewStatus: 'ready', previewError: null, previewOrigin: 'sidecar', previewRevision: revision,
            previewFormat: path.extname(sidecar).slice(1).toLowerCase(), previewAnimated: path.extname(sidecar).toLowerCase() === '.gif', previewWarning: null,
            previewFrameCount: null, previewDurationMs: null, frameRate: null, scene: null, frame: null, width: null, height: null, frames: null });
        } else if (kind === 'fla' && (!preferExistingPreview || typeChanged
          || (resolutionChanged && asset.previewOrigin !== 'sidecar'))) {
          Object.assign(asset, { previewPath: null, previewStatus: 'pending', previewError: null, previewOrigin: null,
            previewPosterPath: null, previewFormat: null, previewAnimated: false, previewWarning: null, previewRevision: randomUUID(),
            previewFrameCount: null, previewDurationMs: null, frameRate: null, scene: null, frame: null, width: null, height: null, frames: null });
        }
        asset.previewAnimated ??= false;
        if (categoryId !== undefined) setAssetCategories(asset, categoryId ? [categoryId] : []);
        if (isNew) {
          state.assets.push(asset);
          byFile.set(key, asset);
          result.added++;
        } else {
          Object.assign(known, asset);
          result.duplicates++;
        }
        changed.set(asset.id, asset);
        if (imageFolder) imageFolder.ids.add(asset.id);
      };
      for (const filename of paths) {
        const registered = byFile.get(pathKey(filename));
        if (registered?.managedPath) {
          try { await visit(resolveManagedPath(this.root, registered.managedPath, 'assets')); }
          catch (error) { fail(filename, error); }
        } else await scanFla(filename, visit, fail, this.root, kind === 'audio' ? AUDIO_EXTENSIONS : kind === 'image' ? IMAGE_EXTENSIONS : ['.fla']);
      }
      result.assets = [...changed.values()];
      if (groupByFolder) result.grouping = folderImageGroups.applyFolderImageGroups(state, imageFolders.values());
      return result;
      }, false);
    } catch (error) {
      for (const file of createdPreviews) await fs.rm(file, { force: true }).catch(() => {});
      throw error;
    }
  }

  assignCategory(ids, id) {
    return this.change((state) => {
      checkCategory(state, id);
      if (!Array.isArray(ids)) throw new Error('请提供素材 ID 列表');
      const assets = [...new Set(ids)].map((assetId) => findAsset(state, assetId));
      for (const asset of assets) { checkAssetCategory(state, asset, id); setAssetCategories(asset, id ? [id] : []); }
      return assets;
    });
  }

  addToCategory(ids, id) {
    return this.change(state => {
      if (!id) throw new Error('请选择要加入的分类');
      checkCategory(state, id);
      if (!Array.isArray(ids)) throw new Error('请提供素材 ID 列表');
      const assets = [...new Set(ids)].map(assetId => findAsset(state, assetId));
      for (const asset of assets) { checkAssetCategory(state, asset, id); setAssetCategories(asset, [...assetCategoryIds(asset), id]); }
      return assets;
    });
  }

  removeFromCategory(ids, id) {
    return this.change(state => {
      checkCategory(state, id);
      if (!Array.isArray(ids)) throw new Error('请提供素材 ID 列表');
      const assets = [...new Set(ids)].map(assetId => findAsset(state, assetId));
      for (const asset of assets) setAssetCategories(asset, assetCategoryIds(asset).filter(value => value !== id));
      return assets;
    });
  }

  removeFromCategories(ids, categoryIds) {
    return this.change(state => {
      if (!Array.isArray(ids)) throw new Error('请提供素材 ID 列表');
      if (!Array.isArray(categoryIds) || !categoryIds.length || categoryIds.some(id => typeof id !== 'string' || !id)) throw new Error('请选择要移出的分类');
      const categories = new Set(categoryIds);
      for (const id of categories) checkCategory(state, id);
      const assets = [...new Set(ids)].map(id => findAsset(state, id));
      for (const asset of assets) setAssetCategories(asset, assetCategoryIds(asset).filter(id => !categories.has(id)));
      return assets;
    });
  }

  createCategory(name, parentId = null, scope = 'all') {
    return this.change((state) => {
      const clean = cleanName(name);
      checkCategory(state, parentId);
      const categoryScope = resolveCategoryScope(state.categories, parentId, scope);
      checkCategoryName(state, clean, parentId);
      const category = { id: randomUUID(), name: clean, parentId, pinned: false, scope: categoryScope };
      state.categories.push(category);
      return category;
    });
  }

  createProject(name) {
    return this.change(state => {
      const clean = cleanName(name);
      checkCategoryName(state, clean, null);
      const project = { id: randomUUID(), name: clean, parentId: null, pinned: false, scope: 'all', kind: 'project' };
      state.categories.push(project);
      return project;
    });
  }

  renameCategory(id, name, parentId) {
    return this.change((state) => {
      checkCategory(state, id);
      const category = state.categories.find((item) => item.id === id);
      if (!category) throw new Error('分类不存在');
      const clean = cleanName(name);
      const nextParentId = parentId === undefined ? category.parentId : parentId;
      assertCategoryEditable(category, { name: clean, parentId: nextParentId });
      checkCategory(state, nextParentId);
      assertCategoryMoveScope(state.categories, category, nextParentId);
      if (categoryDescendantIds(state.categories, id).includes(nextParentId)) throw new Error('分类不能移动到自身或子分类，避免循环');
      checkCategoryName(state, clean, nextParentId, id);
      if (nextParentId !== category.parentId) {
        const subtree = new Set(categoryDescendantIds(state.categories, id));
        const projected = { categories: state.categories.map(item => item.id === id ? { ...item, parentId: nextParentId } : item) };
        for (const asset of state.assets) for (const membership of assetCategoryIds(asset)) {
          if (subtree.has(membership)) checkAssetCategory(projected, asset, membership);
        }
      }
      category.name = clean;
      category.parentId = nextParentId;
      return category;
    });
  }

  setCategoryPinned(id, pinned) {
    return this.change(state => {
      if (typeof pinned !== 'boolean') throw new Error('置顶须为布尔值');
      const category = state.categories.find(item => item.id === id);
      if (!category) throw new Error('分类不存在');
      category.pinned = pinned;
      return category;
    });
  }

  deleteCategory(id) {
    return this.change((state) => {
      checkCategory(state, id);
      const deleted = state.categories.find(category => category.id === id);
      if (!deleted) throw new Error('分类不存在');
      assertCategoryEditable(deleted, { remove: true });
      const children = state.categories.filter(category => category.parentId === id);
      const occupiedNames = new Set(state.categories.filter(category => category.id !== id && category.parentId === deleted.parentId).map(category => category.name));
      const childNames = new Set(children.map(category => category.name));
      for (const child of children) {
        const originalName = child.name;
        let name = originalName;
        let number = 2;
        while (occupiedNames.has(name) || (name !== originalName && childNames.has(name))) {
          const suffix = `（${number++}）`;
          name = originalName.slice(0, 200 - suffix.length) + suffix;
        }
        child.name = name;
        child.parentId = deleted.parentId;
        occupiedNames.add(name);
      }
      state.categories = state.categories.filter((category) => category.id !== id);
      for (const asset of state.assets) if (assetCategoryIds(asset).includes(id)) setAssetCategories(asset, assetCategoryIds(asset).filter(value => value !== id));
      return true;
    });
  }

  updateAsset(id, patch) {
    return this.change((state) => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)
        || Object.keys(patch).some((key) => !EDITABLE_FIELDS.has(key))) throw new Error('素材 patch 含不可修改的字段');
      const asset = findAsset(state, id);
      if ('name' in patch) asset.name = cleanName(patch.name);
      if ('tags' in patch) {
        if (!Array.isArray(patch.tags) || patch.tags.length > 100 || patch.tags.some((tag) => typeof tag !== 'string' || tag.length > 200)) {
          throw new Error('标签须为最多 100 个文本标签');
        }
        asset.tags = [...new Set(patch.tags.map((tag) => tag.trim()).filter(Boolean))];
      }
      if ('favorite' in patch) {
        if (typeof patch.favorite !== 'boolean') throw new Error('收藏须为布尔值');
        asset.favorite = patch.favorite;
      }
      if ('liked' in patch) {
        if (typeof patch.liked !== 'boolean') throw new Error('点赞须为布尔值');
        setLiked(asset, patch.liked);
      }
      if ('categoryId' in patch) {
        checkAssetCategory(state, asset, patch.categoryId);
        setAssetCategories(asset, patch.categoryId ? [patch.categoryId] : []);
      }
      return assetSnapshot(asset);
    });
  }

  toggleLike(id) {
    return this.change(state => {
      const asset = findAsset(state, id);
      const now = Date.now();
      setLiked(asset, !isLiked(asset, now), now);
      return assetSnapshot(asset, now);
    });
  }

  createSceneGroup(name, ids) { return this.change(state => sceneGroups.createSceneGroup(state, name, ids)); }
  updateSceneGroup(id, patch) { return this.change(state => sceneGroups.updateSceneGroup(state, id, patch)); }
  deleteSceneGroup(id) { return this.change(state => sceneGroups.deleteSceneGroup(state, id)); }

  removeAssets(ids) {
    return this.change((state) => {
      if (!Array.isArray(ids)) throw new Error('请提供素材 ID 列表');
      const selected = new Set(ids);
      const removed = state.assets.filter((asset) => selected.has(asset.id));
      state.assets = state.assets.filter((asset) => !selected.has(asset.id));
      return removed.length;
    });
  }

  setPreview(id, patch, expectedRevision) {
    return this.change((state) => {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)
        || Object.keys(patch).some((key) => !PREVIEW_FIELDS.has(key))) throw new Error('无效的预览 patch 字段');
      if (patch.previewPath != null) insidePath(this.root, patch.previewPath);
      if (patch.previewPosterPath != null) insidePath(this.root, patch.previewPosterPath);
      if ('previewStatus' in patch && !['pending', 'ready', 'failed'].includes(patch.previewStatus)) throw new Error('无效的预览状态');
      if ('previewOrigin' in patch && ![null, 'sidecar', 'rendered', 'custom'].includes(patch.previewOrigin)) throw new Error('无效的预览来源');
      for (const key of ['width', 'height', 'frames', 'frameRate', 'scene', 'frame', 'previewFrameCount', 'previewDurationMs']) {
        if (key in patch && patch[key] !== null && (!Number.isFinite(patch[key]) || patch[key] < 0)) throw new Error('无效的预览尺寸或帧数');
      }
      if ('previewError' in patch && patch.previewError !== null && typeof patch.previewError !== 'string') throw new Error('无效的预览错误信息');
      if ('previewAnimated' in patch && typeof patch.previewAnimated !== 'boolean') throw new Error('无效的动画预览标志');
      if ('previewFormat' in patch && ![null, 'png', 'gif', 'jpg', 'jpeg', 'webp'].includes(patch.previewFormat)) throw new Error('无效的预览格式');
      if ('previewWarning' in patch && patch.previewWarning !== null && typeof patch.previewWarning !== 'string') throw new Error('无效的预览提示');
      const asset = findAsset(state, id);
      // Explicit null also guards legacy/new pending assets without a token.
      if (expectedRevision !== undefined && (asset.previewRevision ?? null) !== expectedRevision) return asset;
      Object.assign(asset, patch);
      if (patch.previewStatus === 'ready') asset.previewRevision = randomUUID();
      return asset;
    }, false);
  }

  undo() {
    return this.change((state) => {
      const changes = state.history.pop();
      if (!changes) return false;
      const systemIds = new Set(state.categories.filter(category => category.systemKey).map(category => category.id));
      for (const change of changes) {
        if (change.collection === 'categories' && systemIds.has(change.id)) {
          const previous = change.previous || change.before;
          if (previous && Object.hasOwn(previous, 'pinned')) state.categories.find(category => category.id === change.id).pinned = Boolean(previous.pinned);
          continue;
        }
        const items = state[change.collection];
        const index = items.findIndex((item) => item.id === change.id);
        if (change.previous) {
          if (index >= 0) {
            if (change.collection === 'assets') restoreAssetMetadata(items[index], change.previous);
            else Object.assign(items[index], change.previous);
          }
        } else if (change.before === null) {
          if (index >= 0) items.splice(index, 1);
        } else {
          if (change.collection === 'assets' && index >= 0) restoreAssetMetadata(items[index], change.before);
          else if (change.collection === 'assets') {
            const restored = change.before;
            const existing = items.find(item => (item.kind || 'fla') === (restored.kind || 'fla')
              && (samePath(assetFile(this.root, item), assetFile(this.root, restored))
                || (!item.linkedPath && !restored.linkedPath && !item.independentCopy
                  && !restored.independentCopy && item.hash === restored.hash)));
            if (existing) {
              mergeRestoredAsset(existing, restored);
              remapMergedAssetHistory([...state.history, changes], change.id, existing.id);
            } else items.splice(Math.max(0, Math.min(change.index ?? items.length, items.length)), 0, restored);
          } else if (index >= 0) items[index] = change.before;
          else items.splice(Math.max(0, Math.min(change.index ?? items.length, items.length)), 0, change.before);
        }
      }
      normalizeState(state);
      return true;
    }, false);
  }
}

function filterAssets(assets, { query = '', categoryId, categories, favorites = false, likes = false, now = Date.now(), sort = 'newest' } = {}) {
  const words = String(query).trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const categoryIds = categories ? new Set(categoryDescendantIds(categories, categoryId)) : new Set([categoryId]);
  const filtered = assets.filter((asset) => {
    const haystack = `${asset.name} ${(asset.tags ?? []).join(' ')}`.toLocaleLowerCase();
    const categoryMatches = categoryId === undefined || categoryId === null || categoryId === 'all'
      || (['uncategorized', '__uncategorized__'].includes(categoryId) ? assetCategoryIds(asset).length === 0 : assetCategoryIds(asset).some(id => categoryIds.has(id)));
    return categoryMatches && (!favorites || asset.favorite) && (!likes || isLiked(asset, now)) && words.every((word) => haystack.includes(word));
  });
  const dateOrder = (a, b) => String(b.createdAt).localeCompare(String(a.createdAt));
  const nameOrder = (a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN', { numeric: true });
  if (['name', 'name-asc'].includes(sort)) filtered.sort(nameOrder);
  else if (sort === 'name-desc') filtered.sort((a, b) => nameOrder(b, a));
  else if (['oldest', 'created-asc'].includes(sort)) filtered.sort((a, b) => dateOrder(b, a));
  else filtered.sort(dateOrder);
  return filtered;
}

module.exports = { Library, sourceStamp, filterAssets, findSidecar, categoryDescendantIds, assetCategoryIds, isLiked, LIKE_DURATION_MS, AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, normalizePreviewResolution, PREVIEW_RESOLUTIONS };
