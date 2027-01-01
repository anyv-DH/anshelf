/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const MAX_FLA_BYTES = 512 * 1024 * 1024;
const DRAG_TTL_MS = 5 * 60 * 1000;
const STAGE_DROP_TTL_MS = 5000;
const IMPORT_RESOLUTIONS = [256, 512, 1024, 2048];
const DOCUMENT_IMPORT_PREFERENCES_KEY = 'anshelf.documentImportPreferences.v1';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const DIRECT_IMAGES = ['.png', '.jpg', '.jpeg'];
const AUDIO_EXTENSIONS = ['.wav', '.mp3', '.ogg', '.flac'];

function documentImportOptions(options) {
  if (options === undefined) return undefined;
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => !['mode', 'categoryId', 'previewResolution', 'preferExistingPreview'].includes(key))) throw new Error('当前文档导入选项无效');
  const result = {};
  if (Object.prototype.hasOwnProperty.call(options, 'mode')) {
    if (!['ordinary', 'effect'].includes(options.mode)) throw new Error('导入类型只能是普通素材或特效');
    result.mode = options.mode;
  }
  if (Object.prototype.hasOwnProperty.call(options, 'categoryId')) {
    if (options.categoryId !== null && (typeof options.categoryId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(options.categoryId))) throw new Error('导入分类无效');
    result.categoryId = options.categoryId;
  }
  if (Object.prototype.hasOwnProperty.call(options, 'previewResolution')) {
    if (options.previewResolution !== null && !IMPORT_RESOLUTIONS.includes(options.previewResolution)) throw new Error('预览分辨率无效');
    result.previewResolution = options.previewResolution;
  }
  if (Object.prototype.hasOwnProperty.call(options, 'preferExistingPreview')) {
    if (typeof options.preferExistingPreview !== 'boolean') throw new Error('复用预览图选项无效');
    result.preferExistingPreview = options.preferExistingPreview;
  }
  return result;
}

function validDocumentId(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateDelivery(request, now) {
  if (request.delivery === undefined) {
    if (request.expiresAt !== undefined || request.targetDocumentId !== undefined) throw new Error('舞台拖拽请求缺少传递方式');
    return;
  }
  if (!['stage-drop', 'image-import'].includes(request.delivery) || !validDocumentId(request.targetDocumentId)
    || !Number.isSafeInteger(request.createdAt) || !Number.isSafeInteger(request.expiresAt)
    || request.createdAt < 0 || request.expiresAt !== request.createdAt + STAGE_DROP_TTL_MS) throw new Error('舞台拖拽目标文档或请求时效无效');
  if (now !== undefined && (request.createdAt > now + 1000 || request.expiresAt <= now)) throw new Error('舞台拖拽请求已过期，请重新拖入');
}

function lstatIfPresent(file) {
  try { return fs.lstatSync(file); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function noLinks(value) {
  let cursor = path.resolve(value);
  const chain = [];
  while (true) {
    chain.push(cursor);
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  for (const component of chain.reverse()) {
    const stat = lstatIfPresent(component);
    if (!stat) break;
    if (stat.isSymbolicLink()) throw new Error('路径包含符号链接');
  }
}

function localAbsolutePath(file) {
  if (typeof file !== 'string' || /[\x00-\x1f]/.test(file) || !path.isAbsolute(file)) throw new Error('需要本地绝对路径');
  const local = process.platform === 'win32' ? file.replace(/\//g, '\\') : file;
  if (path.resolve(local) !== local) throw new Error('需要规范的本地路径');
  if (process.platform === 'win32' && (!/^[a-z]:\\/i.test(local) || local.slice(3).split('\\').some(part =>
    /[<>:"/|?*]|[ .]$|^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/i.test(part)))) throw new Error('不安全的本地路径');
  return local;
}

function readLocationRecord(file, optional) {
  noLinks(file);
  const stat = lstatIfPresent(file);
  if (!stat && optional) return null;
  if (!stat?.isFile() || stat.size > 4096) throw new Error('位置记录不可读');
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!record || record.version !== 1 || typeof record.token !== 'string' || !UUID.test(record.token)) throw new Error('位置记录无效');
  return record;
}

function libraryRoot(defaultRoot) {
  try {
    const pointer = readLocationRecord(path.join(defaultRoot, 'library-location.json'), true);
    if (!pointer) return defaultRoot;
    const root = localAbsolutePath(pointer.root);
    noLinks(root);
    if (!lstatIfPresent(root)?.isDirectory()) throw new Error('迁移位置不是本地目录');
    const canonical = fs.realpathSync(root);
    if (path.relative(canonical, root)) throw new Error('迁移位置不是规范的本地目录');
    const marker = readLocationRecord(path.join(canonical, '.anshelf-library.json'), false);
    if (marker.token !== pointer.token) throw new Error('位置记录与素材库标记不匹配');
    return canonical;
  } catch (error) { throw new Error('无法验证素材库位置：' + String(error.message || error)); }
}

function localURI(file) {
  return 'file:///' + file.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1|').split('/').map((part, i) => i === 0 ? part : encodeURIComponent(part)).join('/');
}

function linkedRecord(asset, kind, extensions) {
  return asset && asset.kind === kind && asset.managedPath === null && typeof asset.linkedPath === 'string'
    && typeof asset.hash === 'string' && SHA256.test(asset.hash)
    && extensions.includes(asset.extension) && path.extname(asset.linkedPath).toLowerCase() === asset.extension
    && Array.isArray(asset.sourcePaths) && asset.sourcePaths.length === 1 && asset.sourcePaths[0] === asset.linkedPath;
}

function sameFile(before, after) {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

function verifyBytes(source, expectedHash, linkedStat) {
  const tooBig = () => new Error('素材文件过大，当前验证上限为 512 MB');
  const initial = linkedStat || fs.statSync(source);
  if (initial.size > MAX_FLA_BYTES) throw tooBig();
  const descriptor = fs.openSync(source, 'r');
  const bytes = Buffer.allocUnsafe(1024 * 1024);
  const hash = crypto.createHash('sha256');
  try {
    if (linkedStat && !sameFile(initial, fs.fstatSync(descriptor))) throw new Error('原文件在验证期间已变更，请重试');
    let position = 0, count;
    while ((count = fs.readSync(descriptor, bytes, 0, bytes.length, position)) > 0) {
      if (position + count > MAX_FLA_BYTES) throw tooBig();
      hash.update(bytes.subarray(0, count));
      position += count;
    }
    if (linkedStat) {
      noLinks(source);
      if (!sameFile(initial, fs.fstatSync(descriptor)) || !sameFile(initial, fs.lstatSync(source))) throw new Error('原文件在验证期间已变更，请重试');
    }
  } finally { fs.closeSync(descriptor); }
  if (hash.digest('hex') !== expectedHash) throw new Error('素材哈希不匹配，请刷新素材库后重试');
}

async function verifyAudioBytes(source, expectedHash, initial, signal) {
  const limit = () => new Error('音频文件过大，当前验证上限为 512 MB');
  if (initial.size > MAX_FLA_BYTES) throw limit();
  const descriptor = await fs.promises.open(source, 'r');
  const hash = crypto.createHash('sha256');
  try {
    if (!sameFile(initial, await descriptor.stat())) throw new Error('音频在验证期间已变更，请重试');
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (!signal?.aborted) {
      const { bytesRead } = await descriptor.read(chunk, 0, chunk.length, position);
      if (!bytesRead) break;
      position += bytesRead;
      if (position > MAX_FLA_BYTES) throw limit();
      hash.update(chunk.subarray(0, bytesRead));
    }
    if (signal?.aborted) return false;
    noLinks(source);
    if (!sameFile(initial, await descriptor.stat()) || !sameFile(initial, await fs.promises.lstat(source))) throw new Error('音频在验证期间已变更，请重试');
  } finally { await descriptor.close(); }
  if (hash.digest('hex') !== expectedHash) throw new Error('音频哈希不匹配，请刷新素材库后重试');
  return true;
}

class Queue {
  constructor(root, { resolveLocation = false } = {}) {
    const defaultRoot = path.resolve(root);
    this.root = resolveLocation ? libraryRoot(defaultRoot) : defaultRoot;
    noLinks(this.root);
    noLinks(path.join(this.root, 'bridge'));
    fs.mkdirSync(path.join(this.root, 'bridge'), { recursive: true });
    this.root = fs.realpathSync(this.root);
  }
  file(name) { return path.join(this.root, 'bridge', name); }
  read(name) {
    const file = this.file(name);
    noLinks(file);
    if (!fs.existsSync(file)) return null;
    if (fs.statSync(file).size > 65536) throw new Error('素材请求过大');
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && (value.version === 1 || value.version === 2) ? value : null;
  }
  atomic(name, value) {
    const target = this.file(name), temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    noLinks(target);
    try { fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx' }); fs.renameSync(temporary, target); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  panelTheme() {
    try {
      const settings = this.read('panel-theme.json');
      if (settings?.version === 1 && ['dark', 'warm', 'paper', 'slate', 'sage', 'bluewhite', 'animate'].includes(settings.theme)) return settings.theme;
    } catch { /* An absent or unreadable theme uses the original dark appearance. */ }
    return 'dark';
  }
  createAudioCheck() {
    const parent = path.join(this.root, 'bridge');
    noLinks(parent);
    const directory = fs.mkdtempSync(path.join(parent, 'audio-check-'));
    const id = path.basename(directory);
    const audioFile = extension => path.join(directory, 'previous.' + extension);
    return {
      id,
      url(format) {
        if (format !== 'wav' && format !== 'mp3') throw new Error('无效的音频检查格式');
        const file = audioFile(format);
        noLinks(file);
        if (!fs.statSync(file).isFile()) throw new Error('无法读取 AN 临时音频');
        return pathToFileURL(file).href;
      },
      dispose() {
        noLinks(directory);
        for (const extension of ['wav', 'mp3']) {
          for (const file of [audioFile(extension), path.join(directory, 'anshelf-' + id + '.' + extension)]) {
            try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
          }
        }
        try { fs.rmdirSync(directory); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      },
    };
  }
  readLibraryIndex() {
    const index = path.join(this.root, 'library.json');
    noLinks(index);
    const stat = lstatIfPresent(index);
    if (!stat) return { assets: [], categories: [] };
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('素材库索引过大或不可读');
    const data = JSON.parse(fs.readFileSync(index, 'utf8'));
    if (!data || !Array.isArray(data.assets)) throw new Error('素材库索引无效');
    return data;
  }
  readAudioIndex() {
    const data = this.readLibraryIndex();
    const seenIds = new Set(), duplicateIds = new Set();
    for (const item of data.assets) {
      if (!item || typeof item.id !== 'string') continue;
      if (seenIds.has(item.id)) duplicateIds.add(item.id);
      seenIds.add(item.id);
    }
    return {
      assets: data.assets.filter(item => item && item.kind === 'audio' && typeof item.id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(item.id)
        && !duplicateIds.has(item.id) && (item.linkedPath != null
          ? data.version === 2 && linkedRecord(item, 'audio', AUDIO_EXTENSIONS)
          : typeof item.managedPath === 'string' && /^assets[\\/](?:[a-f0-9-]{36}[\\/])?[^\\/:\0]+\.(wav|mp3|ogg|flac)$/i.test(item.managedPath))),
      categories: Array.isArray(data.categories) ? data.categories : [],
    };
  }
  audioCatalog() {
    const data = this.readAudioIndex();
    const byId = new Map();
    for (const category of data.categories) {
      if (!category || typeof category.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(category.id) || typeof category.name !== 'string' || byId.has(category.id)) continue;
      byId.set(category.id, category);
    }
    const memberships = new Set();
    const assets = data.assets.map(asset => {
      const extension = path.extname(asset.linkedPath || asset.managedPath).toLowerCase();
      const categoryIds = Array.from(new Set([asset.categoryId].concat(Array.isArray(asset.categoryIds) ? asset.categoryIds : []).filter(id => byId.has(id))));
      for (const id of categoryIds) memberships.add(id);
      return { id: asset.id, name: String(asset.name || asset.originalName || '未命名音频'), originalName: String(asset.originalName || ''),
        tags: Array.isArray(asset.tags) ? asset.tags.filter(tag => typeof tag === 'string') : [], extension, insertable: extension === '.wav' || extension === '.mp3', categoryIds };
    });
    const visible = new Set();
    for (const category of byId.values()) {
      const trail = [], seen = new Set();
      let scope, current = category;
      while (current && !seen.has(current.id)) {
        trail.push(current.id); seen.add(current.id);
        if (!scope && current.scope && current.scope !== 'all') scope = current.scope;
        current = byId.get(current.parentId);
      }
      if (current) throw new Error('素材库分类存在循环');
      if (scope === 'audio' || memberships.has(category.id)) for (const id of trail) visible.add(id);
    }
    const categories = Array.from(byId.values()).filter(category => visible.has(category.id)).map(category => ({
      id: category.id, name: category.name, parentId: visible.has(category.parentId) ? category.parentId : null,
      systemKey: category.systemKey === 'audio' || category.systemKey === 'bgm' ? category.systemKey : null,
    }));
    return { assets, categories };
  }
  async resolveAudio(id, insertableOnly, signal) {
    if (signal?.aborted) throw new Error('已取消音频验证');
    const asset = typeof id === 'string' && this.readAudioIndex().assets.find(item => item.id === id);
    if (!asset) throw new Error('本地音频已移除，请刷新列表');
    if (insertableOnly && !/\.(wav|mp3)$/i.test(asset.linkedPath || asset.managedPath)) throw new Error('当前仅支持插入 WAV 和 MP3');
    const source = await this.audioSource(asset, signal);
    if (!source || signal?.aborted) throw new Error('已取消音频验证');
    return { source, asset };
  }
  async audioSource(asset, signal) {
    if (asset.linkedPath) {
      const stat = this.externalFile(asset.linkedPath);
      return await verifyAudioBytes(asset.linkedPath, asset.hash, stat, signal) ? asset.linkedPath : null;
    }
    const source = this.requireInside(path.join(this.root, asset.managedPath), 'assets');
    let stat;
    try { stat = fs.lstatSync(source); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!stat || !stat.isFile() || !stat.size) throw new Error('库内音频文件缺失或为空，请重新导入');
    return source;
  }
  async audioMetadataUrls(ids, signal) {
    if (!Array.isArray(ids) || ids.length > 40) throw new Error('音频时长读取数量无效');
    const wanted = new Set(ids), urls = new Map();
    if (!wanted.size || signal?.aborted) return urls;
    for (const asset of this.readAudioIndex().assets) {
      if (!wanted.delete(asset.id)) continue;
      try {
        const source = await this.audioSource(asset, signal);
        if (source && !signal?.aborted) urls.set(asset.id, pathToFileURL(source).href);
      } catch { /* A missing or changed file cannot block the page. */ }
      if (!wanted.size || signal?.aborted) break;
    }
    return urls;
  }
  async audioMediaUrl(id, signal) {
    return pathToFileURL((await this.resolveAudio(id, false, signal)).source).href;
  }
  async audioInsertRequest(id, signal) {
    const { source, asset } = await this.resolveAudio(id, true, signal);
    const sourceURI = localURI(source);
    const request = { sourceURI, name: String(asset.name || asset.originalName || '音频').slice(0, 120) };
    if (asset.linkedPath) Object.assign(request, { id: asset.id, hash: asset.hash, linked: true, trustedSourceURI: sourceURI });
    return request;
  }

  requireInside(value, folder) {
    if (typeof value !== 'string' || value.includes('\0') || value.split(/[\\/]/).includes('..')) throw new Error('无效的素材路径');
    const candidate = path.resolve(value), base = path.resolve(this.root, folder), rel = path.relative(base, candidate);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('素材路径超出受管理目录');
    noLinks(candidate);
    return candidate;
  }
  validate(request) {
    if (!request || request.version !== 2 || typeof request.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(request.requestId)
      || typeof request.asset?.hash !== 'string' || !SHA256.test(request.asset.hash)) throw new Error('无效的素材请求');
    validateDelivery(request);
    if (typeof request.managedRoot !== 'string' || path.resolve(request.managedRoot) !== this.root) throw new Error('素材库根目录不匹配');
    const image = request.asset.kind === 'image';
    const extensions = image ? DIRECT_IMAGES : ['.fla'];
    const linked = request.asset.linked === true;
    if (request.asset.linked !== undefined && request.asset.linked !== false && !linked) throw new Error('素材路径类型无效');
    if (image !== (request.delivery === 'image-import')) throw new Error('素材请求类型与传递方式不匹配');
    if (linked) {
      const { id, kind, sourcePath } = request.asset;
      if (localAbsolutePath(sourcePath) !== sourcePath) throw new Error('需要规范的本地路径');
      if (request.managedRoot !== this.root || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)
        || (!image && kind !== undefined && kind !== 'fla') || !extensions.includes(path.extname(sourcePath).toLowerCase())) throw new Error('原文件请求格式无效');
      // The poll only checks the envelope. Re-read the index at the time of
      // insertion, so a pending request never repeatedly parses the library.
      return sourcePath;
    }
    const source = this.requireInside(request.asset.sourcePath, 'assets');
    if (!extensions.includes(path.extname(source).toLowerCase()) || !fs.statSync(source).isFile()) throw new Error('只能插入受管理的本地 FLA 或图片');
    return source;
  }
  externalFile(source) {
    if (localAbsolutePath(source) !== source) throw new Error('需要规范的本地路径');
    const relative = path.relative(this.root, source);
    if (!relative || (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep) && relative !== '..')) throw new Error('原文件路径不能指向素材库内部');
    noLinks(source);
    const stat = lstatIfPresent(source);
    if (!stat?.isFile() || !stat.size) throw new Error('原文件缺失或为空，请在管理器重新定位');
    if (fs.realpathSync.native(source) !== source) throw new Error('原文件路径不是规范的本地路径');
    return stat;
  }
  verifyLinkedRequest(request, source) {
    const data = this.readLibraryIndex();
    const records = data.version === 2 ? data.assets.filter(item => item?.id === request.asset.id) : [];
    const asset = records[0];
    const kind = request.asset.kind === 'image' ? 'image' : 'fla';
    if (records.length !== 1 || !linkedRecord(asset, kind, kind === 'image' ? DIRECT_IMAGES : ['.fla'])
      || asset.linkedPath !== source || asset.hash !== request.asset.hash) throw new Error('原文件请求与素材库索引不匹配');
    return this.externalFile(source);
  }
  pending() {
    const request = this.read('pending.json');
    if (request && request.version !== 2) {
      const pendingFile = this.file('pending.json');
      noLinks(pendingFile);
      fs.unlinkSync(pendingFile);
      return null;
    }
    if (request) this.validate(request);
    return request;
  }
  acceptDrop(marker, name, now = Date.now()) {
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)
      || Object.keys(marker).sort().join(',') !== 'expiresAt,requestId,type,version'
      || marker.type !== 'anshelf-transfer' || marker.version !== 1
      || !/^[a-zA-Z0-9-]{1,80}$/.test(marker.requestId || '')
      || name !== marker.requestId + '.anshelf-transfer'
      || !Number.isFinite(marker.expiresAt) || marker.expiresAt <= now || marker.expiresAt > now + DRAG_TTL_MS + 5000) throw new Error('拖拽传递标记无效或已过期，请重新从管理器拖出');
    const request = this.pending();
    if (!request || request.requestId !== marker.requestId || !Number.isFinite(request.createdAt)
      || request.createdAt > now + 5000 || now - request.createdAt >= DRAG_TTL_MS
      || marker.expiresAt > request.createdAt + DRAG_TTL_MS + 5000) throw new Error('拖拽请求已失效，请重新从管理器拖出');
    const file = this.requireInside(this.file(path.join('drag', name)), 'bridge/drag');
    if (!fs.statSync(file).isFile() || fs.statSync(file).size > 4096) throw new Error('拖拽传递标记无效');
    const managed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!managed || Object.keys(managed).sort().join(',') !== 'expiresAt,requestId,type,version'
      || managed.type !== marker.type || managed.version !== marker.version
      || managed.requestId !== marker.requestId || managed.expiresAt !== marker.expiresAt) throw new Error('拖拽传递标记与素材库不匹配');
    return request;
  }
  heartbeat(busy, documentId = null) {
    this.atomic('status.json', { version: 1, updatedAt: Date.now(), app: 'Animate', pluginVersion: '0.4.0', busy: Boolean(busy), capabilities: { stageDrop: 1, directSource: 1, imageImport: 1, linkedSource: 1 }, documentId: validDocumentId(documentId) ? documentId : null });
  }
  documentImportFile(folder, requestId) {
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(requestId || '')) throw new Error('当前文档请求编号无效');
    const directory = this.file(path.join('document-import', folder));
    noLinks(directory);
    fs.mkdirSync(directory, { recursive: true });
    return path.join(directory, requestId + '.json');
  }
  documentImportPreferences(storage) {
    const preferences = { ordinary: { previewResolution: null, preferExistingPreview: true }, effect: { previewResolution: null, preferExistingPreview: true } };
    try {
      const target = typeof storage === 'function' ? storage() : storage;
      if (!target || typeof target.getItem !== 'function') return preferences;
      const raw = target.getItem(DOCUMENT_IMPORT_PREFERENCES_KEY);
      if (typeof raw !== 'string' || raw.length > 4096) return preferences;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object' || Array.isArray(saved) || saved.version !== 1) return preferences;
      for (const mode of ['ordinary', 'effect']) {
        const value = saved[mode];
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        if (value.previewResolution === null || IMPORT_RESOLUTIONS.includes(value.previewResolution)) preferences[mode].previewResolution = value.previewResolution;
        if (typeof value.preferExistingPreview === 'boolean') preferences[mode].preferExistingPreview = value.preferExistingPreview;
      }
    } catch (error) { /* CEP can deny localStorage; import remains usable with defaults. */ }
    return preferences;
  }
  rememberDocumentImportOptions(options, storage) {
    const selected = documentImportOptions(options);
    if (!selected || !selected.mode || !Object.prototype.hasOwnProperty.call(selected, 'previewResolution')
      || !Object.prototype.hasOwnProperty.call(selected, 'preferExistingPreview')) throw new Error('当前文档导入偏好选项不完整');
    try {
      const target = typeof storage === 'function' ? storage() : storage;
      if (!target || typeof target.getItem !== 'function' || typeof target.setItem !== 'function') return false;
      const preferences = this.documentImportPreferences(target);
      preferences[selected.mode] = { previewResolution: selected.previewResolution, preferExistingPreview: selected.preferExistingPreview };
      target.setItem(DOCUMENT_IMPORT_PREFERENCES_KEY, JSON.stringify({ version: 1, ...preferences }));
      return true;
    } catch (error) { return false; }
  }
  documentImportSettings(file, storage) {
    const preferences = this.documentImportPreferences(storage);
    const defaults = { mode: 'ordinary', categoryId: null, ...preferences.ordinary };
    const index = path.join(this.root, 'library.json');
    noLinks(index);
    if (!fs.existsSync(index)) return { categories: [], defaults, preferences, matchedAsset: false };
    try {
      const stat = fs.statSync(index);
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('素材库分类索引过大或不可读');
      const data = JSON.parse(fs.readFileSync(index, 'utf8'));
      if (!data || !Array.isArray(data.categories) || !Array.isArray(data.assets) || data.categories.length > 10000) throw new Error('素材库分类索引无效');
      const categories = data.categories.map(category => {
        if (!category || typeof category.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(category.id)
          || typeof category.name !== 'string' || !category.name.trim() || category.name.length > 180
          || (category.parentId !== null && category.parentId !== undefined && typeof category.parentId !== 'string')
          || (category.scope !== undefined && !['all', 'ordinary', 'effect', 'audio'].includes(category.scope))) throw new Error('素材库分类记录无效');
        return { id: category.id, name: category.name, parentId: category.parentId || null, scope: category.scope || 'all' };
      });
      const key = value => {
        if (typeof value !== 'string' || !path.isAbsolute(value)) return null;
        const resolved = path.resolve(value);
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      };
      const requested = key(file);
      const asset = requested && data.assets.find(item => item && item.kind !== 'audio' && (item.linkedPath != null
        ? data.version === 2 && linkedRecord(item, 'fla', ['.fla']) && key(item.linkedPath) === requested
        : typeof item.managedPath === 'string' && key(path.resolve(this.root, item.managedPath)) === requested
          || Array.isArray(item.sourcePaths) && item.sourcePaths.some(source => key(source) === requested)));
      if (asset) {
        defaults.mode = asset.assetType === 'effect' ? 'effect' : 'ordinary';
        defaults.categoryId = categories.some(category => category.id === asset.categoryId) ? asset.categoryId : null;
        defaults.previewResolution = IMPORT_RESOLUTIONS.includes(asset.previewResolution) ? asset.previewResolution : null;
        defaults.preferExistingPreview = preferences[defaults.mode].preferExistingPreview;
      }
      return { categories, defaults, preferences, matchedAsset: Boolean(asset) };
    } catch (error) { throw new Error('无法读取素材库分类，请先在管理器检查素材库：' + String(error.message || error)); }
  }
  requestDocumentImport(file, options) {
    const selectedOptions = documentImportOptions(options);
    if (typeof file !== 'string' || path.extname(file).toLowerCase() !== '.fla') throw new Error('请先保存为本地 FLA 文件');
    const source = localAbsolutePath(file);
    noLinks(source);
    if (!lstatIfPresent(source)?.isFile()) throw new Error('当前 FLA 文件不存在');
    const canonical = fs.realpathSync.native(source);
    if (path.relative(canonical, source)) throw new Error('当前 FLA 文件路径不安全');
    const request = { version: 1, requestId: crypto.randomBytes(16).toString('hex'), file: canonical, createdAt: Date.now() };
    if (selectedOptions !== undefined) request.options = selectedOptions;
    this.documentImportFile('inbox', request.requestId);
    this.atomic(path.join('document-import/inbox', request.requestId + '.json'), request);
    return request;
  }
  documentImportResult(requestId) {
    const file = this.documentImportFile('results', requestId);
    noLinks(file);
    if (!fs.existsSync(file)) return null;
    if (fs.statSync(file).size > 16384) throw new Error('当前文档回执过大');
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!result || result.version !== 1 || result.requestId !== requestId || typeof result.ok !== 'boolean') throw new Error('当前文档回执无效');
    return result;
  }
  clearDocumentImport(requestId) {
    for (const folder of ['inbox', 'results']) {
      const file = this.documentImportFile(folder, requestId);
      noLinks(file);
      try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  prepare(request) {
    const source = this.validate(request);
    validateDelivery(request, Date.now());
    const linked = request.asset.linked === true;
    verifyBytes(source, request.asset.hash, linked ? this.verifyLinkedRequest(request, source) : null);
    validateDelivery(request, Date.now());
    const prepared = { version: 2, requestId: request.requestId, managedRoot: localURI(this.root), asset: { id: request.asset.id, hash: request.asset.hash, name: request.asset.name, sourceURI: localURI(source) } };
    if (linked) {
      prepared.asset.linked = true;
      prepared.trustedSourceURI = localURI(source);
    }
    if (request.asset.kind === 'image') prepared.asset.kind = 'image';
    if (['stage-drop', 'image-import'].includes(request.delivery)) Object.assign(prepared, { delivery: request.delivery, createdAt: request.createdAt, expiresAt: request.expiresAt, targetDocumentId: request.targetDocumentId });
    return prepared;
  }
  complete(request, result) {
    const stored = { version: 1, requestId: request.requestId, completedAt: Date.now(), ok: result.ok === true, error: result.error || null, message: result.message || null, warning: result.warning || null, reused: Boolean(result.reused), sceneCount: result.sceneCount || null, frameCount: result.frameCount || null, rootSymbol: result.rootSymbol || null };
    this.atomic('result.json', stored);
    const pending = this.read('pending.json');
    if (pending && pending.requestId === request.requestId) fs.unlinkSync(this.file('pending.json'));
    const marker = this.requireInside(this.file(path.join('drag', request.requestId + '.anshelf-transfer')), 'bridge/drag');
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  }
}

module.exports = { Queue, localURI, documentImportOptions, MAX_FLA_BYTES, DRAG_TTL_MS, STAGE_DROP_TTL_MS };
