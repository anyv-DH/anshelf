/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';

const fs = (process.versions.electron ? require('original-fs') : require('node:fs')).promises;
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { ensureTaxonomy } = require('../core/library-taxonomy.cjs');

const POINTER = 'library-location.json';
const MARKER = '.anshelf-library.json';
const INDEX = 'library.json';
const JOURNAL = '.anshelf-relocation.json';
const MANIFEST = '.anshelf-relocation-manifest.json';
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const FILES = [INDEX, 'skin.json', 'watched-folders.json', 'storage-progress.json'];
const DIRECTORIES = ['assets', 'previews', 'opened', 'recovery'];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const CHUNK = 1024 * 1024;
const windows = process.platform === 'win32';
const operations = new Map();

function unsafeName(name) {
  return !name || name === '.' || name === '..' || /[<>:"|?*\\/\u0000-\u001f]|[ .]$/.test(name)
    || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:[ .]|$)/i.test(name);
}

function absolute(value) {
  if (typeof value !== 'string' || value.includes('\0') || !path.isAbsolute(value)) {
    throw new Error('请选择绝对本地路径');
  }
  if (windows && (!/^[a-z]:[\\/]/i.test(value)
    || value.slice(3).split(/[\\/]+/).filter(Boolean).some(unsafeName))) {
    throw new Error('请选择安全的本地磁盘路径');
  }
  return path.resolve(value);
}

function key(value) {
  return windows ? value.toLowerCase() : value;
}

function within(root, candidate) {
  const relative = path.relative(key(root), key(candidate));
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

function overlaps(left, right) {
  return within(left, right) || within(right, left);
}

function offSystemDisk(location) {
  const root = key(path.parse(location).root);
  const system = key((process.env.SystemDrive || 'C:') + '\\');
  return windows && root !== 'c:\\' && root !== system;
}

function fileId(stat) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function revision(stat) {
  return `${fileId(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

async function inspect(filename, type, { missing = false } = {}) {
  const volume = path.parse(filename).root;
  const relative = path.relative(volume, filename);
  let current = volume;
  let stat;
  try {
    for (const part of ['', ...(relative ? relative.split(path.sep) : [])]) {
      current = path.join(current, part);
      stat = await fs.lstat(current, { bigint: true });
      if (stat.isSymbolicLink()) throw new Error(`路径包含链接：${current}`);
      const expected = current === filename ? type : 'directory';
      if (expected === 'file' ? !stat.isFile() : !stat.isDirectory()) {
        throw new Error(`文件或目录类型不符：${current}`);
      }
    }
    if (key(path.resolve(await fs.realpath(filename))) !== key(filename)) {
      throw new Error(`路径包含链接或别名：${filename}`);
    }
    return stat;
  } catch (error) {
    if (missing && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function openChecked(filename, expected) {
  const stat = await inspect(filename, 'file');
  const handle = await fs.open(filename, 'r');
  try {
    if ((expected && revision(stat) !== expected) || revision(await handle.stat({ bigint: true })) !== revision(stat)) {
      throw new Error(`文件已改变：${filename}`);
    }
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readJson(filename, { missing = false, maxBytes = 16 * 1024 } = {}) {
  if (missing && !await inspect(filename, 'file', { missing: true })) return null;
  const { handle, stat } = await openChecked(filename);
  try {
    if (stat.nlink !== 1n || stat.size > BigInt(maxBytes)) throw new Error('无法安全读取搬迁设置文件');
    const bytes = Buffer.alloc(Number(stat.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (BigInt(offset) !== stat.size || revision(await handle.stat({ bigint: true })) !== revision(stat)) {
      throw new Error(`设置文件已改变：${filename}`);
    }
    return JSON.parse(bytes.toString('utf8', 0, offset));
  } finally {
    await handle.close();
  }
}

async function writeJson(filename, data) {
  const parent = path.dirname(filename);
  await inspect(parent, 'directory');
  await inspect(filename, 'file', { missing: true });
  const temporary = path.join(parent, `.anshelf-${randomUUID()}.tmp`);
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(data)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temporary, filename);
  } catch (error) {
    await fs.unlink(temporary).catch(() => {});
    throw error;
  }
}

async function windowsPowerShell() {
  const directory = absolute(await fs.realpath(process.env.SystemRoot || 'C:\\Windows'));
  return path.join(directory, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

async function discoverWindowsStorage() {
  if (!windows) return { drives: [] };
  try {
    const exe = await windowsPowerShell();
    const script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "
      + "@{ documents = [Environment]::GetFolderPath('MyDocuments'); "
      + 'drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [IO.DriveType]::Fixed -and $_.IsReady } | ForEach-Object { $_.Name }) } | ConvertTo-Json -Compress';
    const { stdout } = await promisify(execFile)(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024, encoding: 'utf8'
    });
    return JSON.parse(stdout);
  } catch {
    return { drives: [] };
  }
}

function localCandidates(drives) {
  const result = [];
  for (const candidate of drives) {
    try {
      const parent = absolute(candidate);
      if (offSystemDisk(parent)) result.push(parent);
    } catch { /* Ignore invalid discovery results. */ }
  }
  return result;
}

function pointerAt(base, value) {
  if (value?.version !== 1 || typeof value.token !== 'string' || !UUID.test(value.token)) {
    throw new Error('素材库位置指针无效');
  }
  const root = absolute(value.root);
  if (!offSystemDisk(root) || root === path.parse(root).root || overlaps(root, base)) {
    throw new Error('素材库位置指向不安全的目录');
  }
  return { version: 1, root, token: value.token };
}

async function loadPointer(base) {
  const filename = path.join(base, POINTER);
  if (!await inspect(filename, 'file', { missing: true })) return null;
  return pointerAt(base, await readJson(filename));
}

async function verifyMarker(pointer) {
  await inspect(pointer.root, 'directory');
  const marker = await readJson(path.join(pointer.root, MARKER), { missing: true });
  if (marker?.version !== 1 || marker.token !== pointer.token) throw new Error('素材库标记缺失或不匹配');
}

async function requireIndex(root) {
  const filename = path.join(root, INDEX);
  const { handle, stat } = await openChecked(filename);
  await handle.close();
  if (stat.nlink !== 1n || stat.size === 0n) throw new Error(`素材库索引为空或不是独立文件：${filename}`);
}

async function verifyPointer(pointer) {
  try {
    await verifyMarker(pointer);
    await requireIndex(pointer.root);
    return pointer.root;
  } catch (error) {
    throw new Error(`无法访问已设置的素材库位置：${error.message}`, { cause: error });
  }
}

function serialized(base, operation) {
  const id = key(base);
  const previous = operations.get(id) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  operations.set(id, current);
  return current.finally(() => {
    if (operations.get(id) === current) operations.delete(id);
  });
}

async function openBase(base) {
  if (base === path.parse(base).root) throw new Error('素材库配置目录不能是磁盘根目录');
  await inspect(base, 'directory', { missing: true });
  await fs.mkdir(base, { recursive: true });
  await inspect(base, 'directory');
}

function newPointer(base, parent) {
  const token = randomUUID();
  return pointerAt(base, { version: 1, root: path.join(parent, `AnShelf-${token}`), token });
}

async function createFreshRoot(base, parent) {
  const pointer = newPointer(base, parent);
  await inspect(parent, 'directory');
  await fs.mkdir(pointer.root, { mode: 0o700 });
  await writeJson(path.join(pointer.root, MARKER), { version: 1, token: pointer.token });
  const index = { version: 2, assets: [], categories: [], history: [] };
  ensureTaxonomy(index, { fresh: true });
  await writeJson(path.join(pointer.root, INDEX), index);
  await verifyPointer(pointer);
  await writeJson(path.join(base, POINTER), pointer);
  return pointer.root;
}

async function resolveLibraryRoot(location, { documents, drives } = {}) {
  const base = absolute(location);
  return serialized(base, async () => {
    await openBase(base);
    const pointer = await loadPointer(base);
    if (pointer) return verifyPointer(pointer);
    if (await inspect(path.join(base, INDEX), 'file', { missing: true })) {
      await requireIndex(base);
      return base;
    }
    for (const name of [...DIRECTORIES, ...FILES.slice(1), JOURNAL]) {
      const type = DIRECTORIES.includes(name) ? 'directory' : 'file';
      if (await inspect(path.join(base, name), type, { missing: true })) {
        throw new Error('检测到原有素材库数据，但缺少 library.json');
      }
    }
    const discovered = drives === undefined ? await discoverWindowsStorage() : { drives };
    const candidates = localCandidates(discovered.drives);
    try {
      const preferred = absolute(documents ?? discovered.documents);
      if (candidates.some(candidate => key(path.parse(candidate).root) === key(path.parse(preferred).root))) {
        candidates.unshift(preferred);
      }
    } catch { /* Documents is optional. */ }
    for (const parent of new Set(candidates)) {
      try {
        return await createFreshRoot(base, parent);
      } catch (error) {
        // A failed candidate never overrides an existing publication.
        const published = await loadPointer(base);
        if (published) return verifyPointer(published);
        if (!['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'ENOENT', 'EEXIST', 'ENOTDIR'].includes(error.code)
          && !/链接|别名|类型不符|不安全/.test(error.message)) throw error;
      }
    }
    return base;
  });
}

function safeRelative(relative, type) {
  if (typeof relative !== 'string') return false;
  const parts = relative.split(path.sep);
  if (parts.some(unsafeName)) return false;
  if (parts.length === 1 && FILES.includes(parts[0])) return type === 'file';
  return DIRECTORIES.includes(parts[0]) && (type === 'directory' || parts.length > 1);
}

function backupEligible(relative) {
  const parts = relative.split(path.sep);
  return parts.length > 1 && (parts[0] === 'assets' || parts[0] === 'previews');
}

// lstat detects junctions and symbolic links but exposes no general Windows reparse attribute.
// Reuse one read-only attribute checker per opted-in call, including during cleanup.
async function startReparseCheck() {
  const script = String.raw`
    while ($null -ne ($line = [Console]::ReadLine())) {
      try {
        $paths = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))) -ErrorAction Stop
        foreach ($filename in $paths) {
          $parts = [Collections.Generic.Stack[string]]::new()
          for ($item = $filename; $item; $item = [IO.Path]::GetDirectoryName($item)) { $parts.Push($item) }
          foreach ($item in $parts) {
            if ([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint) { throw 'reparse point' }
          }
        }
        [Console]::WriteLine('ok')
      } catch { [Console]::WriteLine('unsafe') }
    }`;
  const command = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn(await windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  child.on('error', () => lines.close());
  child.stdin.on('error', () => lines.close());
  return {
    async check(...filenames) {
      const timer = new AbortController();
      try {
        child.stdin.write(Buffer.from(JSON.stringify(filenames), 'utf8').toString('base64') + '\n');
        const reply = await Promise.race([replies.next(), delay(10000, undefined, { signal: timer.signal })]);
        if (reply?.value === 'ok') return;
        if (reply?.value === 'unsafe') throw new Error('备份硬链接路径无法验证或包含重解析点/链接');
        child.kill();
        throw new Error('无法检查备份硬链接路径');
      } finally {
        timer.abort();
      }
    },
    close() {
      child.stdin.end();
      child.kill();
      lines.close();
    }
  };
}

async function bindBackup(root, protectedRoots, check, recorded) {
  if (recorded && !root) throw new Error('恢复搬迁需要同一个 verifiedBackupRoot');
  if (!root) return undefined;
  if (protectedRoots.some(other => overlaps(other, root))) throw new Error('已验证备份与素材库或搬迁目标重叠');
  await check(root);
  const binding = {
    pathHash: createHash('sha256').update(key(root)).digest('hex'),
    identity: fileId(await inspect(root, 'directory'))
  };
  if (recorded && (recorded.pathHash !== binding.pathHash || recorded.identity !== binding.identity)) {
    throw new Error('verifiedBackupRoot 与上次搬迁使用的备份目录不匹配');
  }
  return { root, binding, check, renamed: new Map() };
}

async function verifyBackupLink(backup, relative, filename, source) {
  if (!backup || !backupEligible(relative) || source.nlink !== 2n) throw new Error('旧文件的硬链接数量或类型已改变');
  let alias = path.join(backup.root, relative);
  const parts = relative.split(path.sep);
  if (parts.length === 3 && parts[0] === 'assets' && UUID.test(parts[1])
    && path.extname(parts[2]).toLowerCase() === '.fla' && !await inspect(alias, 'file', { missing:true })) {
    // Earlier versions renamed the active link on first open, while the
    // recovery library retained the original SHA-256 filename.
    await backup.check(filename);
    const identity = fileId(source);
    if (!backup.renamed.has(identity)) {
      const hash = await transfer(filename, Buffer.allocUnsafe(CHUNK), { expected:revision(source), links:2n });
      backup.renamed.set(identity, path.join(backup.root, 'assets', hash + '.fla'));
    }
    alias = backup.renamed.get(identity);
  }
  await backup.check(filename, alias);
  const saved = await inspect(alias, 'file', { missing: true });
  if (!saved || saved.nlink !== 2n || revision(saved) !== revision(source)
    || fileId(await inspect(backup.root, 'directory')) !== backup.binding.identity) {
    throw new Error('备份硬链接的身份已改变或与旧文件不匹配');
  }
}

async function inventory(root, backup) {
  const directories = [];
  const files = [];
  async function visit(relative, type, optional = false) {
    const filename = path.join(root, relative);
    const stat = await inspect(filename, type, { missing: optional });
    if (!stat) return;
    if (type === 'file') {
      const backupLink = Boolean(backup && backupEligible(relative) && stat.nlink === 2n);
      if ((!backupLink && stat.nlink !== 1n) || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`无法安全搬迁文件：${filename}`);
      if (backupLink) await verifyBackupLink(backup, relative, filename, stat);
      files.push({ relative, sourceRevision: revision(stat), bytes: Number(stat.size), ...(backupLink && { backupLink }) });
      return;
    }
    directories.push({ relative, identity: fileId(stat) });
    for (const child of await fs.readdir(filename, { withFileTypes: true })) {
      if (unsafeName(child.name) || !(child.isDirectory() || child.isFile())) throw new Error(`目录内存在链接或不受支持的文件：${filename}`);
      await visit(path.join(relative, child.name), child.isDirectory() ? 'directory' : 'file');
    }
  }
  for (const name of FILES) await visit(name, 'file', name !== INDEX);
  for (const name of DIRECTORIES) await visit(name, 'directory', true);
  return { files, directories };
}

// A single reusable buffer bounds payload memory in both copy and verification.
async function transfer(filename, buffer, { destination, expected, links = 1n } = {}) {
  const { handle: input, stat } = await openChecked(filename, expected);
  let output;
  try {
    if (stat.nlink !== links) throw new Error(`文件硬链接数量不符：${filename}`);
    if (destination) {
      await inspect(path.dirname(destination), 'directory');
      output = await fs.open(destination, 'wx', 0o600);
    }
    const hash = createHash('sha256');
    let bytes = 0;
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (BigInt(bytes) > stat.size) throw new Error(`文件正在写入：${filename}`);
      hash.update(buffer.subarray(0, bytesRead));
      if (output) {
        let offset = 0;
        while (offset < bytesRead) {
          const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, null);
          if (!bytesWritten) throw new Error(`无法写入搬迁目标：${destination}`);
          offset += bytesWritten;
        }
      }
    }
    const before = revision(stat);
    const after = await input.stat({ bigint: true });
    const named = await inspect(filename, 'file');
    if (BigInt(bytes) !== stat.size || revision(after) !== before || revision(named) !== before
      || after.nlink !== links || named.nlink !== links) throw new Error(`文件在搬迁过程中改变：${filename}`);
    if (output) await output.sync();
    return hash.digest('hex');
  } finally {
    try { await output?.close(); } finally { await input.close(); }
  }
}

function samePointer(left, right) {
  if (!left || !right) return left === right;
  return left.token === right.token && key(left.root) === key(right.root);
}

function stagingConflict() {
  return Object.assign(new Error('暂存目录含变化或无法识别的文件，已保留供检查'), { code: 'STAGING_CONFLICT' });
}

async function verifyStaging(root, token, manifest) {
  const expectedFiles = new Set([...manifest.files.map(file => file.relative), MARKER, MANIFEST, indexBackupRelative(token)]);
  const expectedDirectories = new Set([...manifest.directories.map(directory => directory.relative), 'recovery']);
  async function visit(relative) {
    const filename = path.join(root, relative);
    await inspect(filename, 'directory');
    for (const entry of await fs.readdir(filename, { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory() && expectedDirectories.has(child)) await visit(child);
      else if (!entry.isFile() || !expectedFiles.has(child)) throw stagingConflict();
    }
  }
  await visit('');
}

async function totalSpace(parent, manifest) {
  const space = await fs.statfs(parent, { bigint: true });
  const available = space.bavail * space.bsize;
  // Include the separate index backup, allocation overhead, manifest and journal.
  const index = manifest.files[0];
  const required = manifest.files.reduce((bytes, file) => bytes + BigInt(file.bytes), BigInt(index.bytes))
    + BigInt(manifest.files.length + manifest.directories.length + 8) * (space.bsize + 1024n) + 8n * 1024n * 1024n;
  if (space.bsize <= 0n || available < required) throw Object.assign(new Error('目标磁盘空间不足，无法安全搬迁素材库'), { code: 'ENOSPC' });
}

function indexBackupRelative(token) {
  return path.join('recovery', `before-relocation-${token}.json`);
}

function reportProgress(callback, phase, done, total, bytes, totalBytes) {
  return callback?.({ phase, done, total, bytes, totalBytes });
}

async function prepareCopy(journal, manifest, onProgress, backupProtection) {
  const { root, token } = journal.destination;
  const { sourceRoot } = journal;
  const buffer = Buffer.allocUnsafe(CHUNK);
  const totalBytes = manifest.files.reduce((total, file) => total + file.bytes, 0);
  let copiedBytes = 0;
  const resuming = await inspect(root, 'directory', { missing: true });
  if (resuming) {
    try { await verifyMarker(journal.destination); } catch { throw stagingConflict(); }
    await verifyStaging(root, token, manifest);
  } else {
    await fs.mkdir(root, { mode: 0o700 });
    await writeJson(path.join(root, MARKER), { version: 1, token });
  }
  for (const { relative } of manifest.directories) {
    const directory = path.join(root, relative);
    if (!resuming || !await inspect(directory, 'directory', { missing: true })) await fs.mkdir(directory);
  }
  for (const [index, file] of manifest.files.entries()) {
    await reportProgress(onProgress, 'copying', index, manifest.files.length, copiedBytes, totalBytes);
    const source = path.join(sourceRoot, file.relative);
    const destination = path.join(root, file.relative);
    const staged = resuming && await inspect(destination, 'file', { missing: true });
    if (file.backupLink) await verifyBackupLink(backupProtection, file.relative, source, await inspect(source, 'file'));
    file.hash = await transfer(source, buffer, {
      destination: staged ? undefined : destination, expected: file.sourceRevision, links: file.backupLink ? 2n : 1n
    });
    const target = await inspect(destination, 'file');
    file.targetRevision = revision(target);
    if (await transfer(destination, buffer, { expected: file.targetRevision }) !== file.hash) {
      if (staged) throw stagingConflict();
      throw new Error('目标文件未通过内容校验');
    }
    copiedBytes += file.bytes;
  }
  const backup = path.join(root, indexBackupRelative(token));
  await fs.mkdir(path.dirname(backup), { recursive: true });
  const { hash, targetRevision } = manifest.files[0];
  const existingBackup = resuming && await inspect(backup, 'file', { missing: true });
  if (!existingBackup) await transfer(path.join(root, INDEX), buffer, { destination: backup, expected: targetRevision });
  if (await transfer(backup, buffer) !== hash) {
    if (existingBackup) throw stagingConflict();
    throw new Error('搬迁前的索引备份校验失败');
  }
  await reportProgress(onProgress, 'verifying', manifest.files.length, manifest.files.length, copiedBytes, totalBytes);
  await verifyStaging(root, token, manifest);
  if (await transfer(backup, buffer) !== hash) throw new Error('搬迁前的索引备份在发布前改变');
  const current = await inventory(sourceRoot, backupProtection);
  const currentFiles = new Map(current.files.map(file => [file.relative, file]));
  const dirIdentities = new Map(current.directories.map(directory => [directory.relative, directory.identity]));
  if (current.files.length !== manifest.files.length || current.directories.length !== manifest.directories.length
    || manifest.files.some(file => {
      const actual = currentFiles.get(file.relative);
      return actual?.sourceRevision !== file.sourceRevision || actual.backupLink !== file.backupLink;
    })
    || manifest.directories.some(directory => dirIdentities.get(directory.relative) !== directory.identity)) {
    throw new Error('素材库在搬迁过程中改变，请关闭相关程序后重试');
  }
  for (const file of manifest.files) {
    const target = await inspect(path.join(root, file.relative), 'file');
    if (target.nlink !== 1n || revision(target) !== file.targetRevision) throw new Error('目标文件在发布前发生改变');
  }
  await verifyPointer(journal.destination);
}

function validHash(value) {
  return typeof value === 'string' && /^[a-f\d]{64}$/.test(value);
}

function validSignature(value, fields) {
  return typeof value === 'string' && value.split(':').length === fields && /^-?\d+(?::-?\d+)*$/.test(value);
}

function validManifest(manifest, journal) {
  if (manifest?.version !== 1 || manifest.token !== journal.destination.token
    || !Array.isArray(manifest.directories) || !Array.isArray(manifest.files) || manifest.files[0]?.relative !== INDEX
    || !manifest.directories.every(item => safeRelative(item?.relative, 'directory') && validSignature(item.identity, 3))
    || !manifest.files.every(item => safeRelative(item?.relative, 'file') && validHash(item.hash)
      && validSignature(item.sourceRevision, 6) && validSignature(item.targetRevision, 6) && Number.isSafeInteger(item.bytes) && item.bytes >= 0
      && (item.backupLink === undefined || (item.backupLink === true && journal.backupBinding && backupEligible(item.relative))))
    || new Set([...manifest.directories, ...manifest.files].map(item => key(item.relative))).size !== manifest.files.length + manifest.directories.length) {
    throw new Error('搬迁清单无效，旧文件已保留');
  }
  return manifest;
}

function validateJournal(base, journal) {
  if (journal?.version !== 1 || typeof journal.sourceIdentity !== 'string') throw new Error('素材库搬迁记录无效');
  const source = journal.source === null ? null : pointerAt(base, journal.source);
  const destination = pointerAt(base, journal.destination);
  const sourceRoot = source?.root || base;
  if (overlaps(sourceRoot, destination.root) || path.basename(destination.root) !== `AnShelf-${destination.token}`) {
    throw new Error('素材库搬迁记录包含不安全的路径');
  }
  const retainedStaging = journal.retainedStaging ?? [];
  if (!Array.isArray(retainedStaging) || retainedStaging.some(root => typeof root !== 'string')) throw new Error('素材库搬迁记录无效');
  const { backupBinding } = journal;
  if (backupBinding !== undefined && (!validHash(backupBinding?.pathHash) || !validSignature(backupBinding.identity, 3))) {
    throw new Error('素材库搬迁记录中的备份身份无效');
  }
  return { version: 1, source, sourceRoot, sourceIdentity: journal.sourceIdentity, destination, retainedStaging, backupBinding };
}

async function removeIfSame(filename, expected, links) {
  const stat = await inspect(filename, 'file');
  if (stat.nlink !== links || revision(stat) !== expected) throw new Error('旧文件在清理前发生改变');
  await fs.unlink(filename);
}

function holdName(relative) {
  return createHash('sha256').update(relative).digest('hex') + path.extname(relative).slice(0, 12);
}

function movedRevision(stamp) {
  // NTFS updates ctime on rename, while the identity, size and mtime stay put.
  return stamp.slice(0, stamp.lastIndexOf(':'));
}

async function openHoldingArea(sourceRoot, token) {
  const root = path.join(sourceRoot, '.anshelf-relocation-' + token);
  if (!await inspect(root, 'directory', { missing: true })) await fs.mkdir(root, { mode: 0o700 });
  const markerPath = path.join(root, MARKER);
  if (!await inspect(markerPath, 'file', { missing: true })) {
    if ((await fs.readdir(root)).length) throw new Error('旧文件暂存目录身份不明');
    await writeJson(markerPath, { version: 1, token });
  }
  await verifyMarker({ root, token });
  return root;
}

async function finishCleanup(base, journal, manifest, onProgress, backupProtection) {
  const { sourceRoot, destination } = journal;
  const result = {
    root: destination.root, previousRoot: sourceRoot,
    backupPath: path.join(destination.root, indexBackupRelative(destination.token)),
    reclaimedFiles: 0, reclaimedBytes: 0, retainedFiles: [], retainedStaging: journal.retainedStaging ?? [], cleanupPending: true
  };
  const buffer = Buffer.allocUnsafe(CHUNK);
  const totalBytes = manifest.files.reduce((total, file) => total + file.bytes, 0);
  const originalIndex = manifest.files[0];
  const oldIndex = path.join(sourceRoot, INDEX);
  const sourceDirectories = new Map(manifest.directories.map(entry => [entry.relative, entry.identity]));
  const retryable = new Set(['EBUSY', 'EACCES', 'EPERM', 'ENODEV', 'EIO', 'EROFS']);
  let retry = false;
  let checked = 0;
  let holding;
  function retain(relative, error, originalRelative) {
    result.retainedFiles.push({ relative, reason: error.message, ...(originalRelative ? { originalRelative } : {}) });
    retry ||= retryable.has(error.code);
  }
  const holdDirectory = path.join(sourceRoot, '.anshelf-relocation-' + destination.token);
  if (!await inspect(sourceRoot, 'directory', { missing: true })) {
    retain('.', new Error('旧素材库磁盘或目录暂不可用'));
    return result;
  }
  async function guardSource(relative, { checkIndex = true } = {}) {
    const current = await inspect(sourceRoot, 'directory');
    if (fileId(current) !== journal.sourceIdentity) throw new Error('旧素材库目录身份已改变');
    if (journal.source) await verifyMarker(journal.source);
    if (checkIndex && revision(await inspect(oldIndex, 'file')) !== originalIndex.sourceRevision) {
      throw new Error('旧素材库索引已更新，剩余旧文件已保留');
    }
    for (let directory = path.dirname(relative); directory !== '.'; directory = path.dirname(directory)) {
      if (fileId(await inspect(path.join(sourceRoot, directory), 'directory')) !== sourceDirectories.get(directory)) {
        throw new Error('旧文件所在目录身份已改变');
      }
    }
  }
  async function removeCopy(file) {
    const filename = path.join(sourceRoot, file.relative);
    await reportProgress(onProgress, 'cleaning', checked++, manifest.files.length, result.reclaimedBytes, totalBytes);
    let heldFile;
    try {
      const stat = await inspect(filename, 'file', { missing: true });
      const holdPath = path.join(holdDirectory, holdName(file.relative));
      const existing = await inspect(holdPath, 'file', { missing: true });
      if (!stat && !existing) return;
      if (existing) heldFile = holdPath;
      const isIndex = file.relative === INDEX;
      const sourceCheck = { checkIndex: !isIndex || !existing };
      await guardSource(file.relative, sourceCheck);
      if (stat && (existing || revision(stat) !== file.sourceRevision)) throw new Error('旧文件在搬迁后发生改变');
      const target = path.join(destination.root, file.relative);
      if (await transfer(target, buffer, { expected: file.targetRevision }) !== file.hash) throw new Error('目标副本校验失败');
      if (isIndex && await transfer(result.backupPath, buffer) !== file.hash) throw new Error('索引备份已改变');
      if (!samePointer(await loadPointer(base), destination)) throw new Error('素材库位置指针已改变');
      await verifyMarker(destination);
      await guardSource(file.relative, sourceCheck);
      holding ||= await openHoldingArea(sourceRoot, destination.token);
      await verifyMarker({ root: holding, token: destination.token });
      const links = file.backupLink ? 2n : 1n;
      if (!existing) {
        const old = await inspect(filename, 'file');
        if (old.nlink !== links || revision(old) !== file.sourceRevision) throw new Error('旧文件在清理前发生改变');
        if (file.backupLink) await verifyBackupLink(backupProtection, file.relative, filename, old);
        await fs.rename(filename, holdPath);
        heldFile = holdPath;
      }
      const heldStat = await inspect(heldFile, 'file');
      const heldRevision = revision(heldStat);
      if (movedRevision(heldRevision) !== movedRevision(file.sourceRevision)
        || await transfer(heldFile, buffer, { expected: heldRevision, links }) !== file.hash) {
        throw new Error('旧文件在清理时被更换或编辑，已保留暂存文件');
      }
      if (await inspect(filename, 'file', { missing: true })) throw new Error('旧路径又出现文件，已保留各个版本');
      await verifyMarker(destination);
      await guardSource(file.relative, { checkIndex: !isIndex });
      if (!samePointer(await loadPointer(base), destination)) throw new Error('素材库位置指针已改变');
      if (file.backupLink) await verifyBackupLink(backupProtection, file.relative, heldFile, heldStat);
      await removeIfSame(heldFile, heldRevision, links);
      result.reclaimedFiles++;
      if (!file.backupLink) result.reclaimedBytes += file.bytes;
    } catch (error) {
      if (heldFile) retain(path.relative(sourceRoot, heldFile), error, file.relative);
      else retain(file.relative, error);
    }
  }
  for (const file of manifest.files.slice(1)) await removeCopy(file);
  const holdParents = new Set();
  for (const { originalRelative } of result.retainedFiles) {
    if (!originalRelative) continue;
    for (let directory = path.dirname(originalRelative); directory !== '.'; directory = path.dirname(directory)) {
      holdParents.add(directory);
    }
  }
  for (const directory of [...manifest.directories].reverse()) {
    if (holdParents.has(directory.relative)) continue;
    const filename = path.join(sourceRoot, directory.relative);
    try {
      const stat = await inspect(filename, 'directory', { missing: true });
      if (!stat) continue;
      await verifyMarker(destination);
      await guardSource(directory.relative);
      if (fileId(stat) !== directory.identity) throw new Error('旧目录身份已改变');
      await fs.rmdir(filename);
    } catch (error) {
      retain(directory.relative, error);
    }
  }
  // Preserve the old metadata whenever any old content remains for inspection.
  if (!result.retainedFiles.length) await removeCopy(originalIndex);
  else if (await inspect(oldIndex, 'file', { missing: true }).catch(() => true)) {
    result.retainedFiles.push({ relative: INDEX, reason: '旧素材库仍有需要人工确认的文件' });
  }
  if (await inspect(holdDirectory, 'directory', { missing: true })) {
    try {
      await verifyMarker({ root: holdDirectory, token: destination.token });
      const entries = await fs.readdir(holdDirectory);
      if (entries.length === 1 && entries[0] === MARKER) {
        await fs.unlink(path.join(holdDirectory, MARKER));
        await fs.rmdir(holdDirectory);
      }
    } catch (error) {
      retain(path.relative(sourceRoot, holdDirectory), error);
    }
  }
  result.cleanupPending = retry;
  await verifyPointer(destination);
  if (!samePointer(await loadPointer(base), destination)) throw new Error('素材库位置指针已改变');
  if (!await inspect(sourceRoot, 'directory', { missing: true })) {
    retain('.', new Error('旧素材库磁盘或目录暂不可用'));
    result.cleanupPending = true;
  }
  if (!result.cleanupPending) await fs.unlink(path.join(base, JOURNAL));
  return result;
}

async function relocateOffline(base, parent, onProgress, backupRoot, check) {
  await openBase(base);
  await inspect(parent, 'directory');
  const pointer = await loadPointer(base);
  const journalFile = path.join(base, JOURNAL);
  let pending;
  if (await inspect(journalFile, 'file', { missing: true })) {
    pending = validateJournal(base, await readJson(journalFile));
    if (samePointer(pointer, pending.destination)) {
      if (key(path.dirname(pointer.root)) !== key(parent)) {
        throw Object.assign(new Error('请先恢复上次搬迁的旧文件清理'), {
          code: 'CLEANUP_PENDING', destinationParent: path.dirname(pointer.root)
        });
      }
      const backup = await bindBackup(backupRoot, [base, pending.sourceRoot, parent], check, pending.backupBinding);
      await verifyPointer(pointer);
      const manifest = validManifest(await readJson(path.join(pointer.root, MANIFEST), { maxBytes: MAX_MANIFEST_BYTES }), pending);
      return finishCleanup(base, pending, manifest, onProgress, backup);
    }
    if (!samePointer(pointer, pending.source)) throw new Error('未完成的搬迁与当前素材库位置冲突');
  }
  const sourceRoot = pointer ? await verifyPointer(pointer) : base;
  if (overlaps(base, parent) || overlaps(sourceRoot, parent)) throw new Error('选择的目标与素材库目录重叠');
  const backup = await bindBackup(backupRoot, [base, sourceRoot, parent], check, pending?.backupBinding);
  await requireIndex(sourceRoot);
  const sourceIdentity = fileId(await inspect(sourceRoot, 'directory'));
  await reportProgress(onProgress, 'scanning', 0, 0, 0, 0);
  const manifest = await inventory(sourceRoot, backup);
  await totalSpace(parent, manifest);
  const reused = pending?.sourceIdentity === sourceIdentity && key(path.dirname(pending.destination.root)) === key(parent);
  let destination = reused ? pending.destination : newPointer(base, parent);
  const retainedStaging = pending?.retainedStaging || [];
  if (pending && !reused && await inspect(pending.destination.root, 'directory', { missing: true })) {
    retainedStaging.push(pending.destination.root);
  }
  let journal = { version: 1, source: pointer, sourceRoot, sourceIdentity, destination, retainedStaging, backupBinding: backup?.binding };
  await writeJson(journalFile, journal);
  try {
    await prepareCopy(journal, manifest, onProgress, backup);
  } catch (error) {
    if (!reused || error.code !== 'STAGING_CONFLICT') throw error;
    // The old partial tree may contain independent edits. Leave it intact.
    retainedStaging.push(destination.root);
    destination = newPointer(base, parent);
    journal = { ...journal, destination };
    await writeJson(journalFile, journal);
    await prepareCopy(journal, manifest, onProgress, backup);
  }
  manifest.version = 1;
  manifest.token = destination.token;
  if (Buffer.byteLength(JSON.stringify(manifest)) >= MAX_MANIFEST_BYTES) throw new Error('搬迁清单过大');
  await writeJson(path.join(destination.root, MANIFEST), manifest);
  if (!samePointer(await loadPointer(base), pointer)) throw new Error('素材库位置指针在搬迁过程中改变');
  await writeJson(path.join(base, POINTER), destination);
  await verifyPointer(destination);
  return finishCleanup(base, journal, manifest, onProgress, backup);
}

async function relocateLibrary(location, destinationParent, { onProgress, verifiedBackupRoot } = {}) {
  const base = absolute(location);
  const parent = absolute(destinationParent);
  if (!offSystemDisk(parent)) throw new Error('请选择非 C 盘的本地目录');
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('onProgress must be a function');
  const backupRoot = verifiedBackupRoot === undefined ? undefined : absolute(verifiedBackupRoot);
  return serialized(base, async () => {
    const checker = backupRoot && await startReparseCheck();
    try {
      return await relocateOffline(base, parent, onProgress, backupRoot, checker?.check);
    } finally {
      checker?.close();
    }
  });
}

module.exports = { resolveLibraryRoot, relocateLibrary };
