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

function noLinks(value) {
  let cursor = path.resolve(value);
  while (true) {
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) throw new Error('路径包含符号链接');
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

function localURI(file) {
  return 'file:///' + file.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1|').split('/').map((part, i) => i === 0 ? part : encodeURIComponent(part)).join('/');
}

class Queue {
  constructor(root) {
    this.root = path.resolve(root);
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
  readAudioIndex() {
    const index = path.join(this.root, 'library.json');
    noLinks(index);
    if (!fs.existsSync(index)) return { assets: [], categories: [] };
    const stat = fs.statSync(index);
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('素材库索引过大或不可读');
    const data = JSON.parse(fs.readFileSync(index, 'utf8'));
    if (!data || !Array.isArray(data.assets)) throw new Error('素材库索引无效');
    return {
      assets: data.assets.filter(item => item && item.kind === 'audio' && typeof item.id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(item.id)
        && typeof item.managedPath === 'string' && /^assets[\\/](?:[a-f0-9-]{36}[\\/])?[^\\/:\0]+\.(wav|mp3|ogg|flac)$/i.test(item.managedPath)),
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
      const extension = path.extname(asset.managedPath).toLowerCase();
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
  resolveAudio(id, insertableOnly) {
    const asset = typeof id === 'string' && this.readAudioIndex().assets.find(item => item.id === id);
    if (!asset) throw new Error('本地音频已移除，请刷新列表');
    if (insertableOnly && !/\.(wav|mp3)$/i.test(asset.managedPath)) throw new Error('当前仅支持插入 WAV 和 MP3');
    return { source: this.audioSource(asset), asset };
  }
  audioSource(asset) {
    const source = this.requireInside(path.join(this.root, asset.managedPath), 'assets');
    let stat;
    try { stat = fs.lstatSync(source); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!stat || !stat.isFile() || !stat.size) throw new Error('库内音频文件缺失或为空，请重新导入');
    return source;
  }
  audioMetadataUrls(ids) {
    if (!Array.isArray(ids) || ids.length > 40) throw new Error('音频时长读取数量无效');
    const wanted = new Set(ids), urls = new Map();
    if (!wanted.size) return urls;
    for (const asset of this.readAudioIndex().assets) {
      if (!wanted.delete(asset.id)) continue;
      try { urls.set(asset.id, pathToFileURL(this.audioSource(asset)).href); } catch { /* A missing file cannot block the page. */ }
      if (!wanted.size) break;
    }
    return urls;
  }
  audioMediaUrl(id) {
    return pathToFileURL(this.resolveAudio(id, false).source).href;
  }
  audioInsertRequest(id) {
    const { source, asset } = this.resolveAudio(id, true);
    return { sourceURI: localURI(source), name: String(asset.name || asset.originalName || '音频').slice(0, 120) };
  }

  requireInside(value, folder) {
    if (typeof value !== 'string' || value.includes('\0') || value.split(/[\\/]/).includes('..')) throw new Error('无效的素材路径');
    const candidate = path.resolve(value), base = path.resolve(this.root, folder), rel = path.relative(base, candidate);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error('素材路径超出受管理目录');
    noLinks(candidate);
    return candidate;
  }
  validate(request) {
    if (!request || request.version !== 2 || !/^[a-zA-Z0-9-]{1,80}$/.test(request.requestId || '') || !request.asset || !/^[a-f0-9]{64}$/.test(request.asset.hash || '')) throw new Error('无效的素材请求');
    validateDelivery(request);
    if (path.resolve(request.managedRoot || '') !== this.root) throw new Error('素材库根目录不匹配');
    const source = this.requireInside(request.asset.sourcePath, 'assets');
    const image = request.asset.kind === 'image';
    if (image !== (request.delivery === 'image-import') || !(image ? ['.png','.jpg','.jpeg'] : ['.fla']).includes(path.extname(source).toLowerCase()) || !fs.statSync(source).isFile()) throw new Error('只能插入受管理的本地 FLA 或图片');
    return source;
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
    this.atomic('status.json', { version: 1, updatedAt: Date.now(), app: 'Animate', pluginVersion: '0.3.27', busy: Boolean(busy), capabilities: { stageDrop: 1, directSource: 1, imageImport: 1 }, documentId: validDocumentId(documentId) ? documentId : null });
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
      const asset = requested && data.assets.find(item => item && item.kind !== 'audio'
        && (typeof item.managedPath === 'string' && key(path.resolve(this.root, item.managedPath)) === requested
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
    if (typeof file !== 'string' || file.includes('\0') || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.fla') throw new Error('请先保存为本地 FLA 文件');
    noLinks(file);
    if (!fs.statSync(file).isFile()) throw new Error('当前 FLA 文件不存在');
    const request = { version: 1, requestId: crypto.randomBytes(16).toString('hex'), file, createdAt: Date.now() };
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
    if (fs.statSync(source).size > MAX_FLA_BYTES) throw new Error('素材 FLA 过大，当前插入上限为 512 MB');
    const descriptor = fs.openSync(source, 'r');
    const bytes = Buffer.allocUnsafe(1024 * 1024);
    const hash = crypto.createHash('sha256');
    try {
      let position = 0, count;
      while ((count = fs.readSync(descriptor, bytes, 0, bytes.length, position)) > 0) {
        if (position + count > MAX_FLA_BYTES) throw new Error('素材 FLA 过大，当前插入上限为 512 MB');
        hash.update(bytes.subarray(0, count));
        position += count;
      }
    } finally { fs.closeSync(descriptor); }
    if (hash.digest('hex') !== request.asset.hash) throw new Error('素材哈希不匹配，不能插入');
    const prepared = { version: 2, requestId: request.requestId, managedRoot: localURI(this.root), asset: { id: request.asset.id, hash: request.asset.hash, name: request.asset.name, sourceURI: localURI(source) } };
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
