/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { atomicJson } = require('../core/files.cjs');
const { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS } = require('../core/library.cjs');

const MODES = new Map([['.fla', 'ordinary'], ...AUDIO_EXTENSIONS.map(ext => [ext, 'audio']), ...IMAGE_EXTENSIONS.map(ext => [ext, 'image'])]);
const MAX_FOLDERS = 20;
const MAX_BATCH = 20;

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}
const overlap = (a, b) => contains(a, b) || contains(b, a);

async function checkDirectory(directory, root) {
  if (!path.isAbsolute(directory) || directory.startsWith('\\\\') || path.parse(directory).root === directory) throw new Error('请选择本地磁盘上的子文件夹');
  if (overlap(directory, root)) throw new Error('不能监控素材库或其上级文件夹');
  for (let current = directory; ; current = path.dirname(current)) {
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('监控文件夹不能包含链接或联接点');
    if (current === path.dirname(current)) break;
  }
  const real = await fs.realpath(directory);
  if (overlap(real, root)) throw new Error('不能监控素材库或其上级文件夹');
  return real;
}

function fingerprint(stat) {
  return stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 ? `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : null;
}

async function createWatchedFolders({ root, importPaths, intervalMs = 4000, onAdded = () => {} }) {
  root = await fs.realpath(root);
  const settings = path.join(root, 'watched-folders.json');
  let folders = [];
  try {
    if ((await fs.lstat(settings)).isSymbolicLink()) throw new Error('监控配置不能是链接');
    const saved = JSON.parse(await fs.readFile(settings, 'utf8'));
    if (saved.version !== 1 || !Array.isArray(saved.folders) || saved.folders.length > MAX_FOLDERS) throw new Error('监控配置无效');
    folders = saved.folders;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const observations = new Map(), directoryErrors = new Map();
  let tail = Promise.resolve(), scanning = null, timer, closed = false, dirty = false;
  const serialize = operation => {
    const next = tail.then(() => { if (!closed) return operation(); });
    tail = next.catch(() => {});
    return next;
  };
  const write = entries => atomicJson(settings, { version: 1, folders: entries });
  const list = () => folders.map(({ id, directory, enabled, files }) => {
    const errors = Object.entries(files).filter(([, file]) => file.error);
    return { id, directory, enabled, failed: errors.length, error: directoryErrors.get(id) || (errors.length ? `${errors[0][0]}：${errors[0][1].error}` : null) };
  });
  function schedule() {
    if (!intervalMs || closed || timer || !folders.some(folder => folder.enabled)) return;
    timer = setTimeout(() => {
      timer = undefined;
      scan().catch(error => {
        for (const folder of folders.filter(item => item.enabled)) directoryErrors.set(folder.id, error.message);
      }).finally(schedule);
    }, intervalMs);
    timer.unref();
  }
  async function change(entries) {
    await write(entries);
    folders = entries;
    dirty = false;
    schedule();
    return list();
  }
  function update(id, fn) {
    return serialize(async () => {
      if (!folders.some(folder => folder.id === id)) throw new Error('监控文件夹不存在');
      const entries = folders.flatMap(folder => folder.id === id ? fn(folder) : [folder]);
      const result = await change(entries);
      observations.delete(id);
      directoryErrors.delete(id);
      return result;
    });
  }
  async function scanFolder(folder) {
    const directory = await checkDirectory(folder.directory, root);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const last = observations.get(folder.id) || new Map();
    const current = new Map(), supported = new Set();
    let added = 0, attempted = 0;
    directoryErrors.delete(folder.id);
    for (const entry of entries) {
      if (closed) break;
      const mode = MODES.get(path.extname(entry.name).toLowerCase());
      if (!mode || !entry.isFile()) continue;
      supported.add(entry.name);
      const filename = path.join(directory, entry.name);
      let stamp;
      try { stamp = fingerprint(await fs.lstat(filename)); }
      catch { continue; }
      if (!stamp) continue;
      current.set(entry.name, stamp);
      const known = Object.hasOwn(folder.files, entry.name) ? folder.files[entry.name] : null;
      if (known?.stamp === stamp || last.get(entry.name) !== stamp || attempted >= MAX_BATCH || closed) continue;
      attempted++;
      let error = null;
      try {
        if (await checkDirectory(directory, root) !== directory || fingerprint(await fs.lstat(filename)) !== stamp) continue;
        if (closed) break;
        const result = await importPaths([filename], { mode, onlyNew: true, preferExistingPreview: false });
        if (result.failed.length || !result.added && !result.duplicates) throw new Error(result.failed[0]?.error || '文件未能入库');
        added += result.added;
      } catch (failure) { error = failure.message || String(failure); }
      Object.defineProperty(folder.files, entry.name, { value: { stamp, error }, enumerable: true, writable: true, configurable: true });
      dirty = true;
    }
    for (const name of Object.keys(folder.files)) if (!supported.has(name) && !closed) { delete folder.files[name]; dirty = true; }
    observations.set(folder.id, current);
    return added;
  }
  function scan() {
    if (scanning) return scanning;
    scanning = serialize(async () => {
      let added = 0;
      for (const folder of folders) if (!closed && folder.enabled) {
        try { added += await scanFolder(folder); }
        catch (error) { directoryErrors.set(folder.id, error.message); observations.delete(folder.id); }
      }
      if (dirty) { await write(folders); dirty = false; }
      if (added && !closed) onAdded(added);
      return list();
    }).finally(() => { scanning = null; });
    return scanning;
  }
  schedule();
  return {
    list, scan,
    add: directory => serialize(async () => {
      if (folders.length >= MAX_FOLDERS) throw new Error(`最多监控 ${MAX_FOLDERS} 个文件夹`);
      const real = await checkDirectory(path.resolve(directory), root);
      if (folders.some(folder => overlap(folder.directory, real))) throw new Error('该文件夹或其上级、下级已设置监控');
      return change([...folders, { id: randomUUID(), directory: real, enabled: true, files: {} }]);
    }),
    setEnabled: (id, enabled) => update(id, folder => [{ ...folder, enabled: enabled === true }]),
    remove: id => update(id, () => []),
    retry: id => update(id, folder => [{ ...folder, files: Object.fromEntries(Object.entries(folder.files).filter(([, file]) => !file.error)) }]),
    close: () => { closed = true; clearTimeout(timer); return tail; },
  };
}

module.exports = { createWatchedFolders };
