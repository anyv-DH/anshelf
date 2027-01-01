/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HEARTBEAT_MAX_AGE = 15000;
function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

function rejectLinks(file) {
  let current = path.resolve(file);
  while (true) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) throw new Error('路径包含符号链接，不能发送到 AN');
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function resolveManagedPath(root, value, folder) {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.split(/[\\/]/).includes('..')) throw new Error('无效的素材路径');
  const candidate = path.resolve(root, value);
  if (!inside(path.resolve(root, folder), candidate)) throw new Error('素材路径不在受管理目录内');
  rejectLinks(candidate);
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) throw new Error('素材路径对应的文件不存在');
  const canonical = fs.realpathSync(candidate);
  if (!inside(fs.realpathSync(path.join(root, folder)), canonical)) throw new Error('素材路径超出受管理目录');
  return canonical;
}

// Only a registered external path can bypass library containment. Never resolve
// a missing link through a different source or treat it as a managed relative path.
function assertLinkedPath(root, asset) {
  const file = asset.linkedPath;
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0')
    || file.split(/[\\/]/).includes('..') || file.startsWith('\\\\') || file.startsWith('//')
    || (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(file) || file.slice(2).includes(':')))
    || asset.managedPath != null || !asset.sourcePaths?.includes(file)
    || inside(path.resolve(root), file)) throw new Error('原文件路径无效或指向素材库内部');
  const extension = path.extname(file).toLowerCase();
  const allowed = asset.kind === 'audio' ? ['.mp3', '.wav', '.ogg', '.flac']
    : asset.kind === 'image' ? ['.png', '.jpg', '.jpeg', '.webp', '.gif'] : ['.fla'];
  if (!allowed.includes(extension) || extension !== asset.extension) throw new Error('原文件类型与素材记录不匹配');
}

function resolveAssetPath(root, asset) {
  if (asset.linkedPath == null) return resolveManagedPath(root, asset.managedPath, 'assets');
  assertLinkedPath(root, asset);
  const file = asset.linkedPath;
  rejectLinks(file);
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) throw new Error('原文件已失效，请在「工具 → 存储管理」重新定位');
  const canonical = fs.realpathSync(file);
  if (inside(fs.realpathSync(root), canonical) || path.relative(canonical, file)) throw new Error('原文件路径已更改，请重新定位');
  return canonical;
}

function atomicWrite(file, value) {
  rejectLinks(file);
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function readJson(file) {
  try {
    rejectLinks(file);
    if (fs.statSync(file).size > 1024 * 1024) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) && [1, 2].includes(value.version) ? value : null;
  } catch { return null; }
}

class Bridge {
  constructor(root, options = {}) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true });
    rejectLinks(this.root);
    this.root = fs.realpathSync(this.root);
    this.directory = path.join(this.root, 'bridge');
    rejectLinks(this.directory);
    fs.mkdirSync(this.directory, { recursive: true });
    this.maxAge = options.maxAge ?? HEARTBEAT_MAX_AGE;
  }

  setPanelTheme(theme) {
    atomicWrite(path.join(this.directory, 'panel-theme.json'), { version: 1, theme });
  }

  sendStageDrop(asset, target) {
    return this.send(asset, target);
  }

  send(asset, stageTarget = null) {
    if (!asset || typeof asset !== 'object' || typeof asset.hash !== 'string' || !/^[a-f0-9]{64}$/.test(asset.hash)) throw new Error('无效的素材 SHA256 hash');
    if (typeof asset.id !== 'string' || !/^[\w-]{1,128}$/.test(asset.id)) throw new Error('无效的素材 ID');
    if (typeof asset.name !== 'string' || !asset.name.trim() || asset.name.length > 256) throw new Error('无效的素材名称');
    const sourcePath = resolveAssetPath(this.root, asset);
    const image = asset.kind === 'image';
    if (!(image ? ['.png', '.jpg', '.jpeg'] : ['.fla']).includes(path.extname(sourcePath).toLowerCase())) throw new Error('只能发送 FLA 或已转换的图片素材');
    const previewPath = asset.previewPath ? resolveManagedPath(this.root, asset.previewPath, 'previews') : null;
    const request = {
      version: 2, requestId: crypto.randomUUID(), createdAt: Date.now(), managedRoot: this.root,
      asset: { id: asset.id, hash: asset.hash, name: asset.name.trim(), sourcePath, previewPath }
    };
    const receiver = this.status();
    if (asset.linkedPath) {
      if (receiver.connected && receiver.heartbeat.capabilities?.linkedSource !== 1) {
        throw new Error('请在工具中更新 AN 面板，并关闭后重新打开面板以使用原文件');
      }
      request.asset.linked = true;
    }
    if (image) {
      if (stageTarget !== null) throw new Error('图片请使用导入 AN 或文件拖拽');
      if (!receiver.connected) throw new Error('AN 面板未连接或未就绪，请打开 AN 接收面板');
      if (receiver.heartbeat.capabilities?.imageImport !== 1) throw new Error('请安装最新版 AN 面板并关闭后重新打开，当前面板不支持图片导入');
      if (!Number.isSafeInteger(receiver.heartbeat.documentId) || receiver.heartbeat.documentId < 0) throw new Error('请先打开接收图片的 AN 文档');
      request.asset.kind = 'image';
      Object.assign(request, { delivery: 'image-import', expiresAt: request.createdAt + 5000, targetDocumentId: receiver.heartbeat.documentId });
    }
    if (receiver.connected && receiver.heartbeat.capabilities?.directSource !== 1) throw new Error('请重新安装最新版安安素材管理器 AN 面板，当前面板会额外创建临时素材副本');
    if (receiver.connected && receiver.heartbeat.busy) throw new Error('AN 正在插入，请等待完成后再发送');
    if (stageTarget !== null) {
      if (!stageTarget || typeof stageTarget !== 'object' || !Number.isSafeInteger(stageTarget.documentId) || stageTarget.documentId < 0
          || !Number.isSafeInteger(stageTarget.pid) || stageTarget.pid <= 0 || !/^[1-9]\d*$/.test(stageTarget.hwnd || '')) throw new Error('舞台目标无效');
      if (!receiver.connected) throw new Error('AN 面板未连接或未就绪');
      if (receiver.heartbeat.capabilities?.stageDrop !== 1) throw new Error('请重新打开新版安安素材管理器 AN 面板');
      if (!Number.isSafeInteger(receiver.heartbeat.documentId) || receiver.heartbeat.documentId !== stageTarget.documentId
          || (receiver.heartbeat.pid != null && receiver.heartbeat.pid !== stageTarget.pid)) throw new Error('AN 目标文档已变化，请重新拖动');
      Object.assign(request, { delivery: 'stage-drop', expiresAt: request.createdAt + 5000, targetDocumentId: stageTarget.documentId });
    }
    atomicWrite(path.join(this.directory, 'pending.json'), request);
    const oldResult = path.join(this.directory, 'result.json');
    rejectLinks(oldResult);
    if (fs.existsSync(oldResult)) fs.unlinkSync(oldResult);
    return request;
  }

  status() {
    const heartbeat = readJson(path.join(this.directory, 'status.json'));
    const age = heartbeat ? Date.now() - Number(heartbeat.updatedAt) : Infinity;
    return {
      connected: Boolean(heartbeat && Number.isFinite(age) && age >= -5000 && age <= this.maxAge),
      lastSeen: heartbeat?.updatedAt || null, heartbeat,
      pending: readJson(path.join(this.directory, 'pending.json')),
      result: readJson(path.join(this.directory, 'result.json'))
    };
  }

  clear(requestId) {
    for (const name of ['pending.json', 'result.json']) {
      const file = path.join(this.directory, name);
      rejectLinks(file);
      if (requestId && readJson(file)?.requestId !== requestId) continue;
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }
}

module.exports = { Bridge, atomicWrite, resolveManagedPath, resolveAssetPath, assertLinkedPath, HEARTBEAT_MAX_AGE };
