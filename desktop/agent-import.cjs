/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const path = require('node:path');
const fs = (process.versions.electron ? require('original-fs') : require('node:fs')).promises;
const { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS } = require('../core/library.cjs');

const EXTENSIONS = { ordinary: ['.fla'], effect: ['.fla'], audio: AUDIO_EXTENSIONS, image: IMAGE_EXTENSIONS };
const MAX_IMPORT_FILES = 100;
const MAX_SCAN_ENTRIES = 10000;
const MAX_DEPTH = 24;
const sortNames = (a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);
const inDirectory = (directory, filename) => {
  const relative = path.relative(directory, filename);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
const relativeTo = (directory, filename) => path.relative(directory, filename).split(path.sep).join('/');

async function stat(entry) {
  const result = await fs.lstat(entry).catch(() => null);
  if (!result || result.isSymbolicLink()) throw new Error('路径不存在或包含符号链接／目录联接');
  return result;
}

async function selectImportDirectory(directory, libraryRoot) {
  if (!path.isAbsolute(directory) || directory.startsWith('\\\\')) throw new Error('请选择本地磁盘上的文件夹');
  const absolute = path.resolve(directory);
  if (absolute === path.parse(absolute).root) throw new Error('请选择专门放素材的文件夹，不能选磁盘根目录');
  for (let entry = absolute; entry !== path.dirname(entry); entry = path.dirname(entry)) {
    if (!(await stat(entry)).isDirectory()) throw new Error('请选择一个真实文件夹');
  }
  const realDirectory = await fs.realpath(absolute);
  const realLibrary = await fs.realpath(libraryRoot);
  if (inDirectory(realLibrary, realDirectory) || inDirectory(realDirectory, realLibrary)) throw new Error('导入目录不能是素材库或包含素材库的文件夹');
  const info = await stat(realDirectory);
  return { directory: realDirectory, libraryRoot: realLibrary, dev: info.dev, ino: info.ino };
}

async function verifyScope(scope) {
  const current = await selectImportDirectory(scope.directory, scope.libraryRoot);
  if (current.dev !== scope.dev || current.ino !== scope.ino || !inDirectory(scope.directory, current.directory) || !inDirectory(current.directory, scope.directory)) {
    throw new Error('导入文件夹已变更，请在素材管理器中重新选取');
  }
}

function validPart(part) {
  return !!part && part !== '.' && part !== '..' && !/[<>:"|?*\x00-\x1f]|[. ]$/.test(part)
    && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part);
}

async function resolveEntry(scope, relative, directory) {
  const parts = relative === '.' && directory ? [] : relative.split(/[/\\]/);
  if (parts.length > MAX_DEPTH || parts.some(part => !validPart(part))) throw new Error('请使用导入文件夹内的相对路径，例如「音效/门声.wav」');
  let entry = scope.directory;
  for (const [index, part] of parts.entries()) {
    entry = path.join(entry, part);
    const info = await stat(entry);
    if (directory || index < parts.length - 1) {
      if (!info.isDirectory()) throw new Error('指定路径不是文件夹');
    } else if (!info.isFile() || info.nlink > 1) throw new Error('请指定一个普通文件');
  }
  const real = await fs.realpath(entry).catch(() => null);
  if (!real || !inDirectory(scope.directory, real) || inDirectory(scope.libraryRoot, real)) throw new Error('路径必须位于选定的导入文件夹内');
  return real;
}

async function scan(scope, relative, extensions, maxFiles = Infinity) {
  const start = await resolveEntry(scope, relative, true);
  const files = [];
  let entries = 0;
  async function visit(directory, depth) {
    if (depth >= MAX_DEPTH) throw new Error('文件夹层级过深，请选取更具体的导入文件夹');
    for await (const entry of await fs.opendir(directory)) {
      if (++entries > MAX_SCAN_ENTRIES) throw new Error('此文件夹内容太多，请指定更小的子文件夹');
      if (!validPart(entry.name) || entry.isSymbolicLink()) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        const info = await fs.lstat(filename);
        if (info.isDirectory() && !info.isSymbolicLink()) await visit(filename, depth + 1);
      } else if (entry.isFile() && extensions.includes(path.extname(entry.name).toLowerCase())) {
        const info = await fs.lstat(filename);
        if (!info.isFile() || info.nlink > 1) continue;
        files.push(relativeTo(scope.directory, filename));
        if (files.length > maxFiles) throw new Error(`一次最多导入 ${maxFiles} 个文件，请使用「import_list」分页查找，再分批导入`);
      }
    }
  }
  await visit(start, start === scope.directory ? 0 : relativeTo(scope.directory, start).split('/').length);
  return files.sort(sortNames);
}

async function withImportScope(scope, work) {
  if (!scope) throw new Error('请先在「工具 → Agent 接口」中选取 Agent 导入文件夹');
  try {
    await verifyScope(scope);
    return await work();
  } catch (error) {
    if (error.code) throw new Error('无法读取选定的文件夹或文件，请检查后重试');
    throw error;
  }
}

async function listImportPaths(scope, { directory = '.', mode }) {
  return withImportScope(scope, () => scan(scope, directory, EXTENSIONS[mode]));
}

async function resolveImportPaths(scope, { paths, directory, mode }) {
  return withImportScope(scope, async () => {
    const extensions = EXTENSIONS[mode];
    if ((paths === undefined) === (directory === undefined)) throw new Error('请提供 paths 或 directory 中的一项');
    const selected = paths || await scan(scope, directory, extensions, MAX_IMPORT_FILES);
    const files = new Set();
    for (const relative of selected) {
      const file = await resolveEntry(scope, relative, false);
      if (!extensions.includes(path.extname(file).toLowerCase())) throw new Error('文件扩展名与选定的导入类型不匹配');
      files.add(file);
    }
    return [...files];
  });
}

module.exports = { MAX_IMPORT_FILES, selectImportDirectory, listImportPaths, resolveImportPaths, relativeTo };
